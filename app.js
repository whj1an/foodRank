'use strict';

/* =====================================================================
   锐评 · 前端逻辑
   数据在 Supabase：
     boards（库）/ profiles（用户，每人属于一个库）/ restaurants（餐厅，属于某个库和地区）
     图片在 Storage 的 photos 桶里（库 id/随机名.jpg，外加一张 .thumb.jpg 缩略图）
   绑定的两个人共用一个库：一个人加的餐厅，另一个人的待评区里也有。
   每家餐厅只有一个等级（1–10，null = 待评），网页上可以切换「夯拉 / 字母 / 数字」三种显示样式。
   ===================================================================== */

const cfg = window.FOODRANK_CONFIG || {};

/* ---------- 评级：10 个等级，三种样式 ---------- */
// 字母样式：下标 = 等级（10 最好，1 最差）
const LETTERS = [null, 'F', 'E', 'D-', 'D', 'C-', 'C', 'B-', 'B', 'A-', 'A'];
// 夯拉样式（照甲方的草图）：左边 6 个名字，右边还是 10 行。
// 10、8、6、4、2、1 这 6 行正对着一个名字；9、7、5、3 这 4 行夹在上下两个名字中间，
// 左边的分界线正好从这一行的正中间穿过（比如 9 就是「夯和顶级之间」）
const TIERS = [
  { name: '夯', level: 10 },
  { name: '顶级', level: 8 },
  { name: '人上人', level: 6 },
  { name: 'NPC', level: 4 },
  { name: '拉', level: 2 },
  { name: '拉完了', level: 1 },
];
const TIER_AT = Object.fromEntries(TIERS.map((t) => [t.level, t.name]));
// 夯拉样式下某个等级的叫法：正对名字的就是这个名字，夹在中间的叫「夯和顶级之间」（英文名两边留空格）
const tierName = (level) => TIER_AT[level]
  || `${TIER_AT[level + 1]}和${TIER_AT[level - 1]}之间`.replace(/([a-z]+)/gi, ' $1 ').replace(/\s+/g, ' ').trim();
const LEVELS_BEST_FIRST = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
// 排行榜的 grid 里，每个等级占两个「半行」：10 在第 1、2 个半行，1 在第 19、20 个。
// 这样夯拉样式左边的名字可以从半行开始、到半行结束
const halfOf = (level) => 2 * (10 - level) + 1;
// 夯拉样式里一个名字的色块从第几个半行开始、跨几个半行：
// 上面（下面）挨着的是夹在中间的行，就多占那一行的一半；挨着的是另一个名字（拉 和 拉完了），就不多占
function tierSpan(level) {
  const from = level === 10 ? 1 : TIER_AT[level + 1] ? halfOf(level) : halfOf(level + 1) + 1;
  const to = level === 1 ? 20 : TIER_AT[level - 1] ? halfOf(level) + 1 : halfOf(level - 1);
  return [from, to - from + 1];
}
const STYLES = ['tier', 'letter', 'number'];

const REGIONS = { ottawa: 'Ottawa', toronto: 'Toronto' };
const STYLE_KEY = 'ruiping.ratingStyle';
const REGION_KEY = 'ruiping.region';

const USERNAME_RE = /^[a-z0-9]{3,20}$/;
// Supabase 登录必须用邮箱，所以把「用户名」转成一个内部邮箱（不会真的发邮件）
const EMAIL_DOMAIN = cfg.accountEmailDomain || 'fromhang2la.app';
// 网页上显不显示「注册」：默认不显示（config.js 里 allowSignup: true 才显示）。
// 真正拦住别人注册的是 Supabase 后台的开关，这里只是把入口藏起来
const ALLOW_SIGNUP = cfg.allowSignup === true;
const BUCKET = 'photos';
const MAX_PHOTOS = 7; // 数据库里也限制了最多 7 张（schema.sql 的 restaurants_photos_check）
const MAX_DETAIL = 120;
const MAX_FILE_MB = 20;
const THUMB_PX = 360;
const AVATAR_BUCKET = 'avatars';
const AVATAR_PX = 256; // 头像裁成 256×256 的 JPG：手机高清屏上也清楚，文件只有几十 KB
const MAX_NICK = 20;
const MAX_COMMENT = 120;
const UPGRADE_HINT = '数据库还没升级：请先在 Supabase 运行 supabase/upgrade-friends.sql';
// 添加餐厅时「名称」框里的灰色提示字，每次随机一句
const NAME_HINTS = ['到此一游', '好吃么', '今天吃什么了', '饿！！！！', '饭！！！！', '请不要往排行榜里投毒',
  '我靠好饿', '你们今天想恶评点什么？', '好言难劝饿死鬼', ':P', '吃饱了？'];
// 「锐评锐评」留言框里的灰色提示字，每次随机一句
const COMMENT_HINTS = ['野榜', '锐评你的锐评', '到此一游', '吃这么多？'];

/* ---------- 状态 ---------- */
let sb = null;
const state = {
  user: null, me: null, profiles: [], boardId: null, restaurants: [],
  myRestaurants: [], // 自己那份榜单的餐厅（在看别人的榜单时，账户里的统计和导出备份用这个）
  comments: [], commentsError: null, // 当前这份榜单下面的留言
  loaded: false, loadedAt: 0, loadError: null,
};
let ratingStyle = STYLES.includes(lsGet(STYLE_KEY)) ? lsGet(STYLE_KEY) : 'tier';
let region = REGIONS[lsGet(REGION_KEY)] ? lsGet(REGION_KEY) : 'ottawa';
let editing = null; // 编辑模式：{ ids: [...], pending: Map(id → 等级或 null) }
let detailId = null;
let authMode = 'login';
let afterLogin = false; // 刚在网页上点了「登录」：登进去以后先看自己的排行（就算是从别人的链接点进来的）
let form = null; // 添加 / 编辑弹窗：{ id, photos: [...], removed: [...] }
let drag = null;
let detailCarousel = null; // 细节弹窗里的图片轮播（看完大图回来，停在同一张）
let viewerCarousel = null; // 全屏看大图的轮播
let renaming = false; // 账户里正在改昵称
let profileId = null; // 正在看谁的统计（点榜单标题旁边的头像）
let commentDraft = null; // 正在写 / 改的留言：{ id: 改哪条（新写的是 null）, text, hint: 灰色提示字 }

/* ---------- 工具 ---------- */
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cssUrl = (u) => `url("${String(u).replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`;
const today = () => new Date().toLocaleDateString('en-CA');
const emailOf = (username) => `${username}@${EMAIL_DOMAIN}`;
const byCreated = (a, b) => (a.created_at || '').localeCompare(b.created_at || '');
const pick = (list) => list[Math.floor(Math.random() * list.length)];
// 「11月29日」；不是今年的加上年份
function shortDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

/* ---------- 动画 ----------
   统一用「起步快、收尾慢慢停下」的曲线，看起来比匀速的自然；手机设置里打开了「减少动态效果」的就不放 */
const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';
const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// 让一组元素轻轻浮上来：从下面一点点、透明，到原位。stagger = 一个接一个的间隔（总共最多 maxDelay 毫秒）
function animateIn(els, { y = 8, scale = 1, duration = 380, stagger = 0, maxDelay = 260 } = {}) {
  if (reduceMotion() || !Element.prototype.animate) return;
  const list = [...els].filter(Boolean);
  const step = list.length > 1 ? Math.min(stagger, maxDelay / (list.length - 1)) : 0;
  list.forEach((el, i) => el.animate(
    [{ opacity: 0, transform: `translateY(${y}px) scale(${scale})` }, { opacity: 1, transform: 'none' }],
    { duration, delay: i * step, easing: EASE_OUT, fill: 'backwards' },
  ));
}

// 换榜单 / 换地区 / 进出编辑 / 第一次打开：标签一个接一个冒出来，下面几块跟着浮上来
function animateBoard() {
  animateIn([$('#ownerBar'), $('#listHead')].filter((el) => !el.hidden), { y: 6, duration: 320 });
  animateIn($$('#board .chip, #pool .chip'), { y: 6, scale: 0.92, duration: 420, stagger: 18 });
  animateIn([$('#pool'), $('#stats'), $('#comments')].filter((el) => !el.hidden), { y: 10, stagger: 50 });
}

function lsGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function lsSet(key, v) { try { localStorage.setItem(key, v); } catch { /* 无痕模式等 */ } }

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// 某个等级在当前样式下的文字
function levelLabel(level, style = ratingStyle) {
  if (style === 'number') return String(level);
  if (style === 'letter') return LETTERS[level];
  return tierName(level);
}
// 细节弹窗左上角的小方格：字母样式显示字母，其他样式显示数字（「拉完了」这种放不进方格）
const boxLabel = (level) => (ratingStyle === 'letter' ? LETTERS[level] : String(level));

let toastTimer;
let toastOutTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  clearTimeout(toastTimer);
  clearTimeout(toastOutTimer);
  t.textContent = msg;
  t.classList.toggle('err', isError);
  t.hidden = false;
  // 放到页面最上层（popover），这样打开着的弹窗也挡不住它；不支持的老浏览器就照旧
  if (t.showPopover) {
    try {
      if (t.matches(':popover-open')) t.hidePopover();
      t.showPopover();
    } catch { /* 不支持 */ }
  }
  // 从下面弹上来；到时间了往下淡出，再藏起来
  t.classList.remove('in', 'out');
  void t.offsetWidth; // 让「弹上来」的动画重新播一次
  t.classList.add('in');
  toastTimer = setTimeout(() => {
    t.classList.replace('in', 'out');
    toastOutTimer = setTimeout(() => {
      t.hidden = true;
      t.classList.remove('out');
      try { if (t.hidePopover && t.matches(':popover-open')) t.hidePopover(); } catch { /* 不支持 */ }
    }, reduceMotion() ? 0 : 200);
  }, isError ? 6000 : 2400);
}

function errMsg(e) {
  const m = (e && (e.message || e.error_description || e.error)) || String(e);
  // 网页是新的、数据库还没跑 upgrade-friends.sql
  if (/(nickname|avatar|comments).*(does not exist|schema cache)/i.test(m)) return UPGRADE_HINT;
  if (/comments_board_id_author_id_key/i.test(m)) return '你已经锐评过这份榜单了，可以改原来那条';
  if (/comments_body_check/i.test(m)) return `留言最多 ${MAX_COMMENT} 个字，也不能是空白`;
  if (/profiles_nickname_check/i.test(m)) return `昵称最多 ${MAX_NICK} 个字，也不能是空白`;
  if (/Invalid login credentials/i.test(m)) return '用户名或密码不对';
  if (/already registered|already exists|profiles_username_key|Database error saving new user/i.test(m)) return '这个用户名已经被注册了，换一个吧';
  if (/Email not confirmed/i.test(m)) return '这个网站还开着「邮箱确认」，请在 Supabase 里关掉 Confirm email';
  if (/email.*invalid|invalid.*email/i.test(m)) return '注册失败：Supabase 不接受内部邮箱格式，请看 README 的「常见问题」';
  if (/Password should be at least/i.test(m)) return '密码至少 6 位';
  if (/different from the old password/i.test(m)) return '新密码和现在的一样';
  if (/easy to guess|Password should contain|weak password/i.test(m)) return '这个密码太简单了，换一个复杂点的';
  if (/reauthentication/i.test(m)) return '为了安全，请先退出再重新登录，然后再改密码';
  if (/Signups not allowed|signup.*disabled/i.test(m)) return '现在不开放注册';
  if (/rate limit/i.test(m)) return '操作太频繁了，请过一会儿再试';
  if (/exceeded the maximum allowed size|Payload too large/i.test(m)) return `图片太大了，每张最多 ${MAX_FILE_MB} MB`;
  if (/mime type/i.test(m)) return '这种图片格式不支持，请换成 JPG 或 PNG';
  if (/restaurants_photos_check/i.test(m)) return '图片数量超过了数据库的上限（是不是还没在 Supabase 运行 supabase/upgrade-photos-7.sql？）';
  if (/Bucket not found/i.test(m)) return '还没有建图片存储，请按 README 运行 schema.sql';
  if (/row-level security|permission denied/i.test(m)) return '没有权限做这个操作';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return '网络连接失败，请检查网络';
  return m;
}

async function must(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

// 按钮防重复提交
async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try { await fn(); } catch (e) { console.error(e); toast(errMsg(e), true); } finally { btn.disabled = false; }
}

/* ---------- 派生数据 ---------- */
const byId = (id) => state.restaurants.find((r) => r.id === id);
const profileOf = (id) => state.profiles.find((p) => p.id === id) || null;
// 网页上显示的名字：有昵称用昵称，没有就用用户名（登录、链接里还是用户名）
const displayName = (p) => (p ? p.nickname || p.username : '某人');
const nameOf = (id) => displayName(profileOf(id));
const usernameOf = (id) => profileOf(id)?.username || '某人';
const isMember = () => !!state.me && state.me.board_id === state.boardId;
const boardMembers = () => state.profiles.filter((p) => p.board_id === state.boardId).sort(byCreated);
const owners = () => boardMembers().map(displayName).join(' & '); // 「xxr & whj」
// 登录了，但现在看的是别人的榜单（别人的链接、好友下拉框）：只能看
const viewingOther = () => !!state.me && !!state.boardId && !isMember();
// 所有人的榜单（绑定的人共用一份），按最早注册的人排
function allBoards() {
  const boards = new Map();
  [...state.profiles].sort(byCreated).forEach((p) => {
    if (!boards.has(p.board_id)) boards.set(p.board_id, []);
    boards.get(p.board_id).push(p);
  });
  return [...boards].map(([id, members]) => ({ id, members }));
}
const partners = () => (state.me ? state.profiles.filter((p) => p.board_id === state.me.board_id && p.id !== state.me.id) : []);
const inRegion = () => state.restaurants.filter((r) => r.region === region);
// 排好的：同一批（同一次「完成」）的按添加时间从左往右，新的一批放在旧的前面
const rankedAt = (level) => inRegion()
  .filter((r) => r.level === level)
  .sort((a, b) => (b.ranked_at || '').localeCompare(a.ranked_at || '') || byCreated(a, b));
const poolItems = () => inRegion().filter((r) => r.level == null).sort(byCreated);
// 编辑模式里某一档（null = 待评区）放着的餐厅：只有这次从待评区拖出来的
const editItems = (level) => editing.ids
  .filter((id) => editing.pending.get(id) === level)
  .map(byId).filter(Boolean).sort(byCreated);

const photoUrl = (path) => (path ? sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl : '');
const coverOf = (r) => (r.photos && r.photos[0] ? photoUrl(r.photos[0].thumb || r.photos[0].src) : '');
const avatarUrl = (path) => (path ? sb.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl : '');

// 头像：有图就显示图，没有就显示名字的第一个字
function avatarHtml(p, cls = '') {
  const c = `ava${cls ? ` ${cls}` : ''}`;
  if (p?.avatar) return `<span class="${c}"><img src="${esc(avatarUrl(p.avatar))}" alt="" draggable="false"></span>`;
  const first = [...displayName(p)][0] || '?';
  return `<span class="${c}" aria-hidden="true">${esc(first.toUpperCase())}</span>`;
}

/* ---------- 个人链接：网址后面加 ?u=用户名，打开就是这个人的榜单 ---------- */
const linkUser = () => (new URLSearchParams(location.search).get('u') || '').trim().toLowerCase();
const myLink = () => `${location.origin}${location.pathname}?u=${encodeURIComponent(state.me.username)}`;
// 把网址里的 ?u= 去掉（不刷新页面，也不留「返回」记录）
function dropLinkUser() {
  const url = new URL(location.href);
  if (!url.searchParams.has('u')) return;
  url.searchParams.delete('u');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

// 去看某个人的榜单：网址换成 ?u=用户名（浏览器的「返回」能回到上一份）。看的是自己的就等于回主页
function goBoard(username) {
  const p = state.profiles.find((x) => x.username === username);
  if (!p) return;
  if (state.me && p.board_id === state.me.board_id) { goMine(); return; }
  const url = new URL(location.href);
  url.searchParams.set('u', p.username);
  history.pushState(null, '', url.pathname + url.search + url.hash);
  switchBoard();
}

// 回到自己的榜单（访客：回到网站默认的那份）
function goMine() {
  const url = new URL(location.href);
  if (url.searchParams.has('u')) {
    url.searchParams.delete('u');
    history.pushState(null, '', url.pathname + url.search + url.hash);
  }
  switchBoard();
}

// 网址已经换好了，按网址重新加载榜单
async function switchBoard() {
  if (editing) exitEdit();
  closeAllSheets();
  closeFriendsMenu();
  commentDraft = null;
  await loadAll();
  window.scrollTo({ top: 0 });
  animateBoard();
}

/* ---------- 启动 ---------- */
function configProblem() {
  const url = cfg.supabaseUrl || '';
  const key = cfg.supabaseAnonKey || '';
  if (!url || !key || url.includes('YOUR_') || key.includes('YOUR_')) return null; // 走「还没配置」提示
  if (key.startsWith('sb_secret_')) return 'config.js 里填的是 secret key，这个绝对不能放进网页！请换成 publishable key，并去 Supabase 重新生成 secret key。';
  try {
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.role === 'service_role') return 'config.js 里填的是 service_role key，这个绝对不能放进网页！请换成 anon public key。';
  } catch { /* 不是 JWT 格式（例如 publishable key），没问题 */ }
  return '';
}

function init() {
  bindEvents();
  const problem = configProblem();
  if (problem === null) return showSetup();
  if (problem) return showSetup(problem);
  if (!window.supabase?.createClient) return showSetup('加载 Supabase 失败，请检查网络后刷新页面。');
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  $('#appView').hidden = false;
  renderAll();
  // 回调里不要直接 await supabase 调用（官方建议），所以用 setTimeout 放到下一轮
  sb.auth.onAuthStateChange((_event, session) => setTimeout(() => onSession(session), 0));
}

function showSetup(msg) {
  if (msg) $('#setupMsg').textContent = msg;
  $('#setupView').hidden = false;
  $('#appView').hidden = true;
}

async function onSession(session) {
  const user = session?.user || null;
  // 登录状态没变（比如只是 token 刷新）就不用重新加载
  if (state.loaded && (state.user?.id ?? null) === (user?.id ?? null)) return;
  if (editing) exitEdit();
  if (user && afterLogin) { afterLogin = false; dropLinkUser(); }
  state.user = user; // null = 访客，只能看
  await loadAll();
}

// 显示哪份榜单：网址里有 ?u=用户名 就看这个人的；没有的话，登录了看自己的，访客看 homeUser 的
let loadSeq = 0;
async function loadAll() {
  const seq = ++loadSeq; // 几次加载撞在一起时（比如刚好在切换榜单），只用最后一次的结果
  try {
    // select('*')：数据库还没加昵称、头像这两列时也照样能用
    const profiles = await must(sb.from('profiles').select('*'));
    const me = state.user ? profiles.find((p) => p.id === state.user.id) || null : null;
    const wanted = linkUser();
    const linked = wanted ? profiles.find((p) => p.username === wanted) || null : null;
    const boardId = linked ? linked.board_id : me ? me.board_id : await homeBoard(profiles);
    // 留言单独处理：拿不到（比如数据库还没升级）不影响看榜单。
    // 在看别人的榜单时，顺便拿一份自己的（账户里的统计、导出备份都要用自己的）
    const ownBoard = !!me && boardId === me.board_id;
    const [restaurants, talk, myRows] = boardId
      ? await Promise.all([
        must(sb.from('restaurants').select('*').eq('board_id', boardId)),
        sb.from('comments').select('*').eq('board_id', boardId),
        me && !ownBoard ? must(sb.from('restaurants').select('*').eq('board_id', me.board_id)) : null,
      ])
      : [[], { data: [], error: null }, null];
    if (seq !== loadSeq) return;
    if (state.user && !me) toast('没找到你的用户资料，请确认已经运行了最新的 schema.sql', true);
    if (wanted && !linked) { dropLinkUser(); toast(`没有找到用户「${wanted.slice(0, 20)}」`, true); }
    if (talk.error) console.warn('留言加载失败', talk.error);
    Object.assign(state, {
      profiles, me, boardId, restaurants,
      myRestaurants: me ? (ownBoard ? restaurants : myRows || []) : [],
      comments: talk.data || [], commentsError: talk.error ? errMsg(talk.error) : null,
      loadError: null,
    });
  } catch (e) {
    if (seq !== loadSeq) return;
    console.error(e);
    state.loadError = errMsg(e);
  }
  const first = !state.loaded;
  state.loaded = true;
  state.loadedAt = Date.now();
  renderAll();
  if (first) animateBoard(); // 第一次打开：标签一个接一个冒出来
}

// 访客看谁的榜：config.js 里的 homeUser；没填就看餐厅最多的那个库
async function homeBoard(profiles) {
  const home = cfg.homeUser && profiles.find((p) => p.username === String(cfg.homeUser).toLowerCase());
  if (home) return home.board_id;
  const rows = await must(sb.from('restaurants').select('board_id'));
  const count = {};
  rows.forEach((r) => { count[r.board_id] = (count[r.board_id] || 0) + 1; });
  const best = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
  return best || [...profiles].sort(byCreated)[0]?.board_id || null;
}

/* ---------- 渲染 ---------- */
function renderAll() {
  renderChrome();
  renderBoard();
  renderComments();
  if (detailId && $('#detailDialog').open) {
    if (byId(detailId)) renderDetail(); else closeSheet($('#detailDialog'));
  }
  if ($('#accountDialog').open) state.me ? renderAccount() : closeSheet($('#accountDialog'));
  if ($('#passwordDialog').open && !state.me) closeSheet($('#passwordDialog'));
  if ($('#profileDialog').open) renderProfile();
}

function renderChrome() {
  $('#regionName').textContent = REGIONS[region];
  $$('#regionMenu [data-region]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.region === region)));
  $$('#styleSeg [data-style]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.style === ratingStyle)));
  const me = state.me;
  $('#authBtn').innerHTML = me
    ? `${avatarHtml(me, 'ava-xs')}<span class="auth-name">${esc(displayName(me))}</span>`
    : esc(ALLOW_SIGNUP ? '登录 / 注册' : '登录');
  $('#editBtn').hidden = !isMember();
  // 看的不是自己的榜单（访客、别人的链接、好友下拉框）：顶上写「谁的榜单」；自己的不写
  const other = !!state.boardId && !isMember();
  $('#ownerBar').hidden = !other;
  if (other) {
    // 头像点一下，看这个人的统计
    $('#ownerAvatars').innerHTML = boardMembers().map((p) => `<button type="button" class="owner-ava" data-profile="${esc(p.id)}"`
      + ` aria-label="看 ${esc(displayName(p))} 的统计" title="${esc(displayName(p))}">${avatarHtml(p)}</button>`).join('');
    $('#ownerName').textContent = owners();
    $('#backMine').hidden = !me;
  }
  // 好友下拉框：不止一份榜单时就显示（没登录的访客也能用，同样只能看）
  $('#friendsWrap').hidden = allBoards().length < 2;
  if (!$('#friendsMenu').hidden) renderFriendsMenu();
}

/* ---------- 好友下拉框：所有人的榜单，点一下去看（只能看，不能改） ---------- */
function renderFriendsMenu() {
  const mine = state.me?.board_id;
  const boards = allBoards().sort((a, b) => Number(b.id === mine) - Number(a.id === mine)); // 自己的放最上面
  $('#friendsMenu').innerHTML = boards.map(({ id, members }) => {
    const label = id === mine ? '我的榜单' : members.map(displayName).join(' & ');
    return `<button type="button" role="menuitemradio" aria-checked="${id === state.boardId}" data-go-user="${esc(members[0].username)}">`
      + `<span class="fm-who"><span class="fm-avas">${members.map((p) => avatarHtml(p, 'ava-xs')).join('')}</span>`
      + `<span class="fm-name">${esc(label)}</span></span></button>`;
  }).join('');
}

function toggleFriendsMenu(e) {
  e.stopPropagation();
  const menu = $('#friendsMenu');
  if (menu.hidden) renderFriendsMenu();
  menu.hidden = !menu.hidden;
  $('#friendsBtn').setAttribute('aria-expanded', String(!menu.hidden));
  $('#regionMenu').hidden = true;
  $('#regionBtn').setAttribute('aria-expanded', 'false');
}

function closeFriendsMenu() {
  $('#friendsMenu').hidden = true;
  $('#friendsBtn').setAttribute('aria-expanded', 'false');
}

function chip(r, hit = false) {
  const cover = coverOf(r);
  return `<button type="button" class="chip${cover ? '' : ' nophoto'}${hit ? ' hit' : ''}" data-id="${esc(r.id)}"`
    + `${cover ? ` style="background-image:${esc(cssUrl(cover))}"` : ''} aria-label="${esc(r.name)}" title="${esc(r.name)}">`
    + `<span class="nm">${esc(r.name)}</span></button>`;
}

function matches(r, q) {
  if (!q) return true;
  return [r.name, ...(r.details || [])].some((s) => String(s).toLowerCase().includes(q));
}

// 搜索词（编辑模式里不搜索）
const searchQuery = () => (editing ? '' : $('#search').value.trim().toLowerCase());

function renderBoard() {
  const board = $('#board');
  const pool = $('#pool');
  if (!state.loaded) {
    board.innerHTML = '<p class="empty-note board-note">加载中…</p>';
    pool.innerHTML = '';
    $('#stats').textContent = '';
    return;
  }
  if (state.loadError) {
    board.innerHTML = `<p class="empty-note board-note">加载失败：${esc(state.loadError)}</p>`;
    pool.innerHTML = '';
    return;
  }
  const isEdit = !!editing;
  const q = searchQuery();
  // 搜索时只留下相关的餐厅（高亮，顺序不变），不相关的先藏起来
  const shown = (list) => (q ? list.filter((r) => matches(r, q)) : list);
  const tierStyle = ratingStyle === 'tier';
  const top = (level) => (level === 10 ? ' top' : '');

  // 左边的等级：字母 / 数字样式每行一个。
  // 夯拉样式 6 个色块，夹在中间的那几行被上下两个色块各分一半；名字单独一层，正对着它自己那一行
  const labels = tierStyle
    ? TIERS.flatMap(({ name, level }) => {
      const [from, span] = tierSpan(level);
      return [
        `<div class="tier-label lv-${level}${top(level)}" style="grid-row:${from} / span ${span}"></div>`,
        `<div class="tier-name lv-${level}" style="grid-row:${halfOf(level)} / span 2">${esc(name)}</div>`,
      ];
    })
    : LEVELS_BEST_FIRST.map((level) => `<div class="tier-label lv-${level}${top(level)}" style="grid-row:${halfOf(level)} / span 2">${esc(levelLabel(level))}</div>`);
  // 右边始终是 10 行，每行用自己等级的颜色（拖动时的高亮）。
  // 夯拉样式里夹在中间的 9、7、5、3 行，颜色正好在上下两个名字的颜色之间
  const rows = LEVELS_BEST_FIRST.map((level) => {
    const items = isEdit ? editItems(level) : shown(rankedAt(level));
    return `<div class="tier lv-${level}${items.length ? ' has' : ' empty'}${top(level)}" style="grid-row:${halfOf(level)} / span 2"${isEdit ? ` data-drop="${level}"` : ''}>`
      + `<div class="track">${items.map((r) => chip(r, !!q)).join('')}</div></div>`;
  });
  board.classList.toggle('tier-style', tierStyle);
  board.innerHTML = labels.join('') + rows.join('');

  const waiting = isEdit ? editItems(null) : shown(poolItems());
  let emptyNote;
  if (isEdit) emptyNote = editing.ids.length ? '都排好了，点左上角「完成」保存' : '待评区是空的，先添加餐厅吧';
  else if (q) emptyNote = '待评区里没有相关的餐厅';
  else emptyNote = isMember() ? '新添加的餐厅会先放在这里，点「编辑」把它们排进上面的档' : '这里是还没排的餐厅';
  pool.innerHTML = `<div class="pool-head"><span>待评 · ${waiting.length}</span>`
    + `<span>${isEdit ? '按住拖到上面' : '按添加时间'}</span></div>`
    + `<div class="track">${waiting.length ? waiting.map((r) => chip(r, !!q)).join('') : `<span class="empty-note">${emptyNote}</span>`}</div>`;
  if (isEdit) pool.dataset.drop = 'pool'; else delete pool.dataset.drop;
  pool.classList.remove('drop-hover');

  const hits = q ? inRegion().filter((r) => matches(r, q)).length : 0;
  $('#searchInfo').textContent = q ? (hits ? `找到 ${hits} 家` : '没找到相关的餐厅') : '';
  const ranked = inRegion().filter((r) => r.level != null).length;
  const who = owners();
  $('#stats').textContent = `${who ? `${who} 的排行 · ` : ''}${REGIONS[region]} · 已排 ${ranked} 家 · 待评 ${poolItems().length} 家`;
}

function onSearchInput() {
  $('.search').classList.toggle('has-q', !!$('#search').value);
  renderBoard();
}

/* ---------- 弹窗 ----------
   打开：手机上从底部滑上来，电脑上在中间放大淡入（style.css 里的 sheet-in / pop-in）。
   关闭：先把动画反着播一遍（加上 closing），播完再真正关掉。 */
const closing = new Map(); // 正在播「关」动画的弹窗 → 取消函数

function openSheet(dlg) {
  closing.get(dlg)?.(); // 正在关的又被打开：不关了
  if (!dlg.classList.contains('viewer')) {
    // 从一个弹窗换到另一个：旧的直接关掉，新的背景也不再淡入一次（不然背景会闪一下）。
    // 全屏大图例外：它是叠在细节弹窗上面的，看完要回到细节
    const others = $$('dialog[open]').filter((d) => d !== dlg);
    dlg.classList.toggle('swap', others.length > 0);
    others.forEach((d) => { closing.get(d)?.(); d.close(); });
  }
  if (!dlg.open) dlg.showModal();
}

function closeSheet(dlg) {
  if (!dlg.open || closing.has(dlg)) return;
  if (reduceMotion()) { dlg.close(); return; }
  dlg.classList.add('closing');
  let timer = 0;
  const finish = (closeIt) => {
    clearTimeout(timer);
    dlg.removeEventListener('animationend', onEnd);
    closing.delete(dlg);
    dlg.classList.remove('closing');
    if (closeIt && dlg.open) dlg.close();
  };
  const onEnd = (e) => { if (e.target === dlg && !e.pseudoElement) finish(true); };
  dlg.addEventListener('animationend', onEnd);
  timer = setTimeout(() => finish(true), 360); // 万一收不到「动画播完」的通知，也到时间就关
  closing.set(dlg, () => finish(false));
}

function closeAllSheets() {
  $$('dialog[open]').forEach(closeSheet);
}

/* ---------- 细节弹窗 ---------- */
function openDetail(id) {
  if (!byId(id)) return;
  detailId = id;
  renderDetail();
  openSheet($('#detailDialog'));
  requestAnimationFrame(checkNameOverflow);
}

function renderDetail() {
  const r = byId(detailId);
  if (!r) return;
  const photos = r.photos || [];
  const box = r.level
    ? `<span class="lvbox lv-${r.level}${ratingStyle === 'letter' && LETTERS[r.level].length > 1 ? ' wide' : ''}" title="${esc(levelLabel(r.level, 'tier'))}">${esc(boxLabel(r.level))}</span>`
    : '<span class="lvbox lv-none" title="还没排">待</span>';
  const n = photos.length;
  const pics = n
    ? carouselHtml(r, 'carousel', { hint: true }) + (n > 1 ? `<p class="counter" id="carouselCounter">1 / ${n}</p>` : '')
    : '<div class="no-photo">没有图片</div>';
  const details = (r.details || []).length
    ? `<div class="d-details">${r.details.map((d) => `<p>${esc(d)}</p>`).join('')}</div>`
    : '<p class="d-details muted small">还没有写细节</p>';
  const meta = `由 ${esc(nameOf(r.created_by))} 添加 · ${r.level ? `由 ${esc(nameOf(r.ranked_by))} 排序（${esc(levelLabel(r.level, 'tier'))} / ${LETTERS[r.level]} / ${r.level}）` : '还没排序'}`;
  const actions = isMember()
    ? `<div class="d-actions">
        <button type="button" class="ghost small-btn" data-act="edit">编辑</button>
        ${r.level ? '<button type="button" class="ghost small-btn" data-act="unrank">放回待评</button>' : ''}
        <button type="button" class="danger small-btn" data-act="delete">删除</button>
      </div>`
    : '';
  $('#detailBody').innerHTML = `
    <div class="d-head">
      ${box}
      <div class="d-name" id="dName">
        <h2 id="detailName">${esc(r.name)}</h2>
        <button type="button" class="name-toggle" id="nameToggle" hidden aria-label="展开完整名称" aria-expanded="false">
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 1.5 9 6l-5.5 4.5z" fill="currentColor"/></svg>
        </button>
      </div>
      <button type="button" class="icon-btn" data-close aria-label="关闭">×</button>
    </div>
    ${pics}
    ${details}
    <p class="d-meta">${meta}</p>
    ${actions}`;
  // 点一下图片（不是滑动）就全屏看大图
  detailCarousel = n
    ? setupCarousel($('#carousel'), n, { counter: $('#carouselCounter'), onTap: (i) => openViewer(r, i) })
    : null;
  requestAnimationFrame(checkNameOverflow);
}

const ZOOM_ICON = '<svg viewBox="0 0 16 16"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// 图片轮播的 HTML（细节弹窗和全屏大图共用）。每张图都完整显示（不裁切，多出来的地方是黑边）。
// 多张图时首尾相连：最前面放一张「最后一张」的副本，最后面放一张「第一张」的副本（见 setupCarousel）；
// 有鼠标的电脑上图片两边有 ‹ › 按钮，手机上用手指滑。hint = 右下角「点开看大图」的小图标。
function carouselHtml(r, id, { cls = '', hint = false } = {}) {
  const photos = r.photos || [];
  const n = photos.length;
  const slide = (p, i, copy) => `<div class="slide"${copy ? ' aria-hidden="true"' : ''}>`
    + `<img src="${esc(photoUrl(p.src))}" alt="${copy ? '' : esc(`${r.name} 第 ${i + 1} 张图`)}" draggable="false"></div>`;
  const track = n > 1
    ? slide(photos[n - 1], n - 1, true) + photos.map((p, i) => slide(p, i, false)).join('') + slide(photos[0], 0, true)
    : photos.map((p, i) => slide(p, i, false)).join('');
  const nav = n > 1
    ? '<button type="button" class="nav prev" aria-label="上一张">‹</button><button type="button" class="nav next" aria-label="下一张">›</button>'
    : '';
  const zoom = hint ? `<span class="zoom-hint" aria-hidden="true">${ZOOM_ICON}</span>` : '';
  return `<div class="carousel${cls ? ` ${cls}` : ''}" id="${id}" tabindex="0" role="group" aria-label="${hint ? '图片，点一下看大图' : '大图'}">`
    + `<div class="slides"${n > 1 ? ' style="transform:translateX(-100%)"' : ''}>${track}</div>${nav}${zoom}</div>`;
}

// 全屏看大图：黑底，整张图尽量放大并完整显示；左右滑 / ‹ › / 键盘左右键翻页，点一下图片或 × 关闭
function openViewer(r, index) {
  const n = (r.photos || []).length;
  if (!n) return;
  $('#viewerBody').innerHTML = carouselHtml(r, 'viewerCarousel', { cls: 'viewer-carousel' })
    + '<button type="button" class="icon-btn viewer-close" data-close aria-label="关闭大图">×</button>'
    + (n > 1 ? '<p class="viewer-counter" id="viewerCounter"></p>' : '');
  const dlg = $('#photoViewer');
  openSheet(dlg);
  viewerCarousel = setupCarousel($('#viewerCarousel'), n, {
    counter: $('#viewerCounter'),
    first: index,
    onTap: () => closeSheet(dlg),
  });
}

// 名字太长：折叠成一行，后面加一个小三角，点三角展开
function checkNameOverflow() {
  const box = $('#dName');
  if (!box || box.classList.contains('open')) return;
  const h = $('h2', box);
  $('#nameToggle').hidden = h.scrollWidth <= h.clientWidth + 1;
}

// 多张图左右滑，首尾相连：在最后一张往左滑，第一张从右边接着滑进来；在第一张往右滑，最后一张从左边滑进来。
// 做法：轨道是 [最后一张的副本, 第 1 张, …, 第 n 张, 第一张的副本]，
// 滑到副本上、动画一结束，就不带动画地跳回真的那一张（两张长得一样，看不出来）。
// 选项：counter = 显示「2 / 3」的元素；first = 一开始显示第几张（0 开始）；onTap(第几张) = 点了一下（不是滑动）。
// 返回 { show(第几张), index() }，用来在细节弹窗和大图之间同步停在哪一张。
function setupCarousel(root, n, { counter = null, first = 0, onTap = null } = {}) {
  let dragged = false; // 刚才是不是滑动（滑动松手后浏览器可能还会发一次 click，不能当成点击）
  const tapAt = () => onTap?.(n > 1 ? real() - 1 : 0);
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter') tapAt(); });
  if (n < 2) { // 只有一张：不用滑，点一下看大图
    root.addEventListener('click', tapAt);
    return { show() {}, index: () => 0 };
  }
  const slides = $('.slides', root);
  let p = 1; // 轨道上的位置：0 = 最后一张的副本，1..n = 真的，n + 1 = 第一张的副本
  let start = null;
  let settleTimer = 0;
  const real = () => (p === 0 ? n : p === n + 1 ? 1 : p);
  const showCounter = () => { if (counter) counter.textContent = `${real()} / ${n}`; };
  const place = (dx = 0) => { slides.style.transform = `translateX(calc(${-p * 100}% + ${dx}px))`; };
  // 不带动画直接放到位置 k（正在播的动画也会立刻结束）
  const jump = (k) => {
    slides.classList.add('dragging');
    p = k;
    place();
    void slides.offsetWidth; // 先让浏览器按这个位置画好，再把动画打开
    slides.classList.remove('dragging');
  };
  const settle = () => { // 如果停在副本上，换成真的那张
    clearTimeout(settleTimer);
    jump(real());
  };
  const moveTo = (k) => { // 带动画滑到位置 k
    p = k;
    place();
    showCounter();
    // 正常是动画结束（transitionend）时换回真的那张；万一浏览器没发这个事件，过一会儿也会换
    clearTimeout(settleTimer);
    if (p === 0 || p === n + 1) settleTimer = setTimeout(settle, 450);
  };
  slides.addEventListener('transitionend', (e) => { if (e.target === slides) settle(); });
  root.addEventListener('pointerdown', (e) => {
    settle();
    dragged = false;
    start = { x: e.clientX, y: e.clientY, dx: 0, on: false, id: e.pointerId };
  });
  root.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!start.on && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
      start.on = true;
      slides.classList.add('dragging');
      try { root.setPointerCapture(e.pointerId); } catch { /* 手指已经抬起等情况，不影响滑动 */ }
    }
    if (start.on) {
      start.dx = dx;
      place(dx);
    }
  });
  const end = () => {
    if (!start) return;
    const { on, dx } = start;
    start = null;
    dragged = on;
    slides.classList.remove('dragging');
    if (on && dx < -40) moveTo(p + 1); // 往左滑：下一张（最后一张之后接第一张）
    else if (on && dx > 40) moveTo(p - 1); // 往右滑：上一张（第一张之前接最后一张）
    else place(); // 滑得不够远，弹回去
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    settle();
    moveTo(p + (e.key === 'ArrowRight' ? 1 : -1));
  });
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('.nav');
    if (btn) { // ‹ › 按钮：和滑动一样首尾相连
      settle();
      moveTo(p + (btn.classList.contains('next') ? 1 : -1));
      return;
    }
    if (dragged) { dragged = false; return; } // 刚滑完，不算点击
    tapAt();
  });
  jump(first + 1);
  showCounter();
  return {
    show: (i) => { jump(i + 1); showCounter(); }, // 不带动画直接显示第 i 张
    index: () => real() - 1,
  };
}

/* ---------- 添加 / 编辑餐厅 ---------- */
function openEditor(r = null) {
  if (!state.me) return openAuth('login', '登录后才能添加餐厅');
  if (!isMember()) return toast(`这是 ${owners()} 的榜单，回到自己的榜单才能添加`, true);
  form = {
    id: r?.id || null,
    photos: (r?.photos || []).map((p) => ({ kind: 'old', src: p.src, thumb: p.thumb, preview: photoUrl(p.thumb || p.src) })),
    removed: [],
  };
  $('#editTitle').textContent = r ? '编辑餐厅' : `添加到 ${REGIONS[region]}`;
  $('#editSubmit').textContent = '完成';
  const f = $('#editForm');
  f.reset();
  f.elements.name.value = r?.name || '';
  f.elements.name.placeholder = pick(NAME_HINTS);
  $('#detailFields').innerHTML = '';
  (r?.details || []).forEach((d) => addDetailField(d, false));
  updateDetailEmpty();
  renderPhotoSlots();
  openSheet($('#editDialog'));
  $('#editDialog').scrollTop = 0;
}

function renderPhotoSlots() {
  const slots = form.photos.map((p, i) => `
    <div class="photo-slot">
      <img src="${esc(p.preview)}" alt="第 ${i + 1} 张图">
      ${i === 0 ? '<span class="cover-tag">封面</span>' : ''}
      <button type="button" class="icon-btn" data-rm-photo="${i}" aria-label="删掉这张图">×</button>
    </div>`).join('');
  const add = form.photos.length < MAX_PHOTOS
    ? '<button type="button" class="photo-add" id="photoAddBtn" aria-label="添加图片">+</button>'
    : '';
  $('#photoSlots').innerHTML = slots + add;
}

async function addPhotos(files) {
  for (const file of files) {
    if (form.photos.length >= MAX_PHOTOS) { toast(`最多 ${MAX_PHOTOS} 张图`); break; }
    if (!/^image\//.test(file.type || 'image/')) { toast(`「${file.name}」不是图片`, true); continue; }
    if (file.size > MAX_FILE_MB * 1024 * 1024) { toast(`「${file.name}」太大了，每张最多 ${MAX_FILE_MB} MB`, true); continue; }
    let thumb;
    let clean;
    try {
      thumb = await makeThumb(file);
    } catch {
      toast('这张图片浏览器打不开（可能是 HEIC 格式），请换成 JPG 或 PNG', true);
      continue;
    }
    try {
      clean = await stripLocation(file); // 上传的是去掉位置信息之后的那份
    } catch (e) {
      console.error(e);
      toast(`「${file.name}」处理失败，请换一张`, true);
      continue;
    }
    form.photos.push({ kind: 'new', file: clean, thumbBlob: thumb, preview: URL.createObjectURL(thumb) });
    renderPhotoSlots();
  }
}

// 把图片画到画布上再存成 JPG（长边最多 maxEdge 像素）。画布不会带上原图的任何附加信息（位置、时间等）
async function drawToJpeg(file, maxEdge, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * s));
    c.height = Math.max(1, Math.round(img.naturalHeight * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', quality));
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 缩略图：长边 360px 的 JPG，只用在标签封面和添加页预览；细节弹窗里看的是原图
const makeThumb = (file) => drawToJpeg(file, THUMB_PX, 0.82);

/* ---------- 上传前去掉照片里的位置信息 ----------
   手机拍的照片里常常写着拍摄地点（GPS 坐标），而网站上的图片谁都能下载，所以上传前先去掉：
   - JPG：把 EXIF 里 GPS 那一组清零，XMP / IPTC（也可能写着地点）的内容抹成空白。
          直接改原文件的字节，不重新压缩：像素、方向、颜色和原图完全一样，文件大小也不变。
   - PNG：去掉 EXIF 块和文字块（XMP 也存在文字块里）。
   - GIF：本来就没有位置信息，原样上传。
   - 其他（HEIC、WebP…）或者文件结构看不懂：重新画成 JPG（长边最多 4096 像素），附加信息全部去掉。
     HEIC 本来只有 Safari 能显示，转成 JPG 以后大家都能看。 */
async function stripLocation(file) {
  const b = new Uint8Array(await file.arrayBuffer());
  const base = file.name.replace(/\.[^.]*$/, '') || 'photo';
  if (b[0] === 0xFF && b[1] === 0xD8) {
    if (scrubJpeg(b)) return new File([b], `${base}.jpg`, { type: 'image/jpeg' });
  } else if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') {
    const png = stripPng(b);
    if (png) return new File([png], `${base}.png`, { type: 'image/png' });
  } else if (ascii(b, 0, 3) === 'GIF') {
    return file;
  }
  const jpg = await drawToJpeg(file, 4096, 0.9);
  return new File([jpg], `${base}.jpg`, { type: 'image/jpeg' });
}

const ascii = (b, start, n) => String.fromCharCode(...b.subarray(start, start + n));

// 在 JPG 的字节里原地抹掉位置信息。返回 true = 处理好了；false = 文件结构看不懂（交给重新编码）
function scrubJpeg(b) {
  let i = 0;
  // 一个文件里可能接着好几张图（比如 iPhone 的 HDR 增益图），每张都处理
  while (i + 1 < b.length && b[i] === 0xFF && b[i + 1] === 0xD8) {
    i += 2;
    for (;;) {
      while (i + 1 < b.length && b[i] === 0xFF && b[i + 1] === 0xFF) i++; // 填充字节
      if (i + 2 > b.length || b[i] !== 0xFF) return false;
      const m = b[i + 1];
      if (m === 0xD9) { i += 2; break; } // 这张图结束（结束标记只有 2 个字节，没有长度）
      if (i + 4 > b.length) return false;
      const len = (b[i + 2] << 8) | b[i + 3];
      const s = i + 4; // 这一段内容的开始
      const e = i + 2 + len; // 这一段的结束
      if (len < 2 || e > b.length) return false;
      if (m === 0xE1 && ascii(b, s, 6) === 'Exif\0\0') {
        scrubExifGps(b, s + 6, e);
      } else if (m === 0xE1 || m === 0xED) { // XMP、IPTC 等：保留开头的名字，后面的内容抹成空白
        let z = s;
        while (z < e && z < s + 80 && b[z] !== 0) z++;
        b.fill(m === 0xE1 ? 0x20 : 0x00, Math.min(z + 1, e), e);
      }
      if (m === 0xDA) { // 后面是压缩的图像数据：跳过，找下一个标记
        let j = e;
        while (j + 1 < b.length && !(b[j] === 0xFF && b[j + 1] !== 0x00 && (b[j + 1] < 0xD0 || b[j + 1] > 0xD7))) j++;
        if (j + 1 >= b.length) return false;
        i = j;
      } else {
        i = e;
      }
    }
  }
  // 保险起见：文件后面如果还藏着别的 EXIF（比如附带的小图），也清掉里面的 GPS
  for (let k = i; k + 10 <= b.length; k++) {
    if (b[k] === 0xFF && b[k + 1] === 0xE1 && ascii(b, k + 4, 6) === 'Exif\0\0') {
      scrubExifGps(b, k + 10, Math.min(b.length, k + 2 + ((b[k + 2] << 8) | b[k + 3])));
    }
  }
  return true;
}

// EXIF 是 TIFF 格式：主图（IFD0）和缩略图（IFD1）里如果有 GPSInfo（0x8825），就把它指向的 GPS 那一组
// 每一条、以及每一条指向的数据都清零（纬度、经度、海拔、时间都在里面）
function scrubExifGps(b, t, end) {
  const le = b[t] === 0x49; // II = 小端，MM = 大端
  const head = le ? [0x49, 0x49, 0x2A, 0x00] : [0x4D, 0x4D, 0x00, 0x2A];
  if (head.some((v, k) => b[t + k] !== v)) return;
  const ok = (o, n) => o >= t && o + n <= end;
  const u16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o) => (le
    ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24))
    : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3])) >>> 0;
  const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]; // TIFF 每种数据类型一个值占几个字节
  const wipeIfd = (g) => {
    if (!ok(g, 2)) return;
    const n = u16(g);
    for (let k = 0; k < n; k++) {
      const ent = g + 2 + k * 12;
      if (!ok(ent, 12)) break;
      const size = (SIZE[u16(ent + 2)] || 1) * u32(ent + 4);
      const off = t + u32(ent + 8);
      if (size > 4 && ok(off, size)) b.fill(0, off, off + size); // 放不进条目里的数据在别处，一起清零
      b.fill(0, ent, ent + 12);
    }
    b[g] = 0;
    b[g + 1] = 0; // 条目数改成 0
  };
  let ifd = u32(t + 4);
  for (let round = 0; round < 2 && ifd; round++) {
    const p = t + ifd;
    if (!ok(p, 2)) break;
    const n = u16(p);
    for (let k = 0; k < n; k++) {
      const ent = p + 2 + k * 12;
      if (!ok(ent, 12)) break;
      if (u16(ent) === 0x8825) wipeIfd(t + u32(ent + 8));
    }
    ifd = ok(p + 2 + n * 12, 4) ? u32(p + 2 + n * 12) : 0;
  }
}

// PNG：去掉 eXIf（EXIF）、tEXt / zTXt / iTXt（文字，XMP 也存在这里）、tIME 这几种块。看不懂就返回 null
function stripPng(b) {
  const DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
  const parts = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (!DROP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') return new Blob(parts, { type: 'image/png' });
  }
  return null;
}

function extOf(file) {
  const fromType = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif' }[file.type];
  return fromType || (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
}

// 上传原图（原始尺寸，不压缩）+ 缩略图
async function uploadPhoto(p) {
  const key = `${state.boardId}/${uid()}`;
  const src = `${key}.${extOf(p.file)}`;
  const thumb = `${key}.thumb.jpg`;
  const bucket = sb.storage.from(BUCKET);
  await must(bucket.upload(src, p.file, { contentType: p.file.type || 'image/jpeg', cacheControl: '31536000', upsert: false }));
  try {
    await must(bucket.upload(thumb, p.thumbBlob, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false }));
  } catch (e) {
    await bucket.remove([src]);
    throw e;
  }
  return { src, thumb };
}

// 删图片文件：如果还有别的餐厅在用（比如解绑后对方那份复制品），就留着
async function removePhotoFiles(photos) {
  for (const p of photos) {
    try {
      const users = await must(sb.from('restaurants').select('id').contains('photos', JSON.stringify([{ src: p.src }])));
      if (users.length) continue;
      await sb.storage.from(BUCKET).remove([p.src, p.thumb].filter(Boolean));
    } catch (e) {
      console.warn('删除图片文件失败', e);
    }
  }
}

function addDetailField(text = '', focus = true) {
  const wrap = document.createElement('div');
  wrap.className = 'detail-field';
  wrap.innerHTML = `<textarea rows="3" maxlength="${MAX_DETAIL}" placeholder="写点什么：推荐菜、环境、那天发生的小事…"></textarea>`
    + '<button type="button" class="icon-btn" data-rm-detail aria-label="删掉这条细节">×</button>'
    + `<span class="count">0/${MAX_DETAIL}</span>`;
  const ta = $('textarea', wrap);
  ta.value = text;
  $('.count', wrap).textContent = `${ta.value.length}/${MAX_DETAIL}`;
  $('#detailFields').append(wrap);
  updateDetailEmpty();
  if (focus) ta.focus();
}

function updateDetailEmpty() {
  $('#detailEmpty').hidden = $$('#detailFields .detail-field').length > 0;
}

async function submitEditor(e) {
  e.preventDefault();
  const f = $('#editForm');
  const name = f.elements.name.value.trim();
  if (!name) {
    toast('先写个名称', true);
    f.elements.name.focus();
    return;
  }
  const details = $$('#detailFields textarea').map((t) => t.value.trim().slice(0, MAX_DETAIL)).filter(Boolean);
  const btn = $('#editSubmit');
  await busy(btn, async () => {
    const fresh = form.photos.filter((p) => p.kind === 'new');
    const uploaded = [];
    try {
      for (const [i, p] of fresh.entries()) {
        btn.textContent = `上传图片 ${i + 1}/${fresh.length}…`;
        uploaded.push(Object.assign(p, await uploadPhoto(p)));
      }
      btn.textContent = '保存中…';
      const photos = form.photos.map((p) => ({ src: p.src, thumb: p.thumb }));
      if (form.id) {
        await must(sb.from('restaurants').update({ name, details, photos }).eq('id', form.id));
      } else {
        await must(sb.from('restaurants').insert({ board_id: state.boardId, region, name, details, photos }));
      }
    } catch (err) {
      // 存失败了：刚传上去的图删掉，不留垃圾
      if (uploaded.length) await sb.storage.from(BUCKET).remove(uploaded.flatMap((p) => [p.src, p.thumb]));
      uploaded.forEach((p) => { p.kind = 'new'; delete p.src; delete p.thumb; });
      btn.textContent = '完成';
      throw err;
    }
    const wasNew = !form.id;
    const removed = form.removed;
    form.photos.forEach((p) => p.kind === 'new' && URL.revokeObjectURL(p.preview));
    closeSheet($('#editDialog'));
    btn.textContent = '完成';
    toast(wasNew ? `「${name}」放进待评区了` : '已保存');
    await loadAll();
    if (removed.length) removePhotoFiles(removed);
    if (wasNew) $('#pool').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

/* ---------- 编辑模式（拖动排序） ---------- */
async function enterEdit() {
  if (!isMember() || editing) return;
  closeAllSheets();
  $('#regionMenu').hidden = true;
  await loadAll(); // 先拿最新的待评区（另一个人可能刚加了餐厅）
  if (!isMember()) return;
  const ids = poolItems().map((r) => r.id);
  editing = { ids, pending: new Map(ids.map((id) => [id, null])) };
  document.body.classList.add('editing');
  renderBoard();
  window.scrollTo({ top: 0 });
  animateBoard();
}

function exitEdit() {
  editing = null;
  document.body.classList.remove('editing');
  renderBoard();
}

const placedCount = () => (editing ? [...editing.pending.values()].filter((v) => v != null).length : 0);

async function finishEdit() {
  if (!editing) return;
  const items = [...editing.pending].filter(([, level]) => level != null).map(([id, level]) => ({ id, level }));
  if (!items.length) { exitEdit(); animateBoard(); return; }
  await busy($('#doneBtn'), async () => {
    const n = await must(sb.rpc('save_ranking', { items }));
    exitEdit();
    toast(n < items.length ? `保存了 ${n} 家（有 ${items.length - n} 家刚被删掉了）` : `排好了 ${n} 家`);
    await loadAll();
    animateBoard();
  });
}

function cancelEdit() {
  if (placedCount() && !confirm('刚才排的都不保存了？')) return;
  exitEdit();
  animateBoard();
}

// 按住（手机约 0.25 秒；电脑直接拖）待评区或刚放进去的标签，拖到某一档
function onDragDown(e) {
  if (!editing || drag) return;
  const el = e.target.closest('.chip[data-id]');
  if (!el || (e.pointerType === 'mouse' && e.button !== 0)) return;
  drag = {
    id: el.dataset.id, el, pid: e.pointerId, touch: e.pointerType !== 'mouse',
    x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY,
    active: false, target: null, slot: null, ghost: null, timer: 0, raf: 0,
  };
  if (drag.touch) drag.timer = setTimeout(startDrag, 250);
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragUp);
  window.addEventListener('pointercancel', onDragCancel);
}

function onDragMove(e) {
  if (!drag || e.pointerId !== drag.pid) return;
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (!drag.active) {
    const d = Math.hypot(drag.x - drag.x0, drag.y - drag.y0);
    if (!drag.touch && d > 4) startDrag();
    else if (drag.touch && d > 10) endDrag(false); // 手指一按就动：是在滑动页面，不是拖
    return;
  }
  e.preventDefault();
  placeGhost();
  updateTarget();
}

function startDrag() {
  if (!drag || drag.active) return;
  drag.active = true;
  const r = drag.el.getBoundingClientRect();
  drag.offX = Math.min(Math.max(drag.x - r.left, 0), r.width);
  drag.offY = Math.min(Math.max(drag.y - r.top, 0), r.height);
  const g = drag.el.cloneNode(true);
  g.classList.add('drag-ghost');
  g.classList.remove('hit');
  g.removeAttribute('data-id');
  g.style.width = `${r.width}px`;
  g.style.height = `${r.height}px`;
  document.body.append(g);
  drag.ghost = g;
  drag.el.classList.add('lifted');
  navigator.vibrate?.(10);
  placeGhost();
  updateTarget();
  drag.raf = requestAnimationFrame(autoScroll);
}

function placeGhost() {
  drag.ghost.style.transform = `translate(${drag.x - drag.offX}px, ${drag.y - drag.offY}px) scale(1.08)`;
}

const dropLevel = (t) => (t.dataset.drop === 'pool' ? null : Number(t.dataset.drop));

// 手指所在的高度对应哪一行（手指在左边的等级列上也算；夯拉样式里一个名字旁边有好几行，靠高度区分）。
// 待评区在最上层（编辑时贴在屏幕底部），先看它；顶上的「完成」栏挡住的地方不算。
function dropTargetAt(y) {
  const inside = (el) => { const r = el.getBoundingClientRect(); return y >= r.top && y < r.bottom; };
  const pool = $('#pool');
  if (inside(pool)) return pool;
  if (y < $('#listHead').getBoundingClientRect().bottom) return null;
  return $$('#board .tier[data-drop]').find(inside) || null;
}

// 手指对着的那一行高亮，并且在它最终会落下的位置（按添加时间）留一个虚线空位 —— 吸附
function updateTarget() {
  const t = dropTargetAt(drag.y);
  if (t === drag.target) return;
  clearTarget();
  drag.target = t;
  if (!t) return;
  t.classList.add('drop-hover');
  if (drag.el.closest('[data-drop]') === t) { drag.slot = drag.el; return; } // 还在原来那一档
  const track = $('.track', t);
  const me = byId(drag.id);
  const others = editItems(dropLevel(t)).filter((r) => r.id !== drag.id);
  const next = others.find((r) => byCreated(r, me) > 0);
  const slot = document.createElement('div');
  slot.className = 'chip slot';
  $('.empty-note', track)?.setAttribute('hidden', '');
  track.insertBefore(slot, next ? $(`.chip[data-id="${CSS.escape(next.id)}"]`, track) : null);
  drag.slot = slot;
  const tr = track.getBoundingClientRect();
  const sr = slot.getBoundingClientRect();
  if (sr.left < tr.left || sr.right > tr.right) track.scrollLeft += sr.left - tr.left - (tr.width - sr.width) / 2;
}

function clearTarget() {
  if (drag.target) {
    drag.target.classList.remove('drop-hover');
    $('.empty-note', drag.target)?.removeAttribute('hidden');
  }
  if (drag.slot && drag.slot !== drag.el) drag.slot.remove();
  drag.target = null;
  drag.slot = null;
}

// 拖到屏幕上下边缘时自动滚动
function autoScroll() {
  if (!drag || !drag.active) return;
  const top = $('#listHead').getBoundingClientRect().bottom;
  const bottom = $('#pool').getBoundingClientRect().top;
  let v = 0;
  if (drag.y < top + 36) v = -Math.min(14, Math.ceil((top + 36 - drag.y) / 3));
  else if (drag.y > bottom - 36 && drag.y < bottom) v = Math.min(14, Math.ceil((drag.y - bottom + 36) / 3));
  if (v) {
    const before = window.scrollY;
    window.scrollBy(0, v);
    if (window.scrollY !== before) { drag.target && clearTarget(); updateTarget(); }
  }
  drag.raf = requestAnimationFrame(autoScroll);
}

function onDragUp(e) { if (drag && e.pointerId === drag.pid) endDrag(true); }
function onDragCancel(e) { if (drag && e.pointerId === drag.pid) endDrag(false); }

function endDrag(commit) {
  const d = drag;
  drag = null;
  clearTimeout(d.timer);
  cancelAnimationFrame(d.raf);
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragUp);
  window.removeEventListener('pointercancel', onDragCancel);
  if (!d.active) return;
  const t = commit ? d.target : null;
  const dest = (t && d.slot) || d.el;
  const r = dest.getBoundingClientRect();
  d.ghost.classList.add('settle');
  d.ghost.style.transform = `translate(${r.left}px, ${r.top}px) scale(1)`;
  if (t && editing) editing.pending.set(d.id, dropLevel(t));
  setTimeout(() => {
    d.ghost.remove();
    d.target?.classList.remove('drop-hover');
    d.el.classList.remove('lifted');
    renderBoard();
    // 放进新的一档：落地时轻轻弹一下
    const placed = t && $(`main .chip[data-id="${CSS.escape(d.id)}"]`);
    if (placed && !reduceMotion() && placed.animate) {
      placed.animate([{ transform: 'scale(1.1)' }, { transform: 'scale(.97)' }, { transform: 'none' }], { duration: 340, easing: EASE_OUT });
    }
  }, 180);
}

/* ---------- 登录 / 注册 ---------- */
function openAuth(mode = 'login', lead = '') {
  closeAllSheets();
  setAuthMode(mode);
  $('#authLead').textContent = lead;
  $('#authLead').hidden = !lead;
  openSheet($('#authDialog'));
}

function setAuthMode(mode) {
  if (!ALLOW_SIGNUP) mode = 'login'; // 不开放注册时只有登录
  authMode = mode;
  const f = $('#authForm');
  $$('#authDialog .tabs button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $$('#authForm .signup-only').forEach((el) => { el.hidden = mode !== 'signup'; });
  $('#authTitle').textContent = mode === 'signup' ? '注册' : '登录';
  $('#authSubmit').textContent = mode === 'signup' ? '注册' : '登录';
  f.elements.password.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  f.elements.password2.value = '';
  $('#authMsg').textContent = '';
  setFieldMsg('username', '');
  setFieldMsg('password2', '');
  if (mode === 'signup') checkUsername();
}

function setFieldMsg(name, text, kind = '') {
  const el = $(`#authForm .field-msg[data-for="${name}"]`);
  el.textContent = text;
  el.classList.toggle('err', kind === 'err');
  el.classList.toggle('ok', kind === 'ok');
}

let nameTimer;
let nameSeq = 0;
function checkUsername() {
  clearTimeout(nameTimer);
  if (authMode !== 'signup') return;
  const u = $('#authForm').elements.username.value.trim().toLowerCase();
  if (!u) return setFieldMsg('username', '');
  if (!USERNAME_RE.test(u)) return setFieldMsg('username', '只能用英文字母和数字，3–20 位', 'err');
  setFieldMsg('username', '检查中…');
  const seq = ++nameSeq;
  nameTimer = setTimeout(async () => {
    try {
      const taken = await usernameTaken(u);
      if (seq !== nameSeq) return;
      setFieldMsg('username', taken ? '这个用户名已经有人用了，换一个吧' : '可以用', taken ? 'err' : 'ok');
    } catch {
      if (seq === nameSeq) setFieldMsg('username', '');
    }
  }, 400);
}

async function usernameTaken(u) {
  const rows = await must(sb.from('profiles').select('id').eq('username', u).limit(1));
  return rows.length > 0;
}

function checkPasswordMatch() {
  const f = $('#authForm');
  if (authMode !== 'signup' || !f.elements.password2.value) return setFieldMsg('password2', '');
  const same = f.elements.password.value === f.elements.password2.value;
  setFieldMsg('password2', same ? '两次输入一致' : '两次输入的密码不一样', same ? 'ok' : 'err');
}

async function submitAuth(e) {
  e.preventDefault();
  const f = $('#authForm');
  const username = f.elements.username.value.trim().toLowerCase();
  const password = f.elements.password.value;
  const msg = $('#authMsg');
  msg.textContent = '';
  msg.classList.add('err');
  if (!USERNAME_RE.test(username)) { msg.textContent = '用户名只能用英文字母和数字，3–20 位'; return; }
  if (password.length < 6) { msg.textContent = '密码至少 6 位'; return; }
  if (authMode === 'signup' && password !== f.elements.password2.value) { msg.textContent = '两次输入的密码不一样'; return; }
  await busy($('#authSubmit'), async () => {
    try {
      if (authMode === 'signup') {
        if (await usernameTaken(username)) { msg.textContent = '这个用户名已经有人用了，换一个吧'; return; }
        afterLogin = true;
        const data = await must(sb.auth.signUp({ email: emailOf(username), password, options: { data: { username } } }));
        if (!data.session) { afterLogin = false; msg.textContent = '注册成功，但还登不进去：请在 Supabase 里关掉 Confirm email'; return; }
        toast(`注册成功，欢迎 ${username}`);
      } else {
        afterLogin = true;
        await must(sb.auth.signInWithPassword({ email: emailOf(username), password }));
        toast(`欢迎回来，${username}`);
      }
      f.reset();
      closeSheet($('#authDialog'));
    } catch (err) {
      afterLogin = false;
      msg.textContent = errMsg(err);
    }
  });
}

/* ---------- 账户 ---------- */
function openAccount() {
  if (!state.me) return openAuth('login');
  closeAllSheets();
  renaming = false;
  renderAccount();
  openSheet($('#accountDialog'));
}

const CAMERA_ICON = '<svg viewBox="0 0 16 16"><path d="M2.5 5.5h2.2l1.1-1.7h4.4l1.1 1.7h2.2v7h-11z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><circle cx="8" cy="8.9" r="2.1" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';

// 某个人的统计：在 TA 自己那份榜单（rows）里，TA 添加了几家（分地区）、排了几家
function statsHtml(rows, p, rankedLabel) {
  const added = rows.filter((r) => r.created_by === p.id);
  const perRegion = Object.keys(REGIONS).map((k) => `<span>${REGIONS[k]}</span><b>${added.filter((r) => r.region === k).length}</b>`).join('');
  const ranked = rows.filter((r) => r.ranked_by === p.id).length;
  return `<div class="acct-stats">
      <div class="big">${added.length}</div>
      <div class="muted small">一共添加过的评价</div>
      <div class="rows">${perRegion}<span>${esc(rankedLabel)}</span><b>${ranked}</b></div>
    </div>`;
}

function renderAccount() {
  const me = state.me;
  const typed = $('#renameForm')?.elements.nick.value; // 正在改昵称时重新画，别把已经打的字弄丢
  const others = partners();
  const nameRow = renaming
    ? `<form class="rename" id="renameForm" novalidate>
        <input name="nick" maxlength="${MAX_NICK}" value="${esc(typed ?? me.nickname ?? '')}" placeholder="${esc(me.username)}"
          aria-label="昵称" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="primary small-btn" id="renameSubmit">保存</button>
        <button type="button" class="ghost small-btn" data-act="rename-cancel">取消</button>
      </form>`
    : `<div class="acct-name"><h2 id="accountName">${esc(displayName(me))}</h2>
        <button type="button" class="link small" data-act="rename">改名</button></div>`;
  $('#accountBody').innerHTML = `
    <div class="sheet-head">
      <div class="acct-head">
        <button type="button" class="avatar-btn" data-act="avatar" aria-label="换头像" title="换头像">
          ${avatarHtml(me, 'ava-lg')}<span class="avatar-cam" aria-hidden="true">${CAMERA_ICON}</span>
        </button>
        <div class="acct-names">
          ${nameRow}
          <p class="muted small">用户名 ${esc(me.username)}</p>
        </div>
      </div>
      <button type="button" class="icon-btn" data-close aria-label="关闭">×</button>
    </div>
    ${statsHtml(state.myRestaurants, me, '我排过的')}
    <div class="acct-link">
      <div class="acct-link-main">
        <p class="muted small">我的链接（到此一游Oo）：</p>
        <p class="url" id="myLink">${esc(myLink())}</p>
      </div>
      <button type="button" class="ghost small-btn" data-act="copylink">复制</button>
    </div>
    <div class="acct-actions">
      <button type="button" class="ghost" data-act="password">改密码</button>
      <button type="button" class="ghost" data-act="export">导出备份</button>
      <button type="button" data-act="logout">退出登录</button>
    </div>
    <p class="acct-foot">${others.length
      ? `<button type="button" class="link" data-act="unbind">已绑定 ${esc(others.map(displayName).join('、'))}，取消绑定</button>`
      : '没有和其他人绑定'}</p>`;
}

/* ---------- 别人的统计：点「xxx 的榜单」旁边的头像 ---------- */
function openProfile(id) {
  if (!profileOf(id)) return;
  closeAllSheets();
  profileId = id;
  renderProfile();
  openSheet($('#profileDialog'));
}

function renderProfile() {
  const p = profileOf(profileId);
  // 统计要用这个人自己那份榜单：一般就是正在看的这份
  const rows = p && p.board_id === state.boardId ? state.restaurants
    : p && state.me && p.board_id === state.me.board_id ? state.myRestaurants : null;
  if (!p || !rows) { closeSheet($('#profileDialog')); return; }
  const partnersOf = state.profiles.filter((x) => x.board_id === p.board_id && x.id !== p.id);
  $('#profileBody').innerHTML = `
    <div class="sheet-head">
      <div class="acct-head">
        ${avatarHtml(p, 'ava-lg')}
        <div class="acct-names">
          <div class="acct-name"><h2 id="profileName">${esc(displayName(p))}</h2></div>
          <p class="muted small">用户名 ${esc(p.username)}</p>
        </div>
      </div>
      <button type="button" class="icon-btn" data-close aria-label="关闭">×</button>
    </div>
    ${statsHtml(rows, p, 'TA 排过的')}
    <p class="acct-foot">${partnersOf.length ? `和 ${esc(partnersOf.map(displayName).join('、'))} 共用这份榜单` : '没有和其他人绑定'}</p>`;
}

/* ---------- 昵称 ---------- */
function startRename() {
  renaming = true;
  renderAccount();
  const input = $('#renameForm').elements.nick;
  input.focus();
  input.select();
  animateIn([$('#renameForm')], { y: 0, scale: 0.98, duration: 260 });
}

function cancelRename() {
  renaming = false;
  renderAccount();
}

async function saveNickname(e) {
  e.preventDefault();
  const nick = $('#renameForm').elements.nick.value.replace(/\s+/g, ' ').trim();
  await busy($('#renameSubmit'), async () => {
    await must(sb.from('profiles').update({ nickname: nick || null }).eq('id', state.me.id));
    renaming = false;
    toast(nick ? '昵称改好了' : '昵称清空了，会显示用户名');
    await loadAll();
  });
}

/* ---------- 头像：点账户里的头像换一张 ---------- */
// 从图片正中间裁一个正方形，缩成 size×size 的 JPG（画布不会带上原图的位置等附加信息）
async function squareJpeg(file, size, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const side = Math.min(w, h);
    const out = Math.max(1, Math.min(size, side));
    const c = document.createElement('canvas');
    c.width = out;
    c.height = out;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#363636'; // 透明的 PNG 底下垫一层灰
    ctx.fillRect(0, 0, out, out);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, out, out);
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', quality));
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function changeAvatar(file) {
  const me = state.me;
  if (!me || !file) return;
  if (!/^image\//.test(file.type || 'image/')) { toast('这不是图片', true); return; }
  const btn = $('#accountBody [data-act="avatar"]') || $('#authBtn');
  await busy(btn, async () => {
    let blob;
    try {
      blob = await squareJpeg(file, AVATAR_PX, 0.88);
    } catch {
      throw new Error('这张图片浏览器打不开（可能是 HEIC 格式），请换成 JPG 或 PNG');
    }
    const path = `${me.id}/${uid()}.jpg`;
    const bucket = sb.storage.from(AVATAR_BUCKET);
    const up = await bucket.upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false });
    if (up.error) throw (/Bucket not found/i.test(up.error.message || '') ? new Error(UPGRADE_HINT) : up.error);
    try {
      await must(sb.from('profiles').update({ avatar: path }).eq('id', me.id));
    } catch (e) {
      await bucket.remove([path]);
      throw e;
    }
    if (me.avatar) bucket.remove([me.avatar]); // 旧头像不要了
    toast('头像换好了');
    await loadAll();
  });
}

// 复制「我的链接」。有些 App 里的浏览器不让网页直接复制，那就把链接选中，让人自己长按复制
async function copyLink() {
  if (!state.me) return;
  try {
    await navigator.clipboard.writeText(myLink());
    return toast('链接复制好了，发给朋友吧');
  } catch { /* 换个办法 */ }
  const range = document.createRange();
  range.selectNodeContents($('#myLink'));
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* 不支持 */ }
  toast(copied ? '链接复制好了，发给朋友吧' : '没能自动复制，链接已经选中，长按复制一下', !copied);
}

/* ---------- 改密码 ---------- */
function openPassword() {
  if (!state.me) return openAuth('login');
  closeAllSheets();
  const f = $('#passwordForm');
  f.reset();
  f.elements.username.value = state.me.username; // 让浏览器记住的密码跟着更新
  $('#pwMsg').textContent = '';
  checkNewPassword();
  openSheet($('#passwordDialog'));
}

function checkNewPassword() {
  const f = $('#passwordForm');
  const el = $('#passwordForm .field-msg[data-for="next2"]');
  const typed = !!f.elements.next2.value;
  const same = f.elements.next.value === f.elements.next2.value;
  el.textContent = typed ? (same ? '两次输入一致' : '两次输入的新密码不一样') : '';
  el.classList.toggle('ok', typed && same);
  el.classList.toggle('err', typed && !same);
}

async function submitPassword(e) {
  e.preventDefault();
  const f = $('#passwordForm');
  const current = f.elements.current.value;
  const next = f.elements.next.value;
  const msg = $('#pwMsg');
  msg.textContent = '';
  if (!current) { msg.textContent = '先输入现在的密码'; return; }
  if (next.length < 6) { msg.textContent = '新密码至少 6 位'; return; }
  if (next !== f.elements.next2.value) { msg.textContent = '两次输入的新密码不一样'; return; }
  if (next === current) { msg.textContent = '新密码和现在的一样'; return; }
  await busy($('#pwSubmit'), async () => {
    try {
      if (!state.user) { closeSheet($('#passwordDialog')); return openAuth('login'); }
      // 先用现在的密码登录一次：确认是本人，也满足 Supabase「刚登录过才能改密码」的设置
      const { error } = await sb.auth.signInWithPassword({ email: state.user.email, password: current });
      if (error) { msg.textContent = /Invalid login credentials/i.test(error.message) ? '现在的密码不对' : errMsg(error); return; }
      await must(sb.auth.updateUser({ password: next }));
      f.reset();
      closeSheet($('#passwordDialog'));
      toast('密码改好了，下次用新密码登录');
    } catch (err) {
      msg.textContent = errMsg(err);
    }
  });
}

async function unbind(btn) {
  const names = partners().map(displayName).join('、');
  if (!confirm(`取消和 ${names} 的绑定？\n\n解绑后你们各自保留一份现在的排行，之后各记各的，互相看不到对方新加的餐厅。`)) return;
  await busy(btn, async () => {
    await must(sb.rpc('unbind'));
    toast('已取消绑定');
    await loadAll();
  });
}

// 导出自己那份榜单（就算现在正在看别人的）
function exportBackup() {
  const me = state.me;
  if (!me) return;
  const data = {
    app: 'ruiping',
    version: 4,
    exported_at: new Date().toISOString(),
    board_id: me.board_id,
    members: state.profiles.filter((p) => p.board_id === me.board_id).sort(byCreated).map((p) => p.username),
    restaurants: state.myRestaurants.map((r) => ({
      ...r,
      created_by: usernameOf(r.created_by),
      ranked_by: r.ranked_by ? usernameOf(r.ranked_by) : null,
      photo_urls: (r.photos || []).map((p) => photoUrl(p.src)),
    })),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ruiping-backup-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- 留言（锐评锐评）：在页面最下面 ----------
   去别人的榜单可以留一条（最多 120 字的纯文字），自己写的能改、能删；
   自己的榜单不能评自己，别人留在你榜单上的你也删不了。点头像或名字去看留言的人的榜单。 */
function renderComments() {
  const box = $('#comments');
  if (!state.loaded || !state.boardId) { box.hidden = true; return; }
  box.hidden = false;
  const own = isMember();
  const list = [...state.comments].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const mine = state.me ? list.find((c) => c.author_id === state.me.id) : null;
  const canWrite = !own && !mine; // 访客也显示按钮，点了先登录
  let html = `<div class="c-head"><h3>留言</h3>${list.length ? `<span class="muted small">${list.length} 条</span>` : ''}</div>`;
  if (state.commentsError) {
    box.innerHTML = `${html}<p class="empty-note">${esc(state.commentsError)}</p>`;
    return;
  }
  if (canWrite) {
    html += commentDraft && !commentDraft.id
      ? commentFormHtml()
      : '<button type="button" class="ghost block c-write" data-act="comment">锐评锐评</button>';
  }
  html += list.map((c) => (commentDraft?.id === c.id ? commentFormHtml() : commentHtml(c))).join('');
  if (!list.length) html += `<p class="empty-note">${own ? '还没有人来锐评你的榜单' : '还没有人锐评，来做第一个'}</p>`;
  box.innerHTML = html;
}

function commentHtml(c) {
  const a = profileOf(c.author_id);
  const name = esc(displayName(a));
  const go = a ? ` data-go-user="${esc(a.username)}"` : ' disabled';
  const actions = state.me && c.author_id === state.me.id
    ? `<div class="c-actions">
        <button type="button" class="link" data-act="comment-edit" data-id="${esc(c.id)}">编辑</button>
        <button type="button" class="link" data-act="comment-delete" data-id="${esc(c.id)}">删除</button>
      </div>`
    : '';
  return `<article class="c-item" data-id="${esc(c.id)}">
    <button type="button" class="c-ava"${go} aria-label="去看 ${name} 的榜单">${avatarHtml(a)}</button>
    <div class="c-main">
      <div class="c-meta"><button type="button" class="c-name"${go}>${name}</button><span class="c-time">${esc(shortDate(c.created_at))}</span></div>
      <p class="c-body">${esc(c.body)}</p>
      ${actions}
    </div>
  </article>`;
}

function commentFormHtml() {
  const d = commentDraft;
  return `<form class="c-form" id="commentForm" novalidate>
    <textarea name="body" rows="3" maxlength="${MAX_COMMENT}" placeholder="${esc(d.hint)}" aria-label="留言">${esc(d.text)}</textarea>
    <div class="c-form-foot">
      <span class="count">${d.text.length}/${MAX_COMMENT}</span>
      <button type="button" class="ghost small-btn" data-act="comment-cancel">取消</button>
      <button type="submit" class="primary small-btn" id="commentSubmit">${d.id ? '保存' : '发布'}</button>
    </div>
  </form>`;
}

function openCommentBox(id = null, text = '') {
  commentDraft = { id, text, hint: pick(COMMENT_HINTS) };
  renderComments();
  const ta = $('#commentForm textarea');
  if (!ta) return;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  $('#commentForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  animateIn([$('#commentForm')], { y: 6, duration: 320 });
}

function startComment() {
  if (!state.me) return openAuth('login', '登录后才能锐评');
  if (isMember()) return; // 不能评自己
  openCommentBox();
}

function editComment(id) {
  const c = state.comments.find((x) => x.id === id);
  if (c) openCommentBox(id, c.body);
}

function cancelComment() {
  commentDraft = null;
  renderComments();
}

async function submitComment(e) {
  e.preventDefault();
  const d = commentDraft;
  if (!d) return;
  const body = $('#commentForm').elements.body.value.trim();
  if (!body) { toast('先写点什么', true); return; }
  await busy($('#commentSubmit'), async () => {
    try {
      if (d.id) await must(sb.from('comments').update({ body }).eq('id', d.id));
      else await must(sb.from('comments').insert({ board_id: state.boardId, body }));
    } catch (err) {
      // 在别的设备上已经留过了：收起来，拿最新的
      if (/comments_board_id_author_id_key/i.test(err?.message || '')) { commentDraft = null; await loadAll(); }
      throw err;
    }
    commentDraft = null;
    toast(d.id ? '改好了' : '锐评成功');
    await loadAll();
    // 刚写好 / 改好的那条浮上来
    const mine = state.comments.find((c) => c.author_id === state.me?.id);
    if (mine) animateIn([$(`#comments .c-item[data-id="${CSS.escape(mine.id)}"]`)], { y: 8 });
  });
}

async function deleteComment(btn) {
  if (!confirm('删除你的这条锐评？')) return;
  await busy(btn, async () => {
    await must(sb.from('comments').delete().eq('id', btn.dataset.id));
    commentDraft = null;
    toast('已删除');
    await loadAll();
  });
}

/* ---------- 删除 / 放回待评 ---------- */
async function deleteRestaurant(btn) {
  const r = byId(detailId);
  if (!r || !confirm(`删除「${r.name}」？图片也会一起删掉，不能恢复。`)) return;
  await busy(btn, async () => {
    await must(sb.from('restaurants').delete().eq('id', r.id));
    closeSheet($('#detailDialog'));
    toast('已删除');
    await loadAll();
    removePhotoFiles(r.photos || []);
  });
}

async function unrank(btn) {
  const r = byId(detailId);
  if (!r) return;
  await busy(btn, async () => {
    await must(sb.rpc('save_ranking', { items: [{ id: r.id, level: null }] }));
    closeSheet($('#detailDialog'));
    toast(`「${r.name}」放回待评区了`);
    await loadAll();
  });
}

/* ---------- 事件 ---------- */
function bindEvents() {
  // 地区下拉
  $('#regionBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('#regionMenu');
    menu.hidden = !menu.hidden;
    $('#regionBtn').setAttribute('aria-expanded', String(!menu.hidden));
    closeFriendsMenu();
  });
  $('#regionMenu').addEventListener('click', (e) => {
    const b = e.target.closest('[data-region]');
    if (!b) return;
    region = b.dataset.region;
    lsSet(REGION_KEY, region);
    $('#regionMenu').hidden = true;
    $('#regionBtn').setAttribute('aria-expanded', 'false');
    renderChrome();
    renderBoard();
    window.scrollTo({ top: 0 });
    animateBoard();
  });
  document.addEventListener('click', (e) => {
    if (!$('#regionMenu').hidden && !e.target.closest('.brand')) {
      $('#regionMenu').hidden = true;
      $('#regionBtn').setAttribute('aria-expanded', 'false');
    }
    if (!$('#friendsMenu').hidden && !e.target.closest('.friends')) closeFriendsMenu();
  });

  // 好友下拉框；点好友下拉框里的人、留言的头像或名字：去看这个人的榜单
  $('#friendsBtn').addEventListener('click', toggleFriendsMenu);
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-go-user]');
    if (b && !b.disabled) goBoard(b.dataset.goUser);
    const s = e.target.closest('[data-profile]'); // 榜单标题旁边的头像：看这个人的统计
    if (s) openProfile(s.dataset.profile);
  });
  $('#profileDialog').addEventListener('close', () => { profileId = null; });
  // 浏览器的「返回 / 前进」：网址里的 ?u= 变了，换成对应的榜单
  window.addEventListener('popstate', () => switchBoard());

  $('#authBtn').addEventListener('click', () => (state.me ? openAccount() : openAuth('login')));
  $('#search').addEventListener('input', onSearchInput);
  $('#searchClear').addEventListener('click', (e) => {
    e.preventDefault();
    $('#search').value = '';
    onSearchInput();
  });
  $('#search').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

  $('#styleSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-style]');
    if (!b) return;
    ratingStyle = b.dataset.style;
    lsSet(STYLE_KEY, ratingStyle);
    renderChrome();
    renderBoard();
    // 换样式：左边的等级名字淡入（夯拉 / A–F / 1–10）
    animateIn($$('#board .tier-label, #board .tier-name'), { y: 0, duration: 300, stagger: 14 });
  });

  $('#editBtn').addEventListener('click', enterEdit);
  $('#doneBtn').addEventListener('click', finishEdit);
  $('#cancelEditBtn').addEventListener('click', cancelEdit);

  // 标签：阅览模式点开细节；编辑模式按住拖动
  const main = $('main');
  main.addEventListener('click', (e) => {
    const el = e.target.closest('.chip[data-id]');
    if (el && !editing) openDetail(el.dataset.id);
  });
  main.addEventListener('pointerdown', onDragDown);
  main.addEventListener('contextmenu', (e) => { if (editing && e.target.closest('.chip')) e.preventDefault(); });
  document.addEventListener('touchmove', (e) => { if (drag?.active) e.preventDefault(); }, { passive: false });

  // 各种按钮（data-act）
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'home') {
      // 在看别人的榜单时，「主页」就是回到自己的；访客回到网站默认的那份
      if (viewingOther() || (!state.me && linkUser())) goMine();
      else { closeAllSheets(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    }
    else if (act === 'mine') goMine();
    else if (act === 'add') openEditor();
    else if (act === 'account') openAccount();
    else if (act === 'edit') { const r = byId(detailId); closeSheet($('#detailDialog')); openEditor(r); }
    else if (act === 'unrank') unrank(b);
    else if (act === 'delete') deleteRestaurant(b);
    else if (act === 'logout') { closeAllSheets(); sb.auth.signOut().then(() => toast('已退出')); }
    else if (act === 'unbind') unbind(b);
    else if (act === 'export') exportBackup();
    else if (act === 'copylink') copyLink();
    else if (act === 'password') openPassword();
    else if (act === 'avatar') $('#avatarInput').click();
    else if (act === 'rename') startRename();
    else if (act === 'rename-cancel') cancelRename();
    else if (act === 'comment') startComment();
    else if (act === 'comment-cancel') cancelComment();
    else if (act === 'comment-edit') editComment(b.dataset.id);
    else if (act === 'comment-delete') deleteComment(b);
  });

  // 弹窗：× 关闭、点背景关闭；按 Esc 或手机的「返回」也带动画关
  $$('dialog').forEach((dlg) => {
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(dlg); });
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) return closeSheet(dlg);
      if (e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) closeSheet(dlg);
    });
  });
  $('#detailDialog').addEventListener('click', (e) => {
    if (e.target.closest('#nameToggle')) {
      const box = $('#dName');
      box.classList.toggle('open');
      $('#nameToggle').setAttribute('aria-expanded', String(box.classList.contains('open')));
    }
  });
  $('#detailDialog').addEventListener('close', () => { detailId = null; });
  // 看完大图回到细节弹窗：停在刚才看的那一张
  $('#photoViewer').addEventListener('close', () => {
    if (viewerCarousel && detailCarousel) detailCarousel.show(viewerCarousel.index());
    viewerCarousel = null;
    $('#viewerBody').innerHTML = '';
  });

  // 添加 / 编辑
  $('#editForm').addEventListener('submit', submitEditor);
  $('#photoSlots').addEventListener('click', (e) => {
    if (e.target.closest('#photoAddBtn')) return $('#photoInput').click();
    const rm = e.target.closest('[data-rm-photo]');
    if (rm) {
      const [p] = form.photos.splice(Number(rm.dataset.rmPhoto), 1);
      if (p.kind === 'old') form.removed.push({ src: p.src, thumb: p.thumb });
      else URL.revokeObjectURL(p.preview);
      renderPhotoSlots();
    }
  });
  $('#photoInput').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    await addPhotos(files);
  });
  $('#addDetailBtn').addEventListener('click', () => addDetailField());
  $('#detailFields').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm-detail]');
    if (rm) { rm.closest('.detail-field').remove(); updateDetailEmpty(); }
  });
  $('#detailFields').addEventListener('input', (e) => {
    if (e.target.tagName !== 'TEXTAREA') return;
    $('.count', e.target.parentElement).textContent = `${e.target.value.length}/${MAX_DETAIL}`;
  });

  // 登录 / 注册（不开放注册时，「登录 | 注册」切换整个藏起来）
  $('#authDialog .tabs').hidden = !ALLOW_SIGNUP;
  $$('#authDialog .tabs button').forEach((b) => b.addEventListener('click', () => setAuthMode(b.dataset.mode)));
  $('#authForm').elements.username.addEventListener('input', checkUsername);
  $('#authForm').elements.password.addEventListener('input', checkPasswordMatch);
  $('#authForm').elements.password2.addEventListener('input', checkPasswordMatch);
  $('#authForm').addEventListener('submit', submitAuth);

  // 改密码
  $('#passwordForm').addEventListener('submit', submitPassword);
  $('#passwordForm').elements.next.addEventListener('input', checkNewPassword);
  $('#passwordForm').elements.next2.addEventListener('input', checkNewPassword);

  // 账户：换头像、改昵称
  $('#avatarInput').addEventListener('change', (e) => {
    const [file] = e.target.files;
    e.target.value = '';
    changeAvatar(file);
  });
  $('#accountDialog').addEventListener('submit', (e) => { if (e.target.id === 'renameForm') saveNickname(e); });
  $('#accountDialog').addEventListener('close', () => { renaming = false; });

  // 留言框：发布 / 保存，打字时更新字数（重新画的时候字也不会丢）
  $('#comments').addEventListener('submit', (e) => { if (e.target.id === 'commentForm') submitComment(e); });
  $('#comments').addEventListener('input', (e) => {
    if (!commentDraft || e.target.name !== 'body') return;
    commentDraft.text = e.target.value;
    $('#commentForm .count').textContent = `${e.target.value.length}/${MAX_COMMENT}`;
  });

  // 回到页面时，如果超过 30 秒没刷新，就拿一次最新数据（另一个人可能刚改过）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !sb || editing || drag) return;
    if ($$('dialog[open]').length) return;
    if (Date.now() - state.loadedAt > 30000) loadAll();
  });
}

init();
