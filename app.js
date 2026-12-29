'use strict';

/* =====================================================================
   锐评 · 前端逻辑
   数据在 Supabase：
     profiles（用户）/ friendships（好友）/ friend_requests（还没答应的好友申请）/ friend_remarks（自己给好友写的备注）
     boards（组，1–7 个人）/ board_members（组里的人）/ group_invites（还没答应的进组邀请）
     lists（组里的一份份榜单：Ottawa、Toronto、奶茶……）
     restaurants（标签，属于某个组的某份榜单）/ votes（投票）/ comments（留言和回复）
     图片在 Storage 的 photos 桶里（组 id/随机名.jpg，外加一张 .thumb.jpg 缩略图）
   登录以后能看到：自己在的组，和有好友在里面的开放组。没登录的人什么都看不到（数据库里也是这样限制的）。
   每个标签只有一个等级（1–10，null = 待评），网页上可以切换「夯拉 / 字母 / 数字」三种显示样式。
   ===================================================================== */

const cfg = window.FOODRANK_CONFIG || {};
// 现在是哪一版：就是 index.html 里 app.js?v= 后面的那个。换了版本，每个人都会收到一条「已更新到 …」
const APP_VERSION = (new URL(document.currentScript?.src || location.href).searchParams.get('v') || '').replace(/^(?=\d)/, 'v');

/* ---------- 语言：中文 / English ----------
   界面上的文字都写成 T`中文`。中文版原样显示；英文版到 lang-en.js 里按这句中文找翻译，
   找不到就还是显示中文（控制台里会提醒）。句子里的 ${变量} 在词典里依次写成 {0}、{1}……
   大家自己写的东西（标签、细节、留言、榜单的名字）不翻译。
   第一次打开时让用户自己选（askLang），这台设备会记住，以后在「设置」里换。
   链接带 ?lang=en（或 zh）：还没选过的人直接用这种语言，不再问；选过的人还是用自己选的 */
const LANG_KEY = 'ruiping.lang';
const CHOSEN_LANG = (() => { // 'zh' / 'en'；null = 还没选过
  const url = new URL(location.href);
  const asked = url.searchParams.get('lang');
  if (asked != null) {
    url.searchParams.delete('lang');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }
  const lang = [lsGet(LANG_KEY), asked].find((x) => x === 'zh' || x === 'en') || null;
  if (lang) lsSet(LANG_KEY, lang);
  return lang;
})();
const LANG = CHOSEN_LANG || 'zh';
const EN = LANG === 'en' ? window.FOODRANK_EN || {} : null;
function T(strings, ...values) {
  const key = strings.reduce((s, part, k) => `${s}{${k - 1}}${part}`);
  const en = EN?.[key];
  if (typeof en === 'function') return en(...values); // 单数、复数不一样的句子写成函数
  if (EN && en == null) console.warn('还没有英文翻译：', key);
  return (en ?? key).replace(/\{(\d+)\}/g, (_m, k) => values[k]);
}
// 换语言：记住，然后重新打开页面。网址也带上 ?lang=，这样记不住的时候（比如无痕模式）也能换
function setLang(lang) {
  if (lang === LANG) return;
  if ((commentDraft?.text.trim() || feedbackDraft.trim() || report.text.trim()) && !confirm(T`正在写的留言或者反馈还没发，换语言会丢掉。继续吗？`)) return;
  const busy = shrinkJob?.phase === 'run' || ['run', 'zip'].includes(backupJob?.phase);
  if (busy && !confirm(T`正在压缩图片或者打包备份，换语言会停下。继续吗？`)) return;
  lsSet(LANG_KEY, lang);
  const url = new URL(location.href);
  url.searchParams.set('lang', lang);
  location.replace(url);
}
// 第一次打开：先选语言。两种语言都写上，所以不用翻译；点背景、按 Esc 都关不掉，要选一个
// （安卓的「返回」可能关得掉：这次先用中文，没记住，下次打开再问）
function askLang() {
  const dlg = document.createElement('dialog');
  dlg.id = 'langDialog';
  dlg.className = 'sheet';
  dlg.setAttribute('aria-labelledby', 'langTitle');
  dlg.innerHTML = `<div>
      <h2 id="langTitle" tabindex="-1" autofocus>选择语言 <span lang="en">Choose your language</span></h2>
      <button type="button" class="ghost block" data-lang="zh">中文</button>
      <button type="button" class="ghost block" data-lang="en" lang="en">English</button>
      <p class="set-note">以后可以在「设置」里换<br><span lang="en">You can change this later in Settings</span></p>
    </div>`;
  dlg.addEventListener('cancel', (e) => e.preventDefault());
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.preventDefault(); }); // Chrome 有时不发 cancel 就直接关
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => {
    const lang = e.target.closest('[data-lang]')?.dataset.lang;
    if (!lang) return;
    if (lang !== LANG) return setLang(lang);
    lsSet(LANG_KEY, lang); // 页面本来就是中文，不用重新打开
    closeSheet(dlg);
  });
  document.body.append(dlg);
  openSheet(dlg);
}
// index.html 里写死的文字：打开英文版时换一遍
function translatePage() {
  if (!EN) return;
  const HAN = /[\u4e00-\u9fff]/;
  const tr = (text) => { const s = text.trim(); return text.replace(s, () => T([s])); };
  document.documentElement.lang = 'en';
  document.title = tr(document.title);
  const appName = $('meta[name="apple-mobile-web-app-title"]');
  appName.content = tr(appName.content);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (HAN.test(n.nodeValue) && n.parentElement.tagName !== 'SCRIPT') n.nodeValue = tr(n.nodeValue);
  }
  ['placeholder', 'aria-label', 'title'].forEach((a) => $$(`body [${a}]`).forEach((el) => {
    if (HAN.test(el.getAttribute(a))) el.setAttribute(a, tr(el.getAttribute(a)));
  }));
}

/* ---------- 评级：10 个等级，三种样式 ---------- */
// 字母样式：下标 = 等级（10 最好，1 最差）
const LETTERS = [null, 'F', 'E', 'D-', 'D', 'C-', 'C', 'B-', 'B', 'A-', 'A'];
// 夯拉样式（照甲方的草图）：左边 6 个名字，右边还是 10 行。
// 10、8、6、4、2、1 这 6 行正对着一个名字；9、7、5、3 这 4 行夹在上下两个名字中间，
// 左边的分界线正好从这一行的正中间穿过（比如 9 就是「夯和顶级之间」）
const TIERS = [
  { name: T`夯`, level: 10 },
  { name: T`顶级`, level: 8 },
  { name: T`人上人`, level: 6 },
  { name: 'NPC', level: 4 },
  { name: T`拉`, level: 2 },
  { name: T`拉完了`, level: 1 },
];
const TIER_AT = Object.fromEntries(TIERS.map((t) => [t.level, t.name]));
// 夯拉样式下某个等级的叫法：正对名字的就是这个名字，夹在中间的叫「夯和顶级之间」（英文名两边留空格）
const tierName = (level) => TIER_AT[level]
  || T`${TIER_AT[level + 1]}和${TIER_AT[level - 1]}之间`.replace(/([a-z]+)/gi, ' $1 ').replace(/\s+/g, ' ').trim();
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

const STYLE_KEY = 'ruiping.ratingStyle';
const LIST_KEY = 'ruiping.lists'; // 每个组上次看的是哪份榜单：{ 组 id: 榜单 id }
const OLD_REGION_KEY = 'ruiping.region'; // 旧版存的地区（ottawa / toronto）：第一次打开新版时选同名的那份

const USERNAME_RE = /^[a-z0-9]{3,20}$/;
// Supabase 登录必须用邮箱，所以把「用户名」转成一个内部邮箱（不会真的发邮件）
const EMAIL_DOMAIN = cfg.accountEmailDomain || 'fromhang2la.app';
// 网页上显不显示「注册」：默认不显示（config.js 里 allowSignup: true 才显示）。
// 真正拦住别人注册的是 Supabase 后台的开关，这里只是把入口藏起来
const ALLOW_SIGNUP = cfg.allowSignup === true;
const BUCKET = 'photos';
const MAX_PHOTOS = 7; // 数据库里也限制了最多 7 张（schema.sql 的 restaurants_photos_check）
const MAX_DETAIL = 120;
const MAX_FILE_MB = 20; // 选的原图最大多少；缩小以后才上传
const MAX_UPLOAD_MB = 8; // 真正传上去的最大多少（数据库里也限制了）
// 图片：长边超过 2048 像素的缩到 2048（手机、电脑上看都够清楚），存成 JPG，一张几百 KB：传得快，看大图也顺。
// 本来就不大的 JPG / PNG（长边不超过 2048、不超过 1.5 MB）不重新压缩，只抹掉里面的位置信息
const PHOTO_PX = 2048;
const PHOTO_QUALITY = 0.85;
const KEEP_BYTES = 1.5 * 1024 * 1024;
const GIF_BYTES = 8 * 1024 * 1024; // 不超过 8 MB 的动图原样上传（还会动）；更大的只留第一帧
const THUMB_PX = 360;
const UPLOADS_AT_ONCE = 2; // 同时传几张
const AVATAR_BUCKET = 'avatars';
const AVATAR_PX = 640; // 头像裁成 640×640 的 JPG：点开看大图也清楚，文件 100 KB 左右
const MAX_NICK = 20;
const MAX_LIST = 20;
const MAX_GROUPS = 3; // 最多当几个组的组长、一个组最多几个人（数据库里也限制了）
const MAX_MEMBERS = 7;
const SEARCH_FRIENDS = 8; // 好友超过这么多个，邀请的时候才显示搜索框
const MAX_COMMENT = 120;
const UPGRADE_HINT = T`数据库还没升级：请先在 Supabase 运行 supabase/upgrade-messages.sql`;
// 添加时「名称」框里的灰色提示字，每次随机一句
const NAME_HINTS = [T`到此一游`, T`好吃么`, T`今天吃什么了`, T`饿！！！！`, T`饭！！！！`, T`请不要往排行榜里投毒`,
  T`我靠好饿`, T`你们今天想恶评点什么？`, T`好言难劝饿死鬼`, ':P', T`吃饱了？`];
// 「锐评锐评」留言框里的灰色提示字，每次随机一句
const COMMENT_HINTS = [T`野榜`, T`锐评你的锐评`, T`到此一游`, T`吃这么多？`];

/* ---------- 状态 ---------- */
let sb = null;
const state = {
  user: null, me: null,
  profiles: [], boards: [], members: [], lists: [], // 看得到的所有用户、组、组员、榜单
  remarks: new Map(), // 自己给好友写的备注（好友 id → 备注）
  friendships: [], requests: [], invites: [], // 好友；还没答应的好友申请、进组邀请（自己发的和收到的）
  boardId: null, restaurants: [], // 正在看的组和它里面的标签
  visit: null, // 正在看谁的主页（自己的或者好友的）：这个人的 id（这时 boardId 是空的）
  myRestaurants: [], // 自己所有组里的标签（账户里的统计、设置、导出备份用这个）
  myVotes: new Map(), // 自己投过的票：标签 id → 1 / -1
  comments: [], commentsError: null, // 当前这份榜单下面的留言（包括回复）
  newSince: new Map(), // 正在看的组里，每份榜单从什么时候开始算「NEW」：榜单 id → 毫秒（上次看的时间，见 open_list）
  messages: null, // 消息：{ now, versions, comments, updates, invites, requests, feedback } 或者 { error }（见 my_messages）
  msgSeen: new Set(), // 这次打开网页以后点开过的消息
  limited: {}, // 看得到的人（包括自己）里面，哪些被处罚了：用户 id → ['limit', 'ban']（受限、封禁），见 limited_users
  loaded: false, loadedAt: 0, loadError: null,
};
let ratingStyle = STYLES.includes(lsGet(STYLE_KEY)) ? lsGet(STYLE_KEY) : 'tier';
let listId = null; // 正在看的榜单
let wantListName = null; // 自己选的那份榜单的名字：换到别的组时先找同名的（从我的 Toronto 去看朋友的 Toronto）
let editing = null; // 编辑模式：{ ids: [...], pending: Map(id → 等级或 null) }
let detailId = null;
let authMode = 'login';
let form = null; // 添加 / 编辑弹窗：{ id, boardId, listId, photos: [...], removed: [...], saved }
let drag = null; // 编辑模式里拖标签
let photoDrag = null; // 添加页里长按拖图片排序
let detailCarousel = null; // 细节弹窗里的图片轮播（看完大图回来，停在同一张）
let viewerCarousel = null; // 全屏看大图的轮播
let renaming = false; // 账户里正在改昵称
let profileId = null; // 正在看谁的统计（点榜单标题旁边的头像）
let commentDraft = null; // 正在写的留言：{ mode: 'new' 留言 | 'reply' 回复 | 'edit' 改, id, parentId, text, hint }
let commentFocus = null; // 换到另一份榜单以后，要滚到哪条留言（设置 → 管理评论 → 去看看）
let settingsView = 'main'; // 设置里在看哪一页：main / friends / groups / group（一个组）/ invite（邀请好友进这个组）/ comments / photos / backup / feedback
let settingsData = null; // 管理评论：{ loading, error, mine: [...], all: [...], selected: Set, editingId, editText }
let feedbackDraft = ''; // 正在写的反馈（关了设置再打开还在）
const noReport = () => ({ id: null, comment: null, item: null, text: '' });
let report = noReport(); // 正在写的举报：举报谁、哪条留言或者哪个标签（都没有就是举报这个人）、写了什么（关了再点同一个还在）
let listEditing = null; // 编辑榜单里正在改名的那份：{ id, text }

/* ---------- 工具 ---------- */
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cssUrl = (u) => `url("${String(u).replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`;
const today = () => new Date().toLocaleDateString('en-CA');
const emailOf = (username) => `${username}@${EMAIL_DOMAIN}`;
const byCreated = (a, b) => (a.created_at || '').localeCompare(b.created_at || '');
const newestFirst = (a, b) => (b.created_at || '').localeCompare(a.created_at || '');
const byListOrder = (a, b) => byCreated(a, b) || a.name.localeCompare(b.name);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 换掉一块的 HTML；和上次画的一模一样就不动它（图片不会闪，横着滑到哪儿也还在哪儿）。
// 用它画的那几块都只能用它画；在外面直接动过里面的元素（比如拖标签），就传 force 重新画一遍
const drawn = new WeakMap();
function setHtml(el, html, force = false) {
  if (!force && drawn.get(el) === html) return;
  el.innerHTML = html;
  drawn.set(el, html);
}
// 等浏览器把刚改的画出来再接着干活（页面藏在后台时 requestAnimationFrame 不跑，所以也设一个时间）
const nextFrame = () => new Promise((resolve) => {
  let done = false;
  const go = () => { if (!done) { done = true; resolve(); } };
  requestAnimationFrame(() => setTimeout(go, 0));
  setTimeout(go, 60);
});
// 把同一帧里的多次刷新合成一次（上传进度一秒能来几十次）。按函数本身去重：要传同一个函数，别每次新写一个箭头函数
const soonFns = new Set();
let soonQueued = false;
function soon(fn) {
  soonFns.add(fn);
  if (soonQueued) return;
  soonQueued = true;
  const run = () => {
    if (!soonQueued) return;
    soonQueued = false;
    const fns = [...soonFns];
    soonFns.clear();
    fns.forEach((f) => f());
  };
  requestAnimationFrame(run);
  setTimeout(run, 120);
}
// 「11月29日」（英文版「Nov 29」）；不是今年的加上年份
function shortDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const thisYear = d.getFullYear() === new Date().getFullYear();
  if (LANG === 'en') return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }) });
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return thisYear ? md : `${d.getFullYear()}年${md}`;
}
// 「15:20」（英文版「3:20 PM」）
const clock = (d) => (LANG === 'en' ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
// 日期加时间：「11月29日 15:20」；near = 今天、昨天的不写日期，写「今天 15:20」
function dateTime(iso, near = false) {
  const d = new Date(iso || NaN);
  if (Number.isNaN(d.getTime())) return '';
  const day = (back) => { const x = new Date(); x.setDate(x.getDate() - back); return x.toDateString() === d.toDateString(); };
  const date = near && day(0) ? T`今天` : near && day(1) ? T`昨天` : shortDate(iso);
  return `${date} ${clock(d)}`;
}
// 留言改过内容（数据库只在内容变了的时候更新 updated_at）
const isEdited = (c) => Date.parse(c.updated_at) - Date.parse(c.created_at) > 1000;

/* ---------- 动画 ----------
   统一用「起步快、收尾慢慢停下」的曲线，看起来比匀速的自然；手机设置里打开了「减少动态效果」的就不放 */
const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';
const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// 让一组元素轻轻浮上来：从旁边一点点、透明，到原位。stagger = 一个接一个的间隔（总共最多 maxDelay 毫秒）
function animateIn(els, { x = 0, y = 8, scale = 1, duration = 380, stagger = 0, maxDelay = 260 } = {}) {
  if (reduceMotion() || !Element.prototype.animate) return;
  const list = [...els].filter(Boolean);
  const step = list.length > 1 ? Math.min(stagger, maxDelay / (list.length - 1)) : 0;
  list.forEach((el, i) => el.animate(
    [{ opacity: 0, transform: `translate(${x}px, ${y}px) scale(${scale})` }, { opacity: 1, transform: 'none' }],
    { duration, delay: i * step, easing: EASE_OUT, fill: 'backwards' },
  ));
}

// 换榜单 / 进出编辑 / 第一次打开：标签一个接一个冒出来，下面几块跟着浮上来
function animateBoard() {
  animateIn([$('#ownerBar'), $('#listHead')].filter((el) => !el.hidden), { y: 6, duration: 320 });
  animateIn($$('#board .chip, #pool .chip, #board .home-card'), { y: 6, scale: 0.92, duration: 420, stagger: 18 });
  animateIn([$('#pool'), $('#stats'), $('#comments')].filter((el) => !el.hidden), { y: 10, stagger: 50 });
}

// 数字变了：轻轻弹一下
function bump(el) {
  if (!el || reduceMotion() || !el.animate) return;
  el.animate([{ transform: 'scale(1.35)' }, { transform: 'scale(.92)' }, { transform: 'none' }], { duration: 360, easing: EASE_OUT });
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
  if (/does not exist|schema cache/i.test(m)) return UPGRADE_HINT; // 网页是新的、数据库还没跑最新的 upgrade-*.sql
  if (/boards_leader_name_key/i.test(m)) return T`你已经有一个叫这个名字的组了`;
  if (/boards_name_check/i.test(m)) return T`组的名字最多 ${MAX_LIST} 个字，也不能是空白`;
  if (/comments_parent_fk/i.test(m)) return T`评论已消失`;
  if (/comments_body_check/i.test(m)) return T`留言最多 ${MAX_COMMENT} 个字，也不能是空白`;
  if (/lists_board_name_key/i.test(m)) return T`已经有一份叫这个名字的榜单了`;
  if (/lists_name_check/i.test(m)) return T`榜单的名字最多 ${MAX_LIST} 个字，也不能是空白`;
  if (/restaurants_list_fk/i.test(m)) return T`这份榜单刚被删掉了，刷新一下再试`;
  if (/profiles_nickname_check/i.test(m)) return T`昵称最多 ${MAX_NICK} 个字，也不能是空白`;
  if (/restaurants_photos_size_check/i.test(m)) return T`图片信息太长了，存不下`;
  if (/Invalid login credentials/i.test(m)) return T`用户名或密码不对`;
  if (/user.*banned/i.test(m)) return T`这个账号由于违反规则已被封禁`;
  if (/already registered|already exists|profiles_username_key|Database error saving new user/i.test(m)) return T`这个用户名已经被注册了，换一个吧`;
  if (/Email not confirmed/i.test(m)) return T`这个网站还开着「邮箱确认」，请在 Supabase 里关掉 Confirm email`;
  if (/email.*invalid|invalid.*email/i.test(m)) return T`注册失败：Supabase 不接受内部邮箱格式，请看 README 的「常见问题」`;
  if (/Password should be at least/i.test(m)) return T`密码至少 6 位`;
  if (/different from the old password/i.test(m)) return T`新密码和现在的一样`;
  if (/easy to guess|Password should contain|weak password/i.test(m)) return T`这个密码太简单了，换一个复杂点的`;
  if (/reauthentication/i.test(m)) return T`为了安全，请先退出再重新登录，然后再改密码`;
  if (/Signups not allowed|signup.*disabled/i.test(m)) return T`现在不开放注册`;
  if (/rate limit/i.test(m)) return T`操作太频繁了，请过一会儿再试`;
  if (/exceeded the maximum allowed size|Payload too large/i.test(m)) return T`图片太大了，每张最多 ${MAX_UPLOAD_MB} MB`;
  if (/mime type/i.test(m)) return T`这种图片格式不支持，请换成 JPG 或 PNG`;
  if (/restaurants_photos_check/i.test(m)) return T`图片数量超过了数据库的上限（是不是还没在 Supabase 运行 supabase/upgrade-photos-7.sql？）`;
  if (/Bucket not found/i.test(m)) return T`还没有建图片存储，请按 README 运行 schema.sql`;
  if (/violates foreign key constraint/i.test(m)) return T`这里刚被删掉了，刷新一下再试`; // 比如正在添加标签，组长把组解散了
  if (/deadlock detected|statement timeout/i.test(m)) return T`刚才太忙了，请再试一次`;
  if (/row-level security|permission denied/i.test(m)) return T`没有权限做这个操作`;
  if (/Failed to fetch|NetworkError|\bLoad failed|网络/i.test(m)) return T`网络连接失败，请检查网络`;
  return typeof EN?.[m] === 'string' ? EN[m] : m; // 数据库自己写的中文提示（schema.sql 里的 raise exception）也翻译
}

async function must(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

// 全部拿来：Supabase 一次最多给 1000 行，多的不会报错，只是悄悄没了，所以满一页就接着拿下一页。
// make 每次给一个新的查询；keys 合起来不重复，按它们排好才不会漏、也不会拿重
const PAGE_ROWS = 1000;
async function allRows(make, ...keys) {
  const rows = [];
  for (;;) {
    const page = await must((keys.length ? keys : ['id']).reduce((q, k) => q.order(k), make()).range(rows.length, rows.length + PAGE_ROWS - 1));
    rows.push(...page);
    if (page.length < PAGE_ROWS) return rows;
  }
}
// 拿不到也不影响别的：不报错，和直接查询一样给 { data, error }
const tryRows = (...args) => allRows(...args).then((data) => ({ data, error: null }), (error) => ({ data: null, error }));

// 按钮防重复提交
async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try { await fn(); } catch (e) { console.error(e); toast(errMsg(e), true); } finally { btn.disabled = false; }
}

/* ---------- 派生数据 ---------- */
const byId = (id) => state.restaurants.find((r) => r.id === id);
const profileOf = (id) => state.profiles.find((p) => p.id === id) || null;
// 网页上显示的名字：自己给 TA 写了备注就用备注，不然用昵称，再没有就用用户名（登录、链接里还是用用户名）
const ownName = (p) => p.nickname || p.username;
const displayName = (p) => (p ? state.remarks.get(p.id) || ownName(p) : T`某人`);
const nameOf = (id) => displayName(profileOf(id));
const usernameOf = (id) => profileOf(id)?.username || T`某人`;
const boardOf = (id = state.boardId) => state.boards.find((b) => b.id === id) || null;
const isClosed = (id = state.boardId) => !!boardOf(id)?.closed; // 封闭的组：只有组员能看
const isMemberOf = (id) => !!state.me && state.members.some((m) => m.board_id === id && m.user_id === state.me.id);
const isLeader = (id = state.boardId) => !!state.me && boardOf(id)?.leader_id === state.me.id;
// 按名字的首字母排：中文看拼音，和英文名混在一起排；数字、符号在最前面
const zhOrder = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true });
const PINYIN = [...'阿八嚓哒妸发旮哈讥咔垃痳拏噢妑七呥仨他屲夕丫帀'].map((c, k) => [c, 'ABCDEFGHJKLMNOPQRSTWXYZ'[k]]); // 每个字母拼音最靠前的字
function initialOf(name) {
  const c = [...name][0] || '';
  if (!/\p{Script=Han}/u.test(c)) return c.normalize('NFD')[0]?.toUpperCase() || '';
  return PINYIN.filter(([first]) => zhOrder.compare(first, c) <= 0).pop()?.[1] || 'A';
}
const byText = (x, y) => zhOrder.compare(initialOf(x), initialOf(y)) || zhOrder.compare(x, y);
const byName = (x, y) => byText(displayName(x), displayName(y));
// 组里的人：组长在最前面，然后是自己，其他人按名字的首字母
function membersOf(id = state.boardId) {
  const leader = boardOf(id)?.leader_id;
  const me = state.me?.id;
  return state.members.filter((m) => m.board_id === id)
    .map((m) => profileOf(m.user_id)).filter(Boolean)
    .sort((x, y) => (y.id === leader) - (x.id === leader) || (y.id === me) - (x.id === me) || byName(x, y));
}
const boardTitle = (id = state.boardId) => boardOf(id)?.name || '';
// 标签上写的名字：已经不在这个组里的人后面写「（离组）」
const nameHere = (id) => (id && !state.members.some((m) => m.board_id === state.boardId && m.user_id === id) ? T`${nameOf(id)}（离组）` : nameOf(id));
const isOwn = () => isMemberOf(state.boardId); // 在看自己的组
const canEdit = () => isOwn() && !readOnly(); // 组员都能添加、排序
const canVote = () => !!state.boardId && !isOwn() && !readOnly(); // 只能给别人的组投票
const friendIds = () => state.friendships.map((f) => (f.user_a === state.me?.id ? f.user_b : f.user_a));
const friends = () => friendIds().map(profileOf).filter(Boolean).sort(byName);
const incoming = () => state.requests.filter((r) => r.to_user === state.me?.id).sort(byCreated);
const askedMe = (id) => state.requests.some((r) => r.from_user === id); // TA 申请了加我，我还没答应
const outgoing = () => state.requests.filter((r) => r.from_user === state.me?.id).sort(byCreated);
const myInvites = () => state.invites.filter((i) => i.user_id === state.me?.id).sort(byCreated);
// 自己在的组（「组」下拉框、设置里）：当组长的在前，当组员的在后；同一种的先建的在前
const myBoards = () => state.boards.filter((b) => isMemberOf(b.id))
  .sort((x, y) => isLeader(y.id) - isLeader(x.id) || byCreated(x, y));
// 一个好友在的、我看得到的组：TA 的所有开放组，和我们两个都在的封闭组。只给好友用（不是好友，看不到 TA 的主页，也不在好友列表里）。
// 自己也加入了的在前面；加入了的和没加入的里面，都是 TA 当组长的在前、当组员的在后；同一种的按名字的首字母
function groupsOf(userId) {
  const rank = (b) => (isMemberOf(b.id) ? 0 : 2) + (b.leader_id === userId ? 0 : 1);
  return state.boards.filter((b) => canSee(b.id) && state.members.some((m) => m.board_id === b.id && m.user_id === userId))
    .sort((x, y) => rank(x) - rank(y) || byText(x.name, y.name) || byCreated(x, y));
}
// 有好友在里面、自己不在的开放组（好友是组长或组员都算；被邀请但还没进的组也能看到名字，不算在里面）
function friendBoards() {
  const ids = new Set(friendIds());
  const near = new Set(state.members.filter((m) => ids.has(m.user_id)).map((m) => m.board_id));
  return state.boards.filter((b) => !b.closed && near.has(b.id) && !isMemberOf(b.id));
}
const canSee = (id) => isMemberOf(id) || friendBoards().some((b) => b.id === id);
const listsOf = (boardId) => state.lists.filter((l) => l.board_id === boardId).sort(byListOrder);
const curList = () => state.lists.find((l) => l.id === listId && l.board_id === state.boardId) || null;
const inList = () => state.restaurants.filter((r) => r.list_id === listId);
// 排好的：同一批（同一次「完成」）的按添加时间从左往右，新的一批放在旧的前面
const rankedAt = (level, items = inList()) => items
  .filter((r) => r.level === level)
  .sort((a, b) => (b.ranked_at || '').localeCompare(a.ranked_at || '') || byCreated(a, b));
// 上次看过这份榜单以后，别人新排的（自己排的不算）
const isNew = (r) => r.level != null && r.ranked_by !== state.me?.id
  && Date.parse(r.ranked_at) > (state.newSince.get(r.list_id) ?? Infinity);
const poolItems = (items = inList()) => items.filter((r) => r.level == null).sort(byCreated);
// 编辑模式里某一档（null = 待评区）放着的：只有这次从待评区拖出来的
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

const LOCK_ICON = '<svg class="lock" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
const CROWN_ICON = '<svg class="crown" viewBox="0 0 20 16" aria-hidden="true"><path d="M2.5 14 1.2 4.4l4.9 3.4L10 1.5l3.9 6.3 4.9-3.4L17.5 14z" fill="#ffc93c" stroke="#7a5200" stroke-width="1.2" stroke-linejoin="round"/></svg>';
const STAR_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m8 1.4 2 4.3 4.7.6-3.5 3.2.9 4.7L8 11.9l-4.1 2.3.9-4.7L1.3 6.3 6 5.7z" fill="#ffc93c"/></svg>';
const CARET_ICON = '<svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const NOTICE_ICON = '<svg viewBox="0 0 16 16"><path d="M2.5 6.5v3h2l5 3v-9l-5 3zM12 6.2c.9.9.9 2.7 0 3.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'; // 开发者发来的消息
const UPDATE_ICON = '<svg viewBox="0 0 16 16"><path d="M8 13V3.5M4 7.2l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DOTS_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></g></svg>';
const CHEVRON = '<svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BACK_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2.5 4 6l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const THUMB_PATH = 'M6.6 8.4 9.7 3.1c.3-.5.8-.7 1.3-.6 1 .2 1.6 1.1 1.4 2.1l-.5 2.8h3.6c1.1 0 1.9 1 1.7 2.1l-1 5.2c-.2.9-.9 1.5-1.8 1.5H6.6zM2.8 8.4H5v8.4H2.8z';
const THUMB_UP = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${THUMB_PATH}" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
const THUMB_DOWN = `<svg viewBox="0 0 20 20" aria-hidden="true"><path transform="rotate(180 10 10)" d="${THUMB_PATH}" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

/* ---------- 每个组上次看的是哪份榜单 ---------- */
function savedLists() {
  try { return JSON.parse(lsGet(LIST_KEY) || '{}') || {}; } catch { return {}; }
}
function rememberList() {
  if (!state.boardId || !listId) return;
  const all = savedLists();
  all[state.boardId] = listId;
  lsSet(LIST_KEY, JSON.stringify(all));
}
// 换到一个组时显示哪份榜单：还是这个组就不换；换了组，先找和自己选的那份同名的，
// 再找上次在这个组看的那份，再找旧版存的地区，最后是第一份。
// （朋友没有同名的、临时显示了别的，回到自己的组还是原来那份）
function pickList(boardId) {
  const lists = listsOf(boardId);
  if (!lists.length) return null;
  const prev = state.lists.find((l) => l.id === listId);
  if (prev && prev.board_id === boardId) return prev.id;
  const byName = (name) => (name ? lists.find((l) => l.name.toLowerCase() === String(name).toLowerCase()) : null);
  const saved = savedLists()[boardId];
  return (byName(wantListName) || lists.find((l) => l.id === saved) || byName(lsGet(OLD_REGION_KEY)) || lists[0]).id;
}

/* ---------- 网址：什么都不带是自己的主页；?g=组 id 是一个组；?u=用户名 是这个人的主页，也是「我的好友链接」：已经是好友就去看 TA 的主页，不是就加好友 ----------
   （?b= 是旧版的封闭榜单链接，和 ?g= 一样） */
const LINK_KEYS = ['u', 'b', 'g'];
const urlParam = (k) => (new URLSearchParams(location.search).get(k) || '').trim().toLowerCase();
const myLink = () => `${location.origin}${location.pathname}?u=${encodeURIComponent(state.me.username)}`;
const hasLink = () => LINK_KEYS.some((k) => new URLSearchParams(location.search).has(k));
// 现在的网址，把上面这几个换成 params（不传 = 只去掉），别的参数留着
function linkUrl(params = {}) {
  const url = new URL(location.href);
  LINK_KEYS.forEach((k) => url.searchParams.delete(k));
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  return url.pathname + url.search + url.hash;
}
// 把网址里的 ?g= / ?u= 去掉（不刷新页面，也不留「返回」记录）
function dropLinkParams() {
  if (hasLink()) history.replaceState(history.state, '', linkUrl());
}

// 去看某个组：网址换成 ?g=（浏览器的「返回」能回来）
function goToBoard(id) {
  if (!canSee(id)) return;
  if (id === state.boardId) { closeAllSheets(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; } // 已经在看了
  history.pushState(null, '', linkUrl({ g: id }));
  switchBoard();
}

// 去看一个人的主页：自己的（网址什么都不带）或者好友的；还不是好友的，去加好友
function goHomeOf(userId) {
  const p = profileOf(userId);
  if (!p) return;
  if (userId !== state.me?.id && !friendIds().includes(userId)) {
    if (p.accept_requests || askedMe(userId)) openFriends(p.username); else toast(T`${displayName(p)} 关闭了好友申请`, true);
    return;
  }
  if (state.visit === userId) { closeAllSheets(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; } // 已经在看了
  history.pushState(null, '', linkUrl(userId === state.me.id ? {} : { u: p.username }));
  switchBoard();
}

// 网址已经换好了，按网址重新加载
async function switchBoard() {
  nothingHere.visit = null; // 下次去看空页面换一句
  if (editing) exitEdit();
  closeAllSheets();
  closeMenus();
  commentDraft = null;
  stopDraftWatch();
  await loadAll();
  window.scrollTo({ top: 0 });
  animateBoard();
  focusComment();
}

/* ---------- 启动 ---------- */
function configProblem() {
  const url = cfg.supabaseUrl || '';
  const key = cfg.supabaseAnonKey || '';
  if (!url || !key || url.includes('YOUR_') || key.includes('YOUR_')) return null; // 走「还没配置」提示
  if (key.startsWith('sb_secret_')) return T`config.js 里填的是 secret key，这个绝对不能放进网页！请换成 publishable key，并去 Supabase 重新生成 secret key。`;
  try {
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.role === 'service_role') return T`config.js 里填的是 service_role key，这个绝对不能放进网页！请换成 anon public key。`;
  } catch { /* 不是 JWT 格式（例如 publishable key），没问题 */ }
  return '';
}

function init() {
  $('#version').textContent = APP_VERSION; // 页面最下面的小字
  translatePage();
  bindEvents();
  const problem = configProblem();
  if (problem === null) return showSetup();
  if (problem) return showSetup(problem);
  if (!window.supabase?.createClient) return showSetup(T`加载 Supabase 失败，请检查网络后刷新页面。`);
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  $('#appView').hidden = false;
  renderAll();
  if (!CHOSEN_LANG) askLang(); // 选的时候，榜单在后面照常加载
  // 回调里不要直接 await supabase 调用（官方建议），所以用 setTimeout 放到下一轮
  sb.auth.onAuthStateChange((_event, session) => setTimeout(() => onSession(session), 0));
}

function showSetup(msg) {
  if (msg) $('#setupMsg').textContent = msg;
  $('#setupView').hidden = false;
  $('#appView').hidden = true;
}

let sessionSeen = false;
async function onSession(session) {
  const user = session?.user || null;
  // 登录状态没变（比如只是 token 刷新，或者第一次加载还没完又通知了一遍）就不用重新加载
  if (sessionSeen && (state.user?.id ?? null) === (user?.id ?? null)) return;
  sessionSeen = true;
  if (editing) exitEdit();
  state.user = user; // null = 没登录
  feedbackDraft = '';
  report = noReport();
  await loadAll();
}

// 没登录的人什么都看不到
const NO_DATA = () => ({
  me: null, profiles: [], boards: [], members: [], lists: [], friendships: [], requests: [], invites: [], remarks: new Map(),
  boardId: null, visit: null, restaurants: [], myRestaurants: [], myVotes: new Map(), comments: [], commentsError: null, loadError: null,
  newSince: new Map(), messages: null, msgSeen: new Set(), limited: {},
});

// 看得到的人、组、榜单，还有好友和邀请（都不大），一起拿
async function fetchBasics() {
  const tables = { profiles: ['id'], boards: ['id'], board_members: ['board_id', 'user_id'], lists: ['id'], friendships: ['user_a', 'user_b'],
    friend_requests: ['from_user', 'to_user'], group_invites: ['board_id', 'user_id'], friend_remarks: ['friend_id'] };
  const [profiles, boards, members, lists, friendships, requests, invites, remarks, limited] = await Promise.all([
    ...Object.entries(tables).map(([t, keys]) => allRows(() => sb.from(t).select('*'), ...keys)),
    sb.rpc('limited_users').then(({ data }) => data || {}), // 拿不到就当没有，写的时候数据库还会检查
  ]);
  return { me: profiles.find((p) => p.id === state.user?.id) || null, profiles, boards, members, lists, friendships, requests, invites, limited,
    remarks: new Map(remarks.map((r) => [r.friend_id, r.remark])) };
}

// 被封禁了：退出登录，说明原因（登录凭证到期之前，网页可能还开着）
async function leaveBanned() {
  await sb.auth.signOut({ scope: 'local' }).catch((e) => console.warn(e));
  toast(T`这个账号由于违反规则已被封禁`, true);
}

// 显示什么：网址里有 ?g= 就看这个组，有 ?u=用户名 就看这个人的主页；都没有就是自己的主页
let loadSeq = 0;
async function loadAll() {
  const seq = ++loadSeq; // 几次加载撞在一起时（比如刚好在切换组），只用最后一次的结果
  let addName = ''; // 打开的是「我的好友链接」，但还不是好友：加载完以后打开「加好友」
  try {
    if (!state.user) {
      Object.assign(state, NO_DATA());
    } else {
      // 第一轮：看得到的人、组、榜单、好友和邀请
      const basics = await fetchBasics();
      if (seq !== loadSeq) return;
      if (basics.limited[state.user.id]?.includes('ban')) { await leaveBanned(); return; }
      Object.assign(state, basics);
      const { me, profiles } = basics;
      const mine = myBoards();
      const wantBoard = urlParam('g') || urlParam('b');
      const wantUser = urlParam('u');
      let boardId = null;
      let visit = me?.id || null;
      let missing = '';
      if (wantBoard) {
        if (canSee(wantBoard)) { boardId = wantBoard; visit = null; } else missing = T`没有找到这个组（也可能是没有权限看）`;
      } else if (wantUser) {
        const p = profiles.find((x) => x.username === wantUser && (x.id === me?.id || friendIds().includes(x.id)));
        if (p) visit = p.id; else addName = wantUser;
      }
      // 第二轮：正在看的组和自己所有组的标签（一个组查一次）；正在看的组的留言；自己投过的票；
      // 记下现在看过这份榜单了，顺便问从什么时候开始算「NEW」；消息
      const ids = [...new Set([boardId, ...mine.map((b) => b.id)])].filter(Boolean);
      const openId = boardId && pickList(boardId);
      const [rows, talk, votes, seen, news] = await Promise.all([
        Promise.all(ids.map((id) => allRows(() => sb.from('restaurants').select('*').eq('board_id', id)))),
        boardId ? tryRows(() => sb.from('comments').select('*').eq('board_id', boardId)) : { data: [], error: null }, // 留言拿不到不影响看榜单
        tryRows(() => sb.from('votes').select('restaurant_id,value'), 'restaurant_id'),
        openId ? sb.rpc('open_list', { l: openId }) : { data: null, error: null },
        sb.rpc('my_messages'),
      ]);
      if (seq !== loadSeq) return;
      if (!me) toast(T`没找到你的用户资料，请确认已经运行了最新的 schema.sql`, true);
      if (missing || addName || visit === me?.id) dropLinkParams();
      if (missing) toast(missing, true);
      if (talk.error) console.warn('留言加载失败', talk.error);
      if (votes.error) console.warn('投票加载失败', votes.error);
      if (seen.error) console.warn('没能记下看过这份榜单', seen.error);
      setMessages(news);
      if (openId && !seen.error) listSeen(openId);
      const byBoard = new Map(ids.map((id, k) => [id, rows[k]]));
      Object.assign(state, {
        boardId,
        visit,
        restaurants: byBoard.get(boardId) || [],
        myRestaurants: mine.flatMap((b) => byBoard.get(b.id)),
        myVotes: new Map((votes.data || []).map((v) => [v.restaurant_id, v.value])),
        comments: talk.data || [], commentsError: talk.error ? errMsg(talk.error) : null,
        newSince: sinceMap(seen.data),
        loadError: null,
      });
    }
    listId = pickList(state.boardId);
    if (!wantListName) wantListName = curList()?.name || null;
    rememberList();
    checkDraftTarget();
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
  if (addName) openFriends(addName);
}

// 打开「好友」页；name = 先填好的用户名
function openFriends(name = '') {
  openSettings('friends');
  if (!name || !state.me) return;
  $('#friendAddForm').elements.name.value = name;
  toast(T`你们还不是好友，点「发送申请」加 ${name}`);
}

const sinceMap = (data) => new Map(Object.entries(data || {}).map(([id, at]) => [id, Date.parse(at)]));
// 换到同一个组的另一份榜单：也记下看过了
async function visitList(id) {
  const boardId = state.boardId;
  const { data, error } = await sb.rpc('open_list', { l: id });
  if (error) { console.warn('没能记下看过这份榜单', error); return; }
  if (boardId !== state.boardId) return;
  state.newSince = sinceMap(data);
  listSeen(id);
  renderChrome();
  if (!editing) renderBoard();
}

// 只重新拿这个组的标签（排完序、编辑之前用；比整个重新加载快）
async function refreshRestaurants() {
  const boardId = state.boardId;
  const rows = await allRows(() => sb.from('restaurants').select('*').eq('board_id', boardId));
  if (boardId !== state.boardId) return;
  state.restaurants = rows;
  if (isOwn()) state.myRestaurants = [...state.myRestaurants.filter((r) => r.board_id !== boardId), ...rows];
  renderAll();
}

// 只重新拿这份榜单的留言
async function refreshComments() {
  const boardId = state.boardId;
  const { data, error } = await tryRows(() => sb.from('comments').select('*').eq('board_id', boardId));
  if (boardId !== state.boardId) return;
  if (error) state.commentsError = errMsg(error);
  else { state.comments = data || []; state.commentsError = null; }
  checkDraftTarget();
  renderComments();
}

// 新加 / 改好的标签放进页面里（不用整个重新加载）
function putRow(row) {
  const put = (list) => {
    const i = list.findIndex((r) => r.id === row.id);
    if (i >= 0) list[i] = row; else list.push(row);
  };
  if (row.board_id === state.boardId) put(state.restaurants);
  if (isMemberOf(row.board_id)) put(state.myRestaurants);
}
function dropRow(id) {
  state.restaurants = state.restaurants.filter((r) => r.id !== id);
  state.myRestaurants = state.myRestaurants.filter((r) => r.id !== id);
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
  if ($('#settingsDialog').open) {
    if (!state.me && settingsData) closeSheet($('#settingsDialog')); // 打开时是登录着的，现在退出了
    else renderSettings();
    if (state.me && !settingsData) loadMyComments(); // 打开时还没登录（或者还没加载完），现在登录了
  }
  if ($('#passwordDialog').open && !state.me) closeSheet($('#passwordDialog'));
  if ($('#listDialog').open && !isLeader()) closeSheet($('#listDialog'));
  if ($('#groupDialog').open && !state.me) closeSheet($('#groupDialog'));
  if ($('#profileDialog').open) renderProfile();
  if ($('#msgDialog').open) state.me ? renderMessages() : closeSheet($('#msgDialog'));
}

function renderChrome() {
  const none = !state.boardId; // 没登录，或者还没有组
  const list = curList();
  // 左上角：「锐评」+ 现在看的榜单（点一下换榜单）
  $('#listName').textContent = list ? list.name : state.loaded && !none ? T`还没有榜单` : '';
  $('#listBtn').classList.toggle('fixed', none);
  $('#listBtn').setAttribute('aria-disabled', String(none));
  if (!$('#listMenu').hidden) none ? closeListMenu() : renderListMenu();
  $$('#styleSeg [data-style]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.style === ratingStyle)));
  const me = state.me;
  setHtml($('#authBtn'), me
    ? `${avatarHtml(me, 'ava-xs')}<span class="auth-name">${esc(displayName(me))}</span>`
    : esc(ALLOW_SIGNUP ? T`登录 / 注册` : T`登录`));
  $('#editBtn').hidden = !canEdit() || !list;
  // 榜单上面：组员的头像（点一下看统计，组长的戴皇冠）、组名、组员的名字；右边是「我的主页」，自己的组还有「管理 / 成员」
  // （主页：头像和「谁的主页」，没有榜单，也就不用切换样式）
  const visit = profileOf(state.visit);
  $('#ownerBar').hidden = none && !visit;
  $('#listHead').hidden = !!visit;
  $('#ownerLimited').hidden = !visit || !limitText(visit.id);
  $('#ownerLimited').textContent = visit ? limitText(visit.id) : '';
  if (visit) $('#ownerLimited').dataset.limited = visit.id;
  document.body.classList.toggle('read-only', readOnly());
  // 回自己主页的按钮。手机底部有「主页」，所以自己的组里只在电脑上显示（.desk）
  $('#backMine').hidden = visit === me;
  $('#backMine').classList.toggle('desk', isOwn());
  // 加号：在主页上是创建组，在组里是添加标签
  const plus = visit ? T`创建组` : T`添加`;
  $('.tab-add span').textContent = plus;
  $('.fab').title = plus;
  $('.fab').setAttribute('aria-label', plus);
  if (visit) {
    setHtml($('#ownerAvatars'), avatarHtml(visit));
    $('#ownerName').textContent = visit === me ? T`我的主页` : T`${displayName(visit)} 的主页`;
    $('#ownerPeople').textContent = '';
    $('#ownerLock').hidden = true;
    $('#groupBtn').hidden = true;
  }
  if (!none) {
    const people = membersOf();
    const leader = boardOf().leader_id;
    const names = people.map(displayName).join(T`、`);
    setHtml($('#ownerAvatars'), people.slice(0, 4).map((p) => `<button type="button" class="owner-ava" data-profile="${esc(p.id)}"`
      + ` aria-label="${T`看 ${esc(displayName(p))} 的统计`}" title="${esc(displayName(p))}${p.id === leader ? ` · ${T`组长`}` : ''}">${avatarHtml(p)}${p.id === leader ? CROWN_ICON : ''}</button>`).join('')
      + (people.length > 4 ? `<span class="owner-more">+${people.length - 4}</span>` : ''));
    $('#ownerName').textContent = boardTitle();
    $('#ownerPeople').textContent = names === boardTitle() ? '' : names; // 一个人的组，组名就是 TA 的名字：不重复写
    $('#ownerLock').hidden = !isClosed();
    $('#groupBtn').hidden = !isOwn();
    $('#groupBtn').textContent = isLeader() ? T`管理` : T`成员`;
  }
  // 「组」下拉框和「好友」按钮；有人邀请进组、申请加好友时，各自的按钮和「设置」上有个小红点
  $('#friendsWrap').hidden = !me;
  $('#peopleBtn').hidden = !me;
  $('#friendsBtn').classList.toggle('has-dot', myInvites().length > 0);
  $('#peopleBtn').classList.toggle('has-dot', incoming().length > 0);
  document.body.classList.toggle('has-news', incoming().length + myInvites().length > 0);
  // 消息按钮：有几条没看过
  const unread = unreadCount();
  $('#msgBtn').hidden = !me;
  $('#msgBtn').setAttribute('aria-label', unread ? T`消息，${unread} 条没看过` : T`消息`);
  $('#msgCount').hidden = !unread;
  $('#msgCount').textContent = unread > 99 ? '99+' : unread;
  if (!$('#friendsMenu').hidden) renderFriendsMenu();
}

/* ---------- 左上角的榜单下拉框：这个组的所有榜单；组长最下面是「添加榜单」 ---------- */
function renderListMenu() {
  const lists = listsOf(state.boardId);
  const items = lists.map((l) => `<button type="button" role="menuitemradio" aria-checked="${l.id === listId}" data-list="${esc(l.id)}">`
    + `<span class="mi-name">${esc(l.name)}</span>${state.restaurants.some((r) => r.list_id === l.id && isNew(r)) ? NEW_TAG : ''}</button>`).join('');
  const add = isLeader()
    ? `${lists.length ? '<div class="menu-sep" role="separator"></div>' : ''}<button type="button" role="menuitem" class="menu-add" data-act="list-add"><span>${T`＋ 添加榜单`}</span></button>`
    : '';
  $('#listMenu').innerHTML = items + add || `<p class="menu-empty">${T`还没有榜单`}</p>`;
}

function toggleListMenu(e) {
  e.stopPropagation();
  if (!state.boardId) return;
  const menu = $('#listMenu');
  if (menu.hidden) renderListMenu();
  menu.hidden = !menu.hidden;
  $('#listBtn').setAttribute('aria-expanded', String(!menu.hidden));
  closeFriendsMenu();
}

function closeListMenu() {
  $('#listMenu').hidden = true;
  $('#listBtn').setAttribute('aria-expanded', 'false');
}

function chooseList(id) {
  closeListMenu();
  if (id === listId) return;
  listId = id;
  wantListName = curList()?.name || null;
  rememberList();
  renderChrome();
  renderBoard();
  window.scrollTo({ top: 0 });
  animateBoard();
  visitList(id);
}

/* ---------- 组下拉框：自己在的组（好友的组在好友页里，点好友右边的「N 个组」展开） ---------- */
function renderFriendsMenu() {
  const row = (b) => `<button type="button" role="menuitemradio" aria-checked="${b.id === state.boardId}" data-go-board="${esc(b.id)}">`
    + `<span class="fm-who"><span class="fm-avas">${membersOf(b.id).slice(0, 3).map((p) => avatarHtml(p, 'ava-xs')).join('')}</span>`
    + `<span class="fm-name">${esc(b.name)}</span>${b.closed ? LOCK_ICON : ''}</span></button>`;
  const link = (act, label, n) => `<button type="button" role="menuitem" class="menu-add" data-act="${act}"><span>${label}</span>${n ? `<span class="badge">${n}</span>` : ''}</button>`;
  const mine = myBoards();
  $('#friendsMenu').innerHTML = (mine.length ? `<p class="menu-head">${T`我的组`}</p>${mine.map(row).join('')}<div class="menu-sep" role="separator"></div>` : '')
    + link('groups', T`管理组`, myInvites().length);
}

function toggleFriendsMenu(e) {
  e.stopPropagation();
  const menu = $('#friendsMenu');
  if (menu.hidden) renderFriendsMenu();
  menu.hidden = !menu.hidden;
  $('#friendsBtn').setAttribute('aria-expanded', String(!menu.hidden));
  closeListMenu();
}

function closeFriendsMenu() {
  $('#friendsMenu').hidden = true;
  $('#friendsBtn').setAttribute('aria-expanded', 'false');
}

function closeMenus() {
  closeListMenu();
  closeFriendsMenu();
  closePressMenu();
}

const NEW_TAG = '<span class="new-tag">NEW</span>';

function chip(r, hit = false) {
  const cover = coverOf(r);
  const fresh = !editing && isNew(r);
  const label = fresh ? T`${esc(r.name)}，新排的` : esc(r.name);
  return `<button type="button" class="chip${cover ? '' : ' nophoto'}${hit ? ' hit' : ''}" data-id="${esc(r.id)}"`
    + `${cover ? ` style="background-image:${esc(cssUrl(cover))}"` : ''} aria-label="${label}" title="${esc(r.name)}">`
    + `${fresh ? NEW_TAG : ''}<span class="nm">${esc(r.name)}</span></button>`;
}

function matches(r, q) {
  if (!q) return true;
  return [r.name, ...(r.details || [])].some((s) => String(s).toLowerCase().includes(q));
}

// 搜索词（编辑模式里不搜索）
const searchQuery = () => (editing ? '' : $('#search').value.trim().toLowerCase());

// 我当组长的组，名字前面加一颗星
const starHtml = (b) => (isLeader(b.id) ? `<span class="star" role="img" aria-label="${T`我的组`}" title="${T`我的组`}">${STAR_ICON}</span>` : '');

// 主页上没有 TA 自己建的组：中文随机说一句。每去看一次换一句，停在这一页的时候不变
const MORSE = '_. ___ _ .... .. _. __.'; // Nothing 的摩斯电码
const NOTHING_HERE = ['来也空空去也空空', '这个人很懒，也许', MORSE, '你被拉黑了（骗你的', '这貌似啥也没有', '就这样吧', '这曾经也许有点什么'];
let nothingHere = { visit: null, text: '' };
function nothingText() {
  if (LANG === 'en') return T`这里貌似啥也没有`;
  if (nothingHere.visit !== state.visit) nothingHere = { visit: state.visit, text: pick(NOTHING_HERE.filter((x) => x !== nothingHere.text)) };
  return nothingHere.text;
}

/* ---------- 主页：自己的是所有的组；好友的是 TA 的开放组和我们都在的封闭组。封闭的组后面有把锁 ----------
   先是 TA 创建的（当组长的），然后是加入的；同一种的先建的在前。没创建过的，上面放大显示一句话 */
function homeHtml(userId) {
  const led = (b) => b.leader_id === userId;
  const mine = userId === state.me?.id;
  const groups = (mine ? myBoards() : groupsOf(userId)).sort(byCreated);
  // 在别人的主页上：我当组长的有颗星，我也在的写「已加入」
  const card = (b) => `<button type="button" class="home-card" data-go-board="${esc(b.id)}">
      <span class="fm-avas">${membersOf(b.id).slice(0, 3).map((p) => avatarHtml(p)).join('')}</span>
      <span class="home-text"><span class="home-name">${mine ? '' : starHtml(b)}<span class="nm">${esc(b.name)}</span>${b.closed ? LOCK_ICON : ''}</span>
        <span class="muted small">${!mine && isMemberOf(b.id) ? `${T`已加入`} · ` : ''}${led(b) ? T`组长` : T`组员`} · ${T`${membersOf(b.id).length} 人`}</span></span>${CHEVRON}</button>`;
  const part = (title, list) => (list.length ? `<h3 class="home-head">${title}</h3><div class="home-list">${list.map(card).join('')}</div>` : '');
  const text = groups.some(led) ? '' : nothingText();
  // 自己一个组都没有：告诉 TA 怎么开始
  const start = mine && !groups.length ? `<p class="empty-note">${T`你还没有组。榜单都放在组里：自己建一个（可以只有你一个人），或者等好友邀请你`}</p>
      <div class="note-btns"><button type="button" class="primary" data-act="group-new">${T`创建组`}</button><button type="button" class="ghost" data-act="friends">${T`加好友`}</button></div>` : '';
  return `<div class="board-note">${text ? `<p class="nothing${text === MORSE ? ' morse' : ''}">${esc(text)}</p>` : ''}`
    + `${part(T`创建的组`, groups.filter(led))}${part(T`加入的组`, groups.filter((b) => !led(b)))}${start}</div>`;
}

// force = 就算内容没变也重新画（拖完标签以后，把拖的时候动过的元素还原）
function renderBoard(force = false) {
  const board = $('#board');
  const pool = $('#pool');
  // 没有榜单可画：只写一句话
  const note = (text, buttons = '') => {
    setHtml(board, `<div class="board-note"><p class="empty-note">${esc(text)}</p>${buttons ? `<div class="note-btns">${buttons}</div>` : ''}</div>`);
    setHtml(pool, '');
    $('#stats').textContent = '';
  };
  if (!state.loaded) return note(T`加载中…`);
  if (state.loadError) return note(T`加载失败：${state.loadError}`);
  const go = (act, label, kind) => `<button type="button" class="${kind}" data-act="${act}">${label}</button>`;
  if (!state.user) return note(T`登录以后才能看榜单，只有好友之间看得到`, go('login', ALLOW_SIGNUP ? T`登录 / 注册` : T`登录`, 'primary'));
  if (state.visit) {
    setHtml(board, homeHtml(state.visit));
    setHtml(pool, '');
    $('#stats').textContent = '';
    return;
  }
  if (!state.boardId) return note(T`没找到你的用户资料，请确认已经运行了最新的 schema.sql`);
  const list = curList();
  pool.hidden = !list;
  if (!list) {
    $('#searchInfo').textContent = '';
    return note(isLeader() ? T`还没有榜单：点左上角的「锐评」，添加一份` : T`这里还没有榜单`);
  }
  const isEdit = !!editing;
  const q = searchQuery();
  const all = inList();
  // 搜索时只留下相关的（高亮，顺序不变），不相关的先藏起来
  const shown = q ? all.filter((r) => matches(r, q)) : all;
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
    const items = isEdit ? editItems(level) : rankedAt(level, shown);
    return `<div class="tier lv-${level}${items.length ? ' has' : ' empty'}${top(level)}" style="grid-row:${halfOf(level)} / span 2"${isEdit ? ` data-drop="${level}"` : ''}>`
      + `<div class="track">${items.map((r) => chip(r, !!q)).join('')}</div></div>`;
  });
  board.classList.toggle('tier-style', tierStyle);
  setHtml(board, labels.join('') + rows.join(''), force);

  const waiting = isEdit ? editItems(null) : poolItems(shown);
  let emptyNote;
  if (isEdit) emptyNote = editing.ids.length ? T`都排好了，点左上角「完成」保存` : T`待评区是空的，先添加一个吧`;
  else if (q) emptyNote = T`待评区里没有找到`;
  else emptyNote = canEdit() ? T`新添加的会先放在这里，点「编辑」把它们排进上面的档` : T`这里是还没排的`;
  setHtml(pool, `<div class="pool-head"><span>${T`待评 · ${waiting.length}`}</span>`
    + `<span>${isEdit ? T`按住拖到上面` : T`按添加时间`}</span></div>`
    + `<div class="track">${waiting.length ? waiting.map((r) => chip(r, !!q)).join('') : `<span class="empty-note">${emptyNote}</span>`}</div>`, force);
  if (isEdit) pool.dataset.drop = 'pool'; else delete pool.dataset.drop;
  pool.classList.remove('drop-hover');

  $('#searchInfo').textContent = q ? (shown.length ? T`找到 ${shown.length} 个` : T`没找到`) : '';
  const waitingAll = all.filter((r) => r.level == null).length;
  const where = `${boardTitle()} · ${list.name}`;
  $('#stats').textContent = T`${where} · 已排 ${all.length - waitingAll} 个 · 待评 ${waitingAll} 个`;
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
    : `<span class="lvbox lv-none" title="${T`还没排`}">${T`待`}</span>`;
  const n = photos.length;
  const pics = n
    ? carouselHtml(r, 'carousel', { hint: true }) + (n > 1 ? `<p class="counter" id="carouselCounter">1 / ${n}</p>` : '')
    : `<div class="no-photo">${T`没有图片`}</div>`;
  const details = (r.details || []).length
    ? `<div class="d-details">${r.details.map((d) => `<p>${esc(d)}</p>`).join('')}</div>`
    : `<p class="d-details muted small">${T`还没有写细节`}</p>`;
  // 谁什么时候添加的、谁什么时候排的，各写一行
  const line = (text, at) => `<span><span>${text}</span>${dateTime(at) ? `<time datetime="${esc(at)}">${dateTime(at)}</time>` : ''}</span>`;
  const meta = line(T`由 ${esc(nameHere(r.created_by))} 添加`, r.created_at)
    + (r.level ? line(T`由 ${esc(nameHere(r.ranked_by))} 排序（${esc(levelLabel(r.level, 'tier'))} / ${LETTERS[r.level]} / ${r.level}）`, r.ranked_at) : line(T`还没排序`));
  const actions = canEdit()
    ? `<div class="d-actions">
        <button type="button" class="ghost small-btn" data-act="edit">${T`编辑`}</button>
        ${r.level ? `<button type="button" class="ghost small-btn" data-act="unrank">${T`放回待评`}</button>` : ''}
        <button type="button" class="danger small-btn" data-act="delete">${T`删除`}</button>
      </div>`
    : '';
  // 别人添加的标签：最下面有个小小的「举报」
  const flag = state.me && profileOf(r.created_by) && r.created_by !== state.me.id
    ? `<p class="d-report"><button type="button" class="link" data-act="report" data-id="${esc(r.created_by)}" data-item="${esc(r.id)}">${T`举报`}</button></p>`
    : '';
  $('#detailBody').innerHTML = `
    <div class="d-head">
      ${box}
      <div class="d-name" id="dName">
        <h2 id="detailName">${esc(r.name)}</h2>
        <button type="button" class="name-toggle" id="nameToggle" hidden aria-label="${T`展开完整名称`}" aria-expanded="false">
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 1.5 9 6l-3.5 4.5z" fill="currentColor"/></svg>
        </button>
      </div>
      <button type="button" class="icon-btn" data-close aria-label="${T`关闭`}">×</button>
    </div>
    ${pics}
    ${details}
    <div class="d-foot">
      <p class="d-meta">${meta}</p>
      ${isClosed() ? '' : votesHtml(r)}
    </div>
    ${actions}
    ${flag}`;
  // 点一下图片（不是滑动）就全屏看大图。数据刷新、重新画的时候停在原来那一张
  const keep = detailCarousel?.rid === r.id ? detailCarousel.index() : 0;
  detailCarousel = n
    ? setupCarousel($('#carousel'), r, { counter: $('#carouselCounter'), first: Math.min(keep, n - 1), onTap: (i) => openViewer(r, i) })
    : null;
  requestAnimationFrame(checkNameOverflow);
}

/* ---------- 投票：细节弹窗右下角，左边赞同、中间总分、右边反对。每人每个标签一票，再点一次收回 ---------- */
function votesHtml(r) {
  const mine = state.myVotes.get(r.id) || 0;
  const can = canVote();
  const n = r.score || 0;
  const dis = can ? '' : ' disabled';
  return `<div class="votes${can ? '' : ' readonly'}" id="votes" data-id="${esc(r.id)}"${!isOwn() ? '' : ` title="${T`自己的榜单不能投票，这是别人投的总分`}"`}>`
    + `<button type="button" class="vote up" data-vote="1" aria-pressed="${mine === 1}" aria-label="${T`赞同`}"${dis}>${THUMB_UP}</button>`
    + `<span class="vote-n${n > 0 ? ' pos' : n < 0 ? ' neg' : ''}" aria-label="${T`总分 ${n}`}">${n}</span>`
    + `<button type="button" class="vote down" data-vote="-1" aria-pressed="${mine === -1}" aria-label="${T`反对`}"${dis}>${THUMB_DOWN}</button>`
    + '</div>';
}

const voting = new Set(); // 正在投票的标签（数据库还没回来时，再点不算）
async function castVote(btn) {
  const box = btn.closest('.votes');
  const r = box && byId(box.dataset.id);
  if (!r) return;
  if (!state.me) return openAuth('login', T`登录后才能投票`);
  if (!canVote() || voting.has(r.id)) return;
  const want = Number(btn.dataset.vote);
  const cur = state.myVotes.get(r.id) || 0;
  const next = cur === want ? 0 : want; // 点已经按下去的那个 = 收回
  const before = r.score || 0;
  // 先在页面上改（马上有反应），数据库回来以后用真实的总分
  setVote(r, next, before + next - cur);
  voting.add(r.id);
  try {
    const score = await must(sb.rpc('vote', { rid: r.id, v: next }));
    setVote(r, next, typeof score === 'number' ? score : r.score);
  } catch (e) {
    setVote(r, cur, before);
    toast(errMsg(e), true);
  } finally {
    voting.delete(r.id);
  }
}

function setVote(r, mine, score) {
  if (mine) state.myVotes.set(r.id, mine); else state.myVotes.delete(r.id);
  const changed = (r.score || 0) !== score;
  r.score = score;
  const box = $('#votes');
  if (!box || box.dataset.id !== r.id) return;
  box.outerHTML = votesHtml(r);
  if (changed) bump($('#votes .vote-n'));
}

const ZOOM_ICON = '<svg viewBox="0 0 16 16"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// 图片轮播的 HTML（细节弹窗和全屏大图共用）。每张图都完整显示（不裁切，多出来的地方是黑边）。
// 不管有几张图，页面上只放 3 个格子：上一张、这一张、下一张（见 setupCarousel）。
// 每个格子先用缩略图垫底（排行榜上已经下载过，马上就能显示），大图下载好了再淡入盖上去；
// 离得远的图不下载、不解码，所以图再多、再大，打开也不会卡住。
// 有鼠标的电脑上图片两边有 ‹ › 按钮，手机上用手指滑。hint = 右下角「点开看大图」的小图标。
function carouselHtml(r, id, { cls = '', hint = false } = {}) {
  const n = (r.photos || []).length;
  const slide = '<div class="slide"><img alt="" draggable="false" decoding="async"></div>';
  const nav = n > 1
    ? `<button type="button" class="nav prev" aria-label="${T`上一张`}">‹</button><button type="button" class="nav next" aria-label="${T`下一张`}">›</button>`
    : '';
  const zoom = hint ? `<span class="zoom-hint" aria-hidden="true">${ZOOM_ICON}</span>` : '';
  return `<div class="carousel${cls ? ` ${cls}` : ''}" id="${id}" tabindex="0" role="group" aria-label="${hint ? T`图片，点一下看大图` : T`大图`}">`
    + `<div class="slides"${n > 1 ? ' style="transform:translateX(-100%)"' : ''}>${slide.repeat(n > 1 ? 3 : 1)}</div>${nav}${zoom}</div>`;
}

// 全屏看大图：黑底，整张图尽量放大并完整显示；左右滑 / ‹ › / 键盘左右键翻页，点一下图片或 × 关闭
function openViewer(r, index) {
  const n = (r.photos || []).length;
  if (!n) return;
  $('#viewerBody').innerHTML = carouselHtml(r, 'viewerCarousel', { cls: 'viewer-carousel' })
    + `<button type="button" class="icon-btn viewer-close" data-close aria-label="${T`关闭大图`}">×</button>`
    + (n > 1 ? '<p class="viewer-counter" id="viewerCounter"></p>' : '');
  const dlg = $('#photoViewer');
  openSheet(dlg);
  viewerCarousel = setupCarousel($('#viewerCarousel'), r, {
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

// 多张图左右滑，首尾相连（最后一张再往左滑是第一张）。
// 轨道上始终只有 3 个格子 [上一张, 这一张, 下一张]，停在中间那个。往左滑：轨道滑到第三个格子，
// 动画一结束，把第一个格子挪到最后、换成新的「下一张」，再不带动画地把轨道放回中间 —— 看起来就是一直在往后翻。
// 大图先下载这一张，好了再下载前后两张；还没下载好的格子显示缩略图，不会黑屏。
// 跟手：手指动一下，图片在下一帧跟着动一下；松手时看手指的速度：轻轻一甩也能翻页，甩得越快翻得越快。
// 选项：counter = 显示「2 / 3」的元素；first = 一开始显示第几张（0 开始）；onTap(第几张) = 点了一下（不是滑动）。
// 返回 { show(第几张), index(), rid }，用来在细节弹窗和大图之间同步停在哪一张。
function setupCarousel(root, r, { counter = null, first = 0, onTap = null } = {}) {
  const photos = r.photos || [];
  const n = photos.length;
  const track = $('.slides', root);
  let els = $$('.slide', track);
  let i = Math.min(Math.max(first, 0), n - 1); // 现在是第几张（0 开始）
  let pending = 0; // 正在播的翻页动画：1 = 往后翻，-1 = 往前翻
  let settleTimer = 0;
  let raf = 0;
  let start = null;
  let dragged = false; // 刚才是不是滑动（滑动松手后浏览器可能还会发一次 click，不能当成点击）
  const mod = (k) => ((k % n) + n) % n;
  const cur = () => (n > 1 ? els[1] : els[0]);
  const showCounter = (k = i) => { if (counter) counter.textContent = `${k + 1} / ${n}`; };
  const loadFull = (el) => {
    const img = $('img', el);
    if (img.dataset.full && img.getAttribute('src') !== img.dataset.full) img.src = img.dataset.full;
  };
  const neighbors = () => { if (n > 1) { loadFull(els[0]); loadFull(els[2]); } };
  // 把第 k 张放进格子 el：马上显示缩略图；load = 现在就下载大图
  const assign = (el, k, load) => {
    const p = photos[k];
    const img = $('img', el);
    const full = photoUrl(p.src);
    el.style.backgroundImage = cssUrl(photoUrl(p.thumb || p.src));
    img.alt = T`${r.name} 第 ${k + 1} 张图`;
    if (img.dataset.full !== full) {
      img.dataset.full = full;
      el.classList.remove('loaded');
      img.removeAttribute('src'); // 原来那张不要了（浏览器可以把它占的内存还回去）
    }
    if (load) loadFull(el);
  };
  // 大图下载好了：淡入盖住缩略图；当前这张好了，再去下载前后两张。大图打不开就一直显示缩略图
  els.forEach((el) => {
    const img = $('img', el);
    img.addEventListener('load', () => {
      if (img.getAttribute('src') !== img.dataset.full) return;
      el.classList.add('loaded');
      if (el === cur()) neighbors();
    });
    img.addEventListener('error', () => { if (el === cur()) neighbors(); });
  });
  const fill = () => {
    if (n > 1) {
      assign(els[0], mod(i - 1), false);
      assign(els[2], mod(i + 1), false);
    }
    assign(cur(), i, true);
    if (cur().classList.contains('loaded')) neighbors();
    showCounter();
  };
  const tapAt = () => onTap?.(i);
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter') tapAt(); });
  fill();
  if (n < 2) { // 只有一张：不用滑，点一下看大图
    root.addEventListener('click', tapAt);
    return { show() {}, index: () => 0, rid: r.id };
  }
  const setX = (pct, dx = 0) => { track.style.transform = `translateX(calc(${pct}% + ${dx}px))`; };
  // 不带动画地放回中间
  const center = () => {
    track.classList.add('dragging');
    setX(-100);
    void track.offsetWidth; // 先让浏览器按这个位置画好，再把动画打开
    track.classList.remove('dragging');
  };
  // 翻页动画放完了（或者被新的手势打断）：转一下三个格子，让新的这一张回到中间
  const settle = () => {
    clearTimeout(settleTimer);
    const k = pending;
    pending = 0;
    if (!k) return;
    i = mod(i + k);
    if (k > 0) {
      track.append(els[0]);
      els = [els[1], els[2], els[0]];
      assign(els[2], mod(i + 1), false);
    } else {
      track.prepend(els[2]);
      els = [els[2], els[0], els[1]];
      assign(els[0], mod(i - 1), false);
    }
    center();
    loadFull(cur());
    if (cur().classList.contains('loaded')) neighbors();
  };
  // 翻页：k = 1 下一张，-1 上一张，0 弹回原位；用 ms 毫秒
  const go = (k, ms = 360) => {
    track.style.transitionDuration = `${ms}ms`;
    pending = k;
    setX(-100 - k * 100);
    if (!k) return;
    loadFull(els[1 + k]); // 滑过去的那张还没开始下载的话，现在下载
    showCounter(mod(i + k));
    // 正常是动画结束（transitionend）时转格子；万一浏览器没发这个事件，过一会儿也会转
    settleTimer = setTimeout(settle, ms + 90);
  };
  track.addEventListener('transitionend', (e) => { if (e.target === track) settle(); });
  root.addEventListener('pointerdown', (e) => {
    settle(); // 上一次的动画还没放完：直接放完
    dragged = false;
    start = { x: e.clientX, y: e.clientY, dx: 0, on: false, id: e.pointerId, pts: [] };
  });
  root.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    if (!start.on) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (Math.abs(dx) <= 8 || Math.abs(dx) <= Math.abs(dy)) return;
      start.on = true;
      start.x = e.clientX; // 从这里开始跟手（不然图片会突然跳一下）
      track.classList.add('dragging');
      neighbors(); // 开始滑了：前后两张赶紧下载
      try { root.setPointerCapture(e.pointerId); } catch { /* 手指已经抬起等情况，不影响滑动 */ }
    }
    start.dx = e.clientX - start.x;
    start.pts.push({ t: e.timeStamp || performance.now(), x: e.clientX });
    if (start.pts.length > 8) start.pts.shift();
    if (!raf) {
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (start?.on) setX(-100, start.dx);
      });
    }
  });
  // 松手前最后 100 毫秒里手指的速度（像素 / 毫秒，往右是正）
  const speedOf = (pts) => {
    const last = pts[pts.length - 1];
    const from = pts.find((q) => last.t - q.t <= 100) || pts[0];
    const dt = last.t - from.t;
    return dt > 0 ? (last.x - from.x) / dt : 0;
  };
  const end = () => {
    if (!start) return;
    const { on, dx, pts } = start;
    start = null;
    cancelAnimationFrame(raf);
    raf = 0;
    dragged = on;
    track.classList.remove('dragging');
    if (!on) return;
    const w = root.clientWidth || 1;
    const v = pts.length > 1 ? speedOf(pts) : 0;
    let k = 0;
    if (dx < -w * 0.22 || (v < -0.3 && dx < -12)) k = 1; // 往左滑：下一张
    else if (dx > w * 0.22 || (v > 0.3 && dx > 12)) k = -1; // 往右滑：上一张
    // 剩下的距离按手指的速度走完（最快 160 毫秒，最慢 380 毫秒）
    const rest = k ? w - Math.abs(dx) : Math.abs(dx);
    go(k, Math.round(Math.min(380, Math.max(160, (rest / Math.max(Math.abs(v), 0.9)) * 1.5))));
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    settle();
    go(e.key === 'ArrowRight' ? 1 : -1);
  });
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('.nav');
    if (btn) { // ‹ › 按钮：和滑动一样首尾相连
      settle();
      go(btn.classList.contains('next') ? 1 : -1);
      return;
    }
    if (dragged) { dragged = false; return; } // 刚滑完，不算点击
    tapAt();
  });
  return {
    show: (k) => { settle(); i = mod(k); fill(); center(); }, // 不带动画直接显示第 k 张
    index: () => mod(i + pending),
    rid: r.id,
  };
}

/* ---------- 添加 / 编辑标签 ----------
   选好图片马上在后台处理、上传（不用等点「完成」）：每张图上有进度圈，下面有一条总进度；
   点「完成」时还没传完就等它传完。没保存就关掉的话，刚传上去的图会删掉。 */
function openEditor(r = null) {
  if (!state.me) return openAuth('login', T`登录后才能添加`);
  if (!canEdit()) return toast(T`这里只能看，回到自己的组才能添加`, true);
  const list = r ? state.lists.find((l) => l.id === r.list_id) : curList();
  if (!list) return toast(T`还没有榜单：点左上角的「锐评」添加一份`, true);
  if (form && !form.saved) discardUploads(form);
  form = {
    id: r?.id || null,
    boardId: state.boardId,
    listId: list.id,
    photos: (r?.photos || []).map((p) => ({
      key: uid(), kind: 'old', status: 'done', progress: 1, src: p.src, thumb: p.thumb, preview: photoUrl(p.thumb || p.src),
    })),
    removed: [],
    saved: false,
  };
  $('#editTitle').textContent = r ? T`编辑` : T`添加到 ${list.name}`;
  $('#editSubmit').textContent = T`完成`;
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

const STATUSES = ['processing', 'queued', 'uploading', 'done', 'error'];
const slotImgHtml = (p, i) => `<img src="${esc(p.preview)}" alt="${T`第 ${i + 1} 张图`}" draggable="false">`;
const retryHtml = (p) => `<button type="button" class="slot-retry" data-retry="${esc(p.key)}" aria-label="${T`重新上传这张图`}" title="${esc(p.error || T`上传失败`)}">⟳</button>`;
function photoSlotHtml(p, i) {
  return `<div class="photo-slot ${p.status}${i === 0 ? ' is-cover' : ''}" data-key="${esc(p.key)}" style="--p:${p.progress || 0}">
      ${p.preview ? slotImgHtml(p, i) : ''}
      <span class="cover-tag">${T`封面`}</span>
      <span class="slot-state" aria-hidden="true"><span class="slot-ring"></span></span>
      ${p.status === 'error' ? retryHtml(p) : ''}
      <button type="button" class="icon-btn slot-rm" data-rm-photo="${esc(p.key)}" aria-label="${T`删掉这张图`}">×</button>
    </div>`;
}

function renderPhotoSlots() {
  if (!form) return;
  if (photoDrag?.active) return; // 正在拖着排序：松手以后会重新画
  const add = form.photos.length < MAX_PHOTOS
    ? `<button type="button" class="photo-add" id="photoAddBtn" aria-label="${T`添加图片`}">+</button>`
    : '';
  $('#photoSlots').innerHTML = form.photos.map(photoSlotHtml).join('') + add;
  renderPhotoProgress();
}

// 只更新一张图的状态（上传进度一秒能来很多次）。原地改，不换掉整个格子：
// 正在长按拖动的那张也不会被打断
function updateSlot(p) {
  const el = $(`#photoSlots .photo-slot[data-key="${CSS.escape(p.key)}"]`);
  if (!el) return;
  const was = STATUSES.find((s) => el.classList.contains(s));
  if (was !== p.status) {
    if (was) el.classList.remove(was);
    el.classList.add(p.status);
    if (p.status === 'done' && (was === 'uploading' || was === 'queued')) el.classList.add('just-done'); // 刚传好：打个勾
  }
  el.style.setProperty('--p', p.progress || 0);
  if (p.preview && !$('img', el)) el.insertAdjacentHTML('afterbegin', slotImgHtml(p, form ? form.photos.indexOf(p) : 0));
  const retry = $('.slot-retry', el);
  if (p.status === 'error' && !retry) $('.slot-state', el).insertAdjacentHTML('afterend', retryHtml(p));
  if (p.status !== 'error' && retry) retry.remove();
}

// 图片下面的进度框：处理到第几张、传了多少；都传好了就收起来
let progressHideTimer = 0;
function renderPhotoProgress() {
  const box = $('#photoProgress');
  if (!form) { box.hidden = true; return; }
  const fresh = form.photos.filter((p) => p.kind === 'new');
  const busyOnes = fresh.filter(isBusy);
  const failed = fresh.filter((p) => p.status === 'error');
  const done = fresh.filter((p) => p.status === 'done');
  clearTimeout(progressHideTimer);
  if (!fresh.length || (!busyOnes.length && !failed.length && !form.justDone)) { box.hidden = true; return; }
  // 每张图：处理占 15%，上传占 85%
  const part = (p) => (p.status === 'done' ? 1 : p.status === 'processing' ? 0.05 : 0.15 + 0.85 * (p.progress || 0));
  const pct = Math.round((100 * fresh.reduce((s, p) => s + (p.status === 'error' ? 0 : part(p)), 0)) / fresh.length);
  let text;
  let cls = '';
  if (busyOnes.some((p) => p.status === 'processing')) {
    const k = fresh.findIndex((p) => p.status === 'processing') + 1;
    text = T`正在处理第 ${k} 张图…`;
  } else if (busyOnes.length) {
    text = T`正在上传 ${done.length}/${fresh.length} 张`;
  } else if (failed.length) {
    text = T`有 ${failed.length} 张没传上去，点图片上的 ⟳ 再试一次`;
    cls = 'err';
  } else {
    text = T`${fresh.length} 张图都传好了`;
    cls = 'ok';
  }
  box.hidden = false;
  box.className = `photo-progress${cls ? ` ${cls}` : ''}`;
  box.innerHTML = `<div class="pp-row"><span>${esc(text)}</span><span>${failed.length && !busyOnes.length ? '' : `${cls === 'ok' ? 100 : pct}%`}</span></div>`
    + `<div class="pp-bar"><i style="width:${cls === 'ok' ? 100 : pct}%"></i></div>`;
  if (cls === 'ok') {
    progressHideTimer = setTimeout(() => {
      if (!form) return;
      form.justDone = false;
      box.classList.add('leaving');
      setTimeout(() => { if (form && !form.justDone) renderPhotoProgress(); }, 260);
    }, 1600);
  }
}

async function addPhotos(files) {
  const f = form;
  if (!f) return;
  const room = MAX_PHOTOS - f.photos.length;
  if (files.length > room) toast(T`最多 ${MAX_PHOTOS} 张图，多出来的没有加`);
  const picked = [];
  for (const file of files.slice(0, Math.max(0, room))) {
    if (!/^image\//.test(file.type || 'image/')) { toast(T`「${file.name}」不是图片`, true); continue; }
    if (file.size > MAX_FILE_MB * 1024 * 1024) { toast(T`「${file.name}」太大了，每张最多 ${MAX_FILE_MB} MB`, true); continue; }
    const p = { key: uid(), kind: 'new', status: 'processing', progress: 0, file };
    f.photos.push(p);
    picked.push(p);
  }
  if (!picked.length) return;
  f.justDone = true;
  renderPhotoSlots(); // 先把格子摆出来（转圈），马上就有反应
  for (const p of picked) {
    if (form !== f || !f.photos.includes(p)) continue; // 编辑框关了，或者这张已经删掉
    await nextFrame();
    try {
      const out = await preparePhoto(p.file);
      if (form !== f || !f.photos.includes(p)) continue;
      Object.assign(p, out, { preview: URL.createObjectURL(out.thumbBlob), status: 'queued', progress: 0 });
      delete p.file;
    } catch (e) {
      console.error(e);
      if (form === f && f.photos.includes(p)) f.photos.splice(f.photos.indexOf(p), 1);
      toast(e?.message === 'decode' ? T`这张图片浏览器打不开（可能是 HEIC 格式），请换成 JPG 或 PNG` : T`「${p.file?.name || T`图片`}」处理失败，请换一张`, true);
      if (form === f) renderPhotoSlots();
      continue;
    }
    updateSlot(p);
    renderPhotoProgress();
    pumpUploads(f);
  }
}

// 处理一张图：解码一次，做出要上传的图（长边最多 2048）和缩略图（长边 360）。
// 画布不会带上原图的任何附加信息（位置、时间等）；不重新压缩的那种，先把位置信息抹掉
async function preparePhoto(file) {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const kind = head[0] === 0xFF && head[1] === 0xD8 ? 'jpeg'
    : head[0] === 0x89 && ascii(head, 1, 3) === 'PNG' ? 'png'
      : ascii(head, 0, 3) === 'GIF' ? 'gif' : 'other';
  const img = await loadImage(file);
  try {
    const small = Math.max(img.naturalWidth, img.naturalHeight) <= PHOTO_PX;
    const base = file.name.replace(/\.[^.]*$/, '') || 'photo';
    let photo = null;
    if (kind === 'gif' && file.size <= GIF_BYTES) photo = file; // 动图原样（GIF 里本来就没有位置信息）
    else if (small && file.size <= KEEP_BYTES && (kind === 'jpeg' || kind === 'png')) photo = await scrubbed(file, kind, base);
    let big = null;
    if (!photo) {
      await nextFrame();
      big = drawScaled(img, PHOTO_PX);
      photo = await canvasBlob(big, PHOTO_QUALITY, `${base}.jpg`);
    }
    await nextFrame();
    // 缩略图从缩小过的那张再缩（分两步缩，比一下子从几千像素缩到 360 更清楚、更快）
    const small2 = drawScaled(big || img, THUMB_PX);
    const thumb = await canvasBlob(small2, 0.82);
    if (big) big.width = big.height = 0; // 早点把画布的内存还回去（iPhone 上画布内存有限）
    small2.width = small2.height = 0;
    return { photoBlob: photo, thumbBlob: thumb };
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

async function loadImage(file) {
  const img = new Image();
  img.decoding = 'async';
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(img.src);
    throw new Error('decode');
  }
  return img;
}

// 把图（img 或画布）画到一张长边最多 maxEdge 的画布上（照片的方向浏览器会自动摆正）
function drawScaled(src, maxEdge) {
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  const s = Math.min(1, maxEdge / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0b0b0b'; // 透明的 PNG 底下垫一层和图片框一样的黑
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function canvasBlob(c, quality, name = '') {
  return new Promise((res, rej) => c.toBlob((b) => {
    if (!b) return rej(new Error('encode'));
    res(name ? new File([b], name, { type: 'image/jpeg' }) : b);
  }, 'image/jpeg', quality));
}

/* ---------- 不重新压缩的图：上传前去掉照片里的位置信息 ----------
   手机拍的照片里常常写着拍摄地点（GPS 坐标），而网站上的图片谁都能下载，所以上传前先去掉：
   - JPG：把 EXIF 里 GPS 那一组清零，XMP / IPTC（也可能写着地点）的内容抹成空白。
          直接改原文件的字节，不重新压缩：像素、方向、颜色和原图完全一样，文件大小也不变。
   - PNG：去掉 EXIF 块和文字块（XMP 也存在文字块里）。
   文件结构看不懂的返回 null，交给画布重新画（画布本来就不带任何附加信息）。
   比较大的图都是用画布重新画的，用不着这一步。 */
async function scrubbed(file, kind, base) {
  const b = new Uint8Array(await file.arrayBuffer());
  if (kind === 'jpeg') return scrubJpeg(b) ? new File([b], `${base}.jpg`, { type: 'image/jpeg' }) : null;
  const png = stripPng(b);
  return png ? new File([png], `${base}.png`, { type: 'image/png' }) : null;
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
  return fromType || (file.name?.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
}

/* ---------- 上传 ----------
   用 XMLHttpRequest 直接传到 Supabase Storage（和 supabase-js 的 upload 发的是一样的请求），
   这样能知道传了多少（进度）。万一这种方式传不了（网络抖了一下、浏览器不让），就用 supabase-js 再传一次。 */
async function putFile(bucket, path, blob, onProgress, signal, retried = false) {
  try {
    await xhrPut(bucket, path, blob, onProgress, signal);
  } catch (e) {
    if (e.name === 'AbortError' || signal?.aborted) throw e;
    if (!retried && /row-level security/i.test(e.message || '') && await makeRoom()) return putFile(bucket, path, blob, onProgress, signal, true);
    if (e.status) throw e; // 服务器明确拒绝了（权限、太大、格式不对……）：换个方式也一样
    const { error } = await sb.storage.from(bucket).upload(path, blob, { contentType: blob.type || 'image/jpeg', cacheControl: '31536000', upsert: false });
    if (error && !/already exists|Duplicate/i.test(error.message || '')) throw error; // 已经存在 = 刚才其实传上去了
    onProgress(1);
  }
}

// 数据库不让传的时候，看看是不是图片空间用完了（每个人有上限，全站也有）：
// 是的话先删掉自己传了但没有标签在用的图，腾出地方了就返回 true（可以再传一次），还是满的就说清楚。
// 两个文件一起传、一起被拒绝的，只问一次
const SITE_FULL = T`网站的图片空间用完了，暂时传不了图`;
let roomCheck = null;
function makeRoom() {
  roomCheck ||= (async () => {
    let room = await must(sb.rpc('photo_room'));
    if (!room?.full) return false; // 不是空间的问题（比如已经不在这个组里了）
    const unused = await must(sb.rpc('my_unused_photos'));
    if (unused.length) {
      await must(sb.storage.from(BUCKET).remove(unused));
      room = await must(sb.rpc('photo_room'));
      if (!room?.full) return true;
    }
    throw new Error(room.full === 'site' ? SITE_FULL : T`你的图片空间用完了（最多 ${room.mb} MB），删掉一些不要的图再传`);
  })().finally(() => { roomCheck = null; });
  return roomCheck;
}

async function xhrPut(bucket, path, blob, onProgress, signal) {
  const { data } = await sb.auth.getSession(); // 过期了会自动换新的
  const token = data?.session?.access_token;
  if (!token) throw new Error(T`没有登录信息`);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${String(cfg.supabaseUrl).replace(/\/+$/, '')}/storage/v1/object/${bucket}/${path}`);
    xhr.setRequestHeader('apikey', cfg.supabaseAnonKey);
    xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total) onProgress(Math.min(1, e.loaded / e.total)); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) { onProgress(1); resolve(); return; }
      let msg = T`上传失败（${xhr.status}）`;
      try { const j = JSON.parse(xhr.responseText); msg = j.message || j.error || msg; } catch { /* 不是 JSON */ }
      const err = new Error(msg);
      err.status = xhr.status;
      reject(err);
    };
    const aborted = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
    xhr.onerror = () => reject(new Error('Failed to fetch'));
    xhr.onabort = () => reject(aborted());
    // 网络卡住不动：3 分钟后算失败（图上出现 ⟳，可以再试），不会一直卡在「等图片传完」
    xhr.timeout = 180000;
    xhr.ontimeout = () => { const e = new Error(T`上传太久没有反应，请检查网络后点 ⟳ 再试`); e.status = 408; reject(e); };
    if (signal) {
      if (signal.aborted) { reject(aborted()); return; }
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    const body = new FormData();
    body.append('cacheControl', '31536000');
    body.append('', blob);
    xhr.send(body);
  });
}

const isBusy = (p) => ['processing', 'queued', 'uploading'].includes(p.status);
const uploadsIdle = (f) => !f.photos.some(isBusy);

// 排队上传：同时最多传 UPLOADS_AT_ONCE 张
function pumpUploads(f) {
  if (form !== f) return;
  let running = f.photos.filter((p) => p.status === 'uploading').length;
  for (const p of f.photos) {
    if (running >= UPLOADS_AT_ONCE) break;
    if (p.status === 'queued') { running++; startUpload(f, p); }
  }
}

async function startUpload(f, p) {
  p.status = 'uploading';
  p.progress = 0;
  p.ctrl = new AbortController();
  const key = `${f.boardId}/${uid()}`; // 每次都用新名字（重试时不会撞上没删干净的旧文件）
  const src = `${key}.${extOf(p.photoBlob)}`;
  const thumb = `${key}.thumb.jpg`;
  const total = p.photoBlob.size + p.thumbBlob.size || 1;
  let a = 0;
  let b = 0;
  const paint = () => { updateSlot(p); renderPhotoProgress(); };
  const show = () => { p.progress = (a + b) / total; soon(paint); };
  updateSlot(p);
  renderPhotoProgress();
  try {
    await Promise.all([
      putFile(BUCKET, src, p.photoBlob, (x) => { a = x * p.photoBlob.size; show(); }, p.ctrl.signal),
      putFile(BUCKET, thumb, p.thumbBlob, (x) => { b = x * p.thumbBlob.size; show(); }, p.ctrl.signal),
    ]);
    if (p.status !== 'uploading') { removeFiles([src, thumb]); return; } // 传完之前就被删掉了
    Object.assign(p, { src, thumb, status: 'done', progress: 1 });
  } catch (e) {
    p.ctrl?.abort(); // 两个文件一起传的：一个失败了，另一个也停下
    removeFiles([src, thumb]); // 传了一半的删掉
    if (p.status !== 'uploading') return;
    console.error(e);
    p.status = 'error';
    p.error = errMsg(e);
  } finally {
    p.ctrl = null;
  }
  if (form === f) {
    f.justDone = true;
    updateSlot(p);
    renderPhotoProgress();
    pumpUploads(f);
  }
}

function removeFiles(paths) {
  const list = paths.filter(Boolean);
  if (list.length) sb.storage.from(BUCKET).remove(list).catch(() => {});
}

// 不要这张新加的图了：正在传的停下，已经传上去的删掉
function discardPhoto(p) {
  p.ctrl?.abort();
  if (p.status === 'done') removeFiles([p.src, p.thumb]);
  p.status = 'removed';
  if (p.preview) URL.revokeObjectURL(p.preview);
}
// 编辑框没保存就关了
function discardUploads(f) {
  f.photos.filter((p) => p.kind === 'new').forEach(discardPhoto);
}

function removePhoto(key) {
  const i = form.photos.findIndex((p) => p.key === key);
  if (i < 0) return;
  const [p] = form.photos.splice(i, 1);
  if (p.kind === 'old') form.removed.push({ src: p.src, thumb: p.thumb }); // 保存以后才删文件
  else discardPhoto(p);
  renderPhotoSlots();
  pumpUploads(form);
}

function retryPhoto(key) {
  const p = form.photos.find((x) => x.key === key);
  if (!p || p.status !== 'error') return;
  p.status = 'queued';
  p.progress = 0;
  form.justDone = true;
  updateSlot(p);
  renderPhotoProgress();
  pumpUploads(form);
}

// 删图片文件：如果还有别的标签在用（比如以前解绑时对方那份复制品），就留着
async function removePhotoFiles(photos) {
  for (const p of photos) {
    try {
      if (await must(sb.rpc('photo_used', { src: p.src }))) continue;
      await sb.storage.from(BUCKET).remove([p.src, p.thumb].filter(Boolean));
    } catch (e) {
      console.warn('删除图片文件失败', e);
    }
  }
}

/* ---------- 添加页：长按图片拖动排序 ----------
   手机上按住一张图约 0.3 秒，它会放大浮起来，这时拖到想要的位置，别的图自动让开；松手缩回去落到新位置。
   电脑上按住鼠标直接拖。排在第一张的是封面。 */
function onPhotoDown(e) {
  if (!form || photoDrag || form.photos.length < 2) return;
  const slot = e.target.closest('.photo-slot');
  if (!slot || e.target.closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  photoDrag = {
    slot, pid: e.pointerId, touch: e.pointerType !== 'mouse',
    x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, active: false, timer: 0,
  };
  slot.classList.add('pressing'); // 按下去先轻轻缩一点
  photoDrag.timer = setTimeout(startPhotoDrag, photoDrag.touch ? 300 : 180);
  window.addEventListener('pointermove', onPhotoMove);
  window.addEventListener('pointerup', onPhotoUp);
  window.addEventListener('pointercancel', onPhotoCancel);
}

function onPhotoMove(e) {
  const d = photoDrag;
  if (!d || e.pointerId !== d.pid) return;
  d.x = e.clientX;
  d.y = e.clientY;
  if (!d.active) {
    const dist = Math.hypot(d.x - d.x0, d.y - d.y0);
    if (!d.touch && dist > 5) startPhotoDrag();
    else if (d.touch && dist > 10) endPhotoDrag(false); // 手指一按就动：是在滑动页面，不是排序
    return;
  }
  e.preventDefault();
  movePhotoDrag();
}

function startPhotoDrag() {
  const d = photoDrag;
  if (!d || d.active || !d.slot.isConnected) return;
  d.active = true;
  d.slots = $$('#photoSlots .photo-slot');
  d.cells = d.slots.map((s) => s.getBoundingClientRect()); // 每个格子原来的位置
  d.from = d.slots.indexOf(d.slot);
  d.to = d.from;
  d.slot.classList.remove('pressing');
  d.slot.classList.add('lifted'); // 放大浮起来
  $('#photoSlots').classList.add('sorting');
  navigator.vibrate?.(10);
  movePhotoDrag();
}

function movePhotoDrag() {
  const d = photoDrag;
  d.slot.style.translate = `${d.x - d.x0}px ${d.y - d.y0}px`;
  // 手指离哪个格子的中心最近，就排到哪个位置
  let best = d.to;
  let bestDist = Infinity;
  d.cells.forEach((c, i) => {
    const dist = Math.hypot(d.x - (c.left + c.width / 2), d.y - (c.top + c.height / 2));
    if (dist < bestDist) { bestDist = dist; best = i; }
  });
  if (best !== d.to) {
    d.to = best;
    shiftPhotos();
  }
}

// 别的图滑到新顺序里自己的位置；排在第一的显示「封面」
function shiftPhotos() {
  const d = photoDrag;
  const order = d.slots.map((_, i) => i).filter((i) => i !== d.from);
  order.splice(d.to, 0, d.from);
  order.forEach((orig, pos) => {
    const s = d.slots[orig];
    s.classList.toggle('is-cover', pos === 0);
    if (orig === d.from) return;
    const a = d.cells[orig];
    const b = d.cells[pos];
    s.style.translate = `${b.left - a.left}px ${b.top - a.top}px`;
  });
}

function onPhotoUp(e) { if (photoDrag && e.pointerId === photoDrag.pid) endPhotoDrag(true); }
function onPhotoCancel(e) { if (photoDrag && e.pointerId === photoDrag.pid) endPhotoDrag(false); }

function endPhotoDrag(commit) {
  const d = photoDrag;
  photoDrag = null;
  clearTimeout(d.timer);
  window.removeEventListener('pointermove', onPhotoMove);
  window.removeEventListener('pointerup', onPhotoUp);
  window.removeEventListener('pointercancel', onPhotoCancel);
  d.slot.classList.remove('pressing');
  if (!d.active) return;
  if (!commit) { d.to = d.from; shiftPhotos(); }
  // 拖着的那张落到新位置，同时缩回原来的大小
  const a = d.cells[d.from];
  const b = d.cells[d.to];
  d.slot.classList.add('dropping');
  d.slot.classList.remove('lifted');
  d.slot.style.translate = `${b.left - a.left}px ${b.top - a.top}px`;
  const f = form;
  setTimeout(() => {
    $('#photoSlots').classList.remove('sorting');
    if (!f || form !== f) return;
    if (d.to !== d.from) {
      const [p] = f.photos.splice(d.from, 1);
      f.photos.splice(d.to, 0, p);
    }
    renderPhotoSlots();
  }, reduceMotion() ? 0 : 240);
}

function addDetailField(text = '', focus = true) {
  const wrap = document.createElement('div');
  wrap.className = 'detail-field';
  wrap.innerHTML = `<textarea rows="3" maxlength="${MAX_DETAIL}" placeholder="${T`写点什么：推荐、环境、那天发生的小事…`}"></textarea>`
    + `<button type="button" class="icon-btn" data-rm-detail aria-label="${T`删掉这条细节`}">×</button>`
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
  const f = form;
  if (!f) return;
  const el = $('#editForm');
  const name = el.elements.name.value.trim();
  if (!name) {
    toast(T`先写个名称`, true);
    el.elements.name.focus();
    return;
  }
  const details = $$('#detailFields textarea').map((t) => t.value.trim().slice(0, MAX_DETAIL)).filter(Boolean);
  const btn = $('#editSubmit');
  await busy(btn, async () => {
    try {
      // 图片还没传完：等一等（按钮上写着传到第几张）
      while (!uploadsIdle(f)) {
        const fresh = f.photos.filter((p) => p.kind === 'new');
        btn.textContent = T`等图片传完…（${fresh.filter((p) => p.status === 'done').length}/${fresh.length}）`;
        await sleep(150);
        if (form !== f) return;
      }
      const failed = f.photos.filter((p) => p.status === 'error').length;
      if (failed) {
        toast(T`有 ${failed} 张图没传上去：点图片上的 ⟳ 再试，或者删掉它`, true);
        return;
      }
      btn.textContent = T`保存中…`;
      const photos = f.photos.map((p) => ({ src: p.src, thumb: p.thumb }));
      const rows = f.id
        ? await must(sb.from('restaurants').update({ name, details, photos }).eq('id', f.id).select())
        : await must(sb.from('restaurants').insert({ board_id: f.boardId, list_id: f.listId, name, details, photos }).select());
      const row = rows?.[0];
      if (!row) throw new Error(T`这个已经被删掉了`);
      f.saved = true;
      putRow(row);
      closeSheet($('#editDialog'));
      toast(f.id ? T`已保存` : T`「${name}」放进待评区了`);
      renderAll();
      if (f.removed.length) removePhotoFiles(f.removed);
      if (!f.id) {
        $('#pool').scrollIntoView({ behavior: 'smooth', block: 'center' });
        animateIn([$(`#pool .chip[data-id="${CSS.escape(row.id)}"]`)], { y: 0, scale: 0.6, duration: 460 });
      }
    } finally {
      btn.textContent = T`完成`;
    }
  });
}

/* ---------- 受限和封禁 ----------
   网站主人在管理页面里处罚的。受限 = 完全只能看：下面这些按钮变淡，点了只提示一句（数据库也会拦）；封禁 = 登录不了 */
const WRITE_ACTS = ['add', 'group-new', 'list-add', 'list-rename', 'list-delete', 'avatar', 'rename', 'report',
  'comment', 'comment-reply', 'comment-edit', 'comment-delete', 'cm-edit', 'cm-delete-one', 'cm-delete',
  'fr-add', 'fr-requests', 'fr-accept', 'fr-decline', 'fr-cancel', 'fr-remark', 'fr-remove', 'inv-accept', 'inv-decline',
  'grp-invite', 'inv-send', 'inv-cancel', 'grp-vis', 'kick', 'grp-leave', 'grp-delete', 'shrink-start'];
const WRITES = [...WRITE_ACTS.map((a) => `[data-act="${a}"]`), '#friendAddForm', '#groupAddForm', '#groupNameForm', '#listAddForm'].join();
const OPEN_FORMS = ['authForm', 'passwordForm', 'feedbackForm']; // 受限了也能用的
const readOnly = () => !!state.limited[state.me?.id]?.includes('limit');
const limitText = (id) => { // 只写一个：封禁了的（不管有没有受限）写「封禁」
  const kinds = state.limited[id] || [];
  return kinds.includes('ban') ? T`封禁` : kinds.length ? T`受限` : '';
};
const limitHtml = (id) => (limitText(id) ? `<button type="button" class="owner-limited" data-limited="${esc(id)}">${limitText(id)}</button>` : '');

// 点红色的「受限」「封禁」：说明是怎么回事
function explainLimit(id) {
  toast(id === state.me?.id ? T`你的账号由于违反规则已被限制，只能看，有问题可以在「设置 → 反馈」里说`
    : state.limited[id]?.includes('ban') ? T`该用户由于违反规则已被封禁` : T`该用户由于违反规则已被限制`, true);
}

function stopWrites(e) {
  if (!readOnly()) return;
  if (e.type === 'submit' ? OPEN_FORMS.includes(e.target.id) : !e.target.closest(WRITES)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  explainLimit(state.me.id);
}

/* ---------- 编辑模式（拖动排序） ---------- */
async function enterEdit() {
  if (!canEdit() || editing) return;
  closeAllSheets();
  closeMenus();
  await refreshRestaurants().catch((e) => console.warn(e)); // 先拿最新的待评区（别的组员可能刚加了）
  if (!canEdit()) return;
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
    // 几个人同时在排：先保存的算数，别人已经排好的不会被盖掉
    toast(n < items.length ? T`保存了 ${n} 个。另外 ${items.length - n} 个刚被别人先排好或者删掉了，以先保存的为准` : T`排好了 ${n} 个`);
    await refreshRestaurants();
    animateBoard();
  });
}

function cancelEdit() {
  if (placedCount() && !confirm(T`刚才排的都不保存了？`)) return;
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
    renderBoard(true); // 虚线空位、藏起来的提示都还原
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
  $('#authTitle').textContent = mode === 'signup' ? T`注册` : T`登录`;
  $('#authSubmit').textContent = mode === 'signup' ? T`注册` : T`登录`;
  f.elements.password.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  f.elements.password2.value = '';
  $('#authMsg').textContent = '';
  setFieldMsg('username', '');
  setFieldMsg('password2', '');
  setFieldMsg('invite', '');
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
  if (!USERNAME_RE.test(u)) return setFieldMsg('username', T`只能用英文字母和数字，3–20 位`, 'err');
  setFieldMsg('username', T`检查中…`);
  const seq = ++nameSeq;
  nameTimer = setTimeout(async () => {
    try {
      const taken = await usernameTaken(u);
      if (seq !== nameSeq) return;
      setFieldMsg('username', taken ? T`这个用户名已经有人用了，换一个吧` : T`可以用`, taken ? 'err' : 'ok');
    } catch {
      if (seq === nameSeq) setFieldMsg('username', '');
    }
  }, 400);
}

async function usernameTaken(u) {
  return must(sb.rpc('username_taken', { user_name: u }));
}

// 邀请码能不能用（大小写、横线、空格都不影响）
const inviteOk = (invite) => must(sb.rpc('invite_ok', { invite }));

function checkPasswordMatch() {
  const f = $('#authForm');
  if (authMode !== 'signup' || !f.elements.password2.value) return setFieldMsg('password2', '');
  const same = f.elements.password.value === f.elements.password2.value;
  setFieldMsg('password2', same ? T`两次输入一致` : T`两次输入的密码不一样`, same ? 'ok' : 'err');
}

async function submitAuth(e) {
  e.preventDefault();
  const f = $('#authForm');
  const username = f.elements.username.value.trim().toLowerCase();
  const password = f.elements.password.value;
  const invite = f.elements.invite.value.trim();
  const msg = $('#authMsg');
  msg.textContent = '';
  msg.classList.add('err');
  if (!USERNAME_RE.test(username)) { msg.textContent = T`用户名只能用英文字母和数字，3–20 位`; return; }
  if (password.length < 6) { msg.textContent = T`密码至少 6 位`; return; }
  if (authMode === 'signup' && password !== f.elements.password2.value) { msg.textContent = T`两次输入的密码不一样`; return; }
  if (authMode === 'signup' && !invite) { setFieldMsg('invite', T`邀请码无效`, 'err'); f.elements.invite.focus(); return; }
  setFieldMsg('invite', '');
  await busy($('#authSubmit'), async () => {
    try {
      if (authMode === 'signup') {
        const badInvite = () => setFieldMsg('invite', T`邀请码无效`, 'err');
        const [taken, valid] = await Promise.all([usernameTaken(username), inviteOk(invite)]);
        if (taken) setFieldMsg('username', T`这个用户名已经有人用了，换一个吧`, 'err');
        if (!valid) badInvite();
        if (taken || !valid) return;
        // 邀请码由数据库再检查一次（handle_new_user），网页上这一步只是为了说清楚哪里不对
        const { data, error } = await sb.auth.signUp({ email: emailOf(username), password, options: { data: { username, invite } } });
        if (error) {
          // 数据库拒绝时 Supabase 不说原因：刚好被别人用完了最后一次的话，说邀请码的事，不要说成用户名重复
          if (/Database error/i.test(error.message || '') && !(await inviteOk(invite))) { badInvite(); return; }
          throw error;
        }
        if (!data.session) { msg.textContent = T`注册成功，但还登不进去：请在 Supabase 里关掉 Confirm email`; return; }
        toast(T`注册成功，欢迎 ${username}`);
      } else {
        await must(sb.auth.signInWithPassword({ email: emailOf(username), password }));
        toast(T`欢迎回来，${username}`);
      }
      f.reset();
      closeSheet($('#authDialog'));
    } catch (err) {
      msg.textContent = errMsg(err);
    }
  });
}

/* ---------- 账户（点右上角的自己）：头像、昵称、统计、我的好友链接 ---------- */
function openAccount() {
  if (!state.me) return openAuth('login');
  closeAllSheets();
  renaming = false;
  renderAccount();
  openSheet($('#accountDialog'));
}

const CAMERA_ICON = '<svg viewBox="0 0 16 16"><path d="M2.5 5.5h2.2l1.1-1.7h4.4l1.1 1.7h2.2v7h-11z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><circle cx="8" cy="8.9" r="2.1" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';

// 某个人的统计：在 rows 里，TA 添加了几个（有好几份榜单、好几个组的话分开写：parts）、排了几个
function statsHtml(rows, p, { parts = [], rankedLabel = T`TA 排过的`, totalLabel = T`一共添加过的` } = {}) {
  const added = rows.filter((r) => r.created_by === p.id);
  const perPart = parts.length > 1
    ? parts.map((x) => `<span>${esc(x.name)}</span><b>${added.filter((r) => r.list_id === x.id || r.board_id === x.id).length}</b>`).join('')
    : '';
  const ranked = rows.filter((r) => r.ranked_by === p.id).length;
  return `<div class="acct-stats">
      <div class="big">${added.length}</div>
      <div class="muted small">${esc(totalLabel)}</div>
      <div class="rows">${perPart}<span>${esc(rankedLabel)}</span><b>${ranked}</b></div>
    </div>`;
}

function renderAccount() {
  const me = state.me;
  const typed = $('#renameForm')?.elements.nick.value; // 正在改昵称时重新画，别把已经打的字弄丢
  const nameRow = renaming
    ? `<form class="rename" id="renameForm" novalidate>
        <input name="nick" maxlength="${MAX_NICK}" value="${esc(typed ?? me.nickname ?? '')}" placeholder="${esc(me.username)}"
          aria-label="${T`昵称`}" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="primary small-btn" id="renameSubmit">${T`保存`}</button>
        <button type="button" class="ghost small-btn" data-act="rename-cancel">${T`取消`}</button>
      </form>`
    : `<div class="acct-name"><h2 id="accountName">${esc(displayName(me))}</h2>${limitHtml(me.id)}
        <button type="button" class="link small" data-act="rename">${T`改名`}</button></div>`;
  $('#accountBody').innerHTML = `
    <div class="sheet-head">
      <div class="acct-head">
        <button type="button" class="avatar-btn" data-act="avatar" aria-label="${T`换头像`}" title="${T`换头像`}">
          ${avatarHtml(me, 'ava-lg')}<span class="avatar-cam" aria-hidden="true">${CAMERA_ICON}</span>
        </button>
        <div class="acct-names">
          ${nameRow}
          <p class="muted small">${T`用户名 ${esc(me.username)}`}</p>
        </div>
      </div>
      <button type="button" class="icon-btn" data-close aria-label="${T`关闭`}">×</button>
    </div>
    ${statsHtml(state.myRestaurants, me, { parts: myBoards(), rankedLabel: T`我排过的` })}
    <div class="acct-link">
      <div class="acct-link-main">
        <p class="muted small">${T`我的好友链接（到此一游Oo）`}</p>
        <p class="url" id="myLink">${esc(myLink())}</p>
      </div>
      <button type="button" class="ghost small-btn" data-act="copylink">${T`复制`}</button>
    </div>
    <button type="button" class="ghost block" data-go-user="${esc(me.id)}">${T`我的主页`}</button>
    <p class="acct-foot">${T`${friends().length} 位好友`} · ${T`${myBoards().length} 个组`}</p>`;
}

/* ---------- 组员的统计：点组名旁边的头像，看 TA 在这个组里的统计 ---------- */
function openProfile(id) {
  if (!profileOf(id)) return;
  closeAllSheets();
  profileId = id;
  renderProfile();
  openSheet($('#profileDialog'));
}

// 卡片上写着是不是好友；还不是的可以直接加（对方关闭了好友申请的话不行）
function addFriendHtml(p) {
  if (p.id === state.me?.id) return '';
  const note = (text) => `<p class="acct-add muted small">${text}</p>`;
  const button = (act, label) => `<button type="button" class="primary block acct-add" data-act="${act}" data-id="${esc(p.id)}">${label}</button>`;
  if (friendIds().includes(p.id)) return note(T`已添加`);
  if (askedMe(p.id)) return button('fr-accept', T`同意好友申请`);
  if (outgoing().some((r) => r.to_user === p.id)) return note(T`已发送好友申请`);
  return p.accept_requests ? button('fr-add', T`加为好友`) : note(T`${esc(displayName(p))} 关闭了好友申请`);
}

function renderProfile() {
  const p = profileOf(profileId);
  if (!p || !boardOf()) { closeSheet($('#profileDialog')); return; }
  const mine = p.id === state.me?.id;
  const member = membersOf().some((m) => m.id === p.id);
  const role = boardOf().leader_id === p.id ? T`组长` : !member ? T`不是组员` : LANG === 'en' ? 'Member' : '成员';
  // 只是来留言的人：没有标签可以统计，写 TA 在这里留了几条言
  const used = member || state.restaurants.some((r) => r.created_by === p.id || r.ranked_by === p.id);
  $('#profileBody').innerHTML = `
    <div class="sheet-head">
      <div class="acct-head">
        <button type="button" class="avatar-btn view" data-act="avatar-view" data-id="${esc(p.id)}" aria-label="${T`查看大图`}" title="${T`查看大图`}">${avatarHtml(p, 'ava-lg')}</button>
        <div class="acct-names">
          <div class="acct-name"><h2 id="profileName">${esc(displayName(p))}</h2>${limitHtml(p.id)}</div>
          <p class="muted small">${T`用户名 ${esc(p.username)}`}</p>
        </div>
      </div>
      <button type="button" class="icon-btn" data-close aria-label="${T`关闭`}">×</button>
    </div>
    ${used ? statsHtml(state.restaurants, p, {
    parts: listsOf(state.boardId),
    totalLabel: T`在「${boardOf().name}」里添加过的`,
  }) : `<div class="acct-stats"><div class="big">${state.comments.filter((c) => c.author_id === p.id).length}</div>
      <div class="muted small">${T`在「${esc(boardOf().name)}」里的留言`}</div></div>`}
    ${mine || friendIds().includes(p.id) ? `<button type="button" class="ghost block" data-go-user="${esc(p.id)}">${T`浏览主页`}</button>` : ''}
    ${addFriendHtml(p)}
    <p class="acct-foot">${role}${mine ? '' : ` · <button type="button" class="link" data-act="report" data-id="${esc(p.id)}">${T`举报`}</button>`}</p>`;
}

/* ---------- 举报 ----------
   举报一个人（在 TA 的卡片上）、一条留言（长按那条留言）或者一个标签（细节最下面）。
   留言和标签，数据库会记下当时的文字。和反馈放在一起（send_feedback 的 about / comment_id / item_id），只有网站主人在管理页面里看得到，对方不知道 */
function openReport(id, { comment = null, item = null } = {}) {
  const p = profileOf(id);
  if (!p) return;
  const said = state.comments.find((c) => c.id === comment);
  const r = byId(item);
  if (comment && !said) { toast(T`评论已消失`, true); return; }
  if (item && !r) { toast(T`这个标签已经不在了`, true); return; }
  if (report.id !== id || report.comment !== comment || report.item !== item) report = { ...noReport(), id, comment, item };
  const who = esc(displayName(p));
  const title = said ? T`举报 ${who} 的留言` : r ? T`举报 ${who} 添加的标签` : T`举报 ${who}`;
  const quote = said ? said.body : r ? r.name : '';
  $('#reportBody').innerHTML = `
    <div class="sheet-head"><h2 id="reportTitle">${title}</h2>
      <button type="button" class="icon-btn" data-close aria-label="${T`关闭`}">×</button></div>
    ${quote ? `<blockquote class="c-quote">${esc(quote)}</blockquote>` : ''}
    <form class="c-form" id="reportForm" novalidate>
      <textarea name="body" rows="5" maxlength="${MAX_FEEDBACK}" placeholder="${T`发生了什么？比如违法内容、骚扰、广告`}" aria-label="${T`举报的原因`}">${esc(report.text)}</textarea>
      <div class="c-form-foot">
        <span class="count">${report.text.length}/${MAX_FEEDBACK}</span>
        <button type="submit" class="primary small-btn" id="reportSubmit">${T`提交`}</button>
      </div>
    </form>
    <p class="set-note">${T`只有开发者看得到内容和举报人，不会告诉别人`}</p>`;
  openSheet($('#reportDialog'));
}

async function sendReport(e) {
  e.preventDefault();
  const what = report.text.trim();
  if (!what) { toast(T`先写点什么`, true); return; }
  await busy($('#reportSubmit'), async () => {
    await must(sb.rpc('send_feedback', { what, app_version: APP_VERSION, about: report.id, comment_id: report.comment, item_id: report.item }));
    report = noReport();
    closeSheet($('#reportDialog'));
    toast(T`收到了，谢谢你的举报`);
  });
}

// 点卡片上的头像看大图；没换过头像的，就把名字的第一个字放大
function openAvatar(id) {
  const p = profileOf(id);
  if (!p) return;
  $('#viewerBody').innerHTML = `<div class="viewer-ava" data-close>${avatarHtml(p, `ava-xl${p.avatar ? ' full' : ''}`)}</div>`
    + `<button type="button" class="icon-btn viewer-close" data-close aria-label="${T`关闭大图`}">×</button>`;
  openSheet($('#photoViewer'));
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
    toast(nick ? T`昵称改好了` : T`昵称清空了，会显示用户名`);
    await loadAll();
  });
}

/* ---------- 头像：点账户里的头像换一张 ---------- */
// 从图片正中间裁一个正方形，缩成 size×size 的 JPG（画布不会带上原图的位置等附加信息）
async function squareJpeg(file, size, quality) {
  const img = await loadImage(file);
  try {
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
    return await canvasBlob(c, quality);
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

async function changeAvatar(file) {
  const me = state.me;
  if (!me || !file) return;
  if (!/^image\//.test(file.type || 'image/')) { toast(T`这不是图片`, true); return; }
  const btn = $('#accountBody [data-act="avatar"]') || $('#authBtn');
  await busy(btn, async () => {
    let blob;
    try {
      blob = await squareJpeg(file, AVATAR_PX, 0.88);
    } catch {
      throw new Error(T`这张图片浏览器打不开（可能是 HEIC 格式），请换成 JPG 或 PNG`);
    }
    const path = `${me.id}/${uid()}.jpg`;
    const bucket = sb.storage.from(AVATAR_BUCKET);
    // 每人最多留 5 张头像：先删掉以前没删干净的旧头像（现在用的这张等换好了再删）
    const { data: olds } = await bucket.list(me.id);
    const junk = (olds || []).map((o) => `${me.id}/${o.name}`).filter((x) => x !== me.avatar);
    if (junk.length) await bucket.remove(junk);
    const up = await bucket.upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false });
    if (up.error) {
      const why = up.error.message || '';
      if (/Bucket not found/i.test(why)) throw new Error(FRIENDS_HINT);
      // 数据库不让传：多半是全站的空间满了，说清楚
      if (/row-level security/i.test(why) && (await must(sb.rpc('photo_room')))?.full === 'site') throw new Error(SITE_FULL);
      throw up.error;
    }
    try {
      await must(sb.from('profiles').update({ avatar: path }).eq('id', me.id));
    } catch (e) {
      await bucket.remove([path]);
      throw e;
    }
    if (me.avatar) bucket.remove([me.avatar]); // 旧头像不要了
    toast(T`头像换好了`);
    await loadAll();
  });
}

// 复制「我的好友链接」。有些 App 里的浏览器不让网页直接复制，那就把链接选中，让人自己长按复制
async function copyLink() {
  if (!state.me) return;
  try {
    await navigator.clipboard.writeText(myLink());
    return toast(T`链接复制好了，发给朋友吧`);
  } catch { /* 换个办法 */ }
  const range = document.createRange();
  range.selectNodeContents($('#myLink'));
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* 不支持 */ }
  toast(copied ? T`链接复制好了，发给朋友吧` : T`没能自动复制，链接已经选中，长按复制一下`, !copied);
}

/* ---------- 改密码（设置里点开） ---------- */
function openPassword() {
  if (!state.me) return openAuth('login');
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
  el.textContent = typed ? (same ? T`两次输入一致` : T`两次输入的新密码不一样`) : '';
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
  if (!current) { msg.textContent = T`先输入现在的密码`; return; }
  if (next.length < 6) { msg.textContent = T`新密码至少 6 位`; return; }
  if (next !== f.elements.next2.value) { msg.textContent = T`两次输入的新密码不一样`; return; }
  if (next === current) { msg.textContent = T`新密码和现在的一样`; return; }
  await busy($('#pwSubmit'), async () => {
    try {
      if (!state.user) { closeSheet($('#passwordDialog')); return openAuth('login'); }
      // 先用现在的密码登录一次：确认是本人，也满足 Supabase「刚登录过才能改密码」的设置
      const { error } = await sb.auth.signInWithPassword({ email: state.user.email, password: current });
      if (error) { msg.textContent = /Invalid login credentials/i.test(error.message) ? T`现在的密码不对` : errMsg(error); return; }
      await must(sb.auth.updateUser({ password: next }));
      f.reset();
      closeSheet($('#passwordDialog'));
      toast(T`密码改好了，下次用新密码登录`);
    } catch (err) {
      msg.textContent = errMsg(err);
    }
  });
}

/* ---------- 设置（右下角）：语言、好友、组、管理评论、改密码、导出备份、退出登录 ----------
   一个弹窗里分好几页：main 是目录，点一下滑进下一页，‹ 返回。
   没登录的访客也能打开，只有语言和登录 */
function openSettings(view = 'main') {
  closeMenus();
  settingsView = view;
  listEditing = null;
  addErr = '';
  renderSettings();
  openSheet($('#settingsDialog'));
  $('#settingsDialog').scrollTop = 0;
  loadMyComments(); // 在后台拿自己写过的评论（目录上显示条数）
}

const viewDepth = (view) => ({ main: 0, group: 2, invite: 3 }[view] ?? 1);
function setSettingsView(view) {
  const back = viewDepth(view) < viewDepth(settingsView);
  settingsView = view;
  kicking = null;
  listEditing = null;
  openFriend = null;
  remarkOf = null;
  addErr = '';
  if (settingsData) { settingsData.editingId = null; }
  renderSettings();
  $('#settingsDialog').scrollTop = 0;
  animateIn([$('#settingsBody')], { x: back ? -24 : 24, y: 0, duration: 300 });
}

function renderSettings() {
  const body = $('#settingsBody');
  if (!state.me) { body.classList.remove('fit'); body.innerHTML = settingsGuestHtml(); return; }
  // 正在打字的时候重新画，别把字弄丢
  const typedList = $('#listRenameForm')?.elements.name.value;
  if (listEditing && typedList != null) listEditing.text = typedList;
  const typed = new Map($$('[data-keep]', body).map((el) => [el.dataset.keep, el.value]));
  const focused = document.activeElement?.dataset?.keep;
  const scrolled = $('.set-scroll', body)?.scrollTop || 0;
  closeFriendMenu();
  if (['group', 'invite'].includes(settingsView) && !(isMemberOf(settingsGroup) && boardOf(settingsGroup))) settingsView = 'groups'; // 退出、解散了
  if (settingsView === 'invite' && !isLeader(settingsGroup)) settingsView = 'group';
  const typedCm = $('#cmEditForm')?.elements.body.value;
  if (settingsData?.editingId && typedCm != null) settingsData.editText = typedCm;
  body.classList.toggle('fit', settingsView === 'friends');
  if (settingsView === 'friends') body.innerHTML = settingsFriendsHtml();
  else if (settingsView === 'groups') body.innerHTML = settingsGroupsHtml();
  else if (settingsView === 'group') body.innerHTML = settingsGroupHtml();
  else if (settingsView === 'invite') body.innerHTML = settingsInviteHtml();
  else if (settingsView === 'comments') body.innerHTML = settingsCommentsHtml();
  else if (settingsView === 'photos') body.innerHTML = settingsPhotosHtml();
  else if (settingsView === 'backup') body.innerHTML = settingsBackupHtml();
  else if (settingsView === 'feedback') body.innerHTML = settingsFeedbackHtml();
  else body.innerHTML = settingsMainHtml();
  $$('[data-keep]', body).forEach((el) => {
    if (!typed.has(el.dataset.keep)) return;
    el.value = typed.get(el.dataset.keep);
    if (el.dataset.keep === focused) el.focus({ preventScroll: true });
  });
  filterInvite();
  if (scrolled && $('.set-scroll', body)) $('.set-scroll', body).scrollTop = scrolled;
}

// back = 左上角「‹」回到哪一页；false = 没有
function settingsHead(title, back = 'main') {
  return `<div class="sheet-head set-head">
      ${back ? `<button type="button" class="back-btn" data-act="set-back" data-view="${back}">${BACK_ICON}<span>${{ groups: T`我的组`, group: T`管理` }[back] || T`设置`}</span></button>` : ''}
      <h2 id="settingsTitle">${esc(title)}</h2>
      <button type="button" class="icon-btn" data-close aria-label="${T`关闭`}">×</button>
    </div>`;
}

// 换语言那一行：两个选项各用自己的语言写，选错了也认得出来
function langRowHtml() {
  const option = (lang, code, name) => `<button type="button" role="radio" aria-checked="${LANG === lang}" data-act="lang" data-lang="${lang}" lang="${code}">${name}</button>`;
  return `<div class="set-list">
      <div class="set-row static"><span class="set-name">${T`语言`}</span>
        <div class="seg" role="radiogroup" aria-label="${T`语言`}">${option('zh', 'zh-CN', '中文')}${option('en', 'en', 'English')}</div></div>
    </div>`;
}

function settingsGuestHtml() {
  return `${settingsHead(T`设置`, false)}
    ${langRowHtml()}
    <p class="set-group">${T`账户`}</p>
    <div class="set-list">
      <button type="button" class="set-row" data-act="login"><span class="set-name">${ALLOW_SIGNUP ? T`登录 / 注册` : T`登录`}</span>${CHEVRON}</button>
    </div>
    <p class="set-note">${T`登录后，这里还可以加好友、管理组和评论、改密码、导出备份。`}</p>`;
}

function settingsMainHtml() {
  const me = state.me;
  const badge = (k) => (k ? `<span class="badge">${k}</span>` : '');
  const n = settingsData && !settingsData.loading && !settingsData.error ? T`${settingsData.mine.length} 条` : '';
  return `${settingsHead(T`设置`, false)}
    ${langRowHtml()}
    <p class="set-group">${T`好友和组`}</p>
    <div class="set-list">
      <button type="button" class="set-row" data-act="set-friends"><span class="set-name">${T`好友`}</span>${badge(incoming().length)}`
      + `<span class="set-val">${T`${friends().length} 位好友`}</span>${CHEVRON}</button>
      <button type="button" class="set-row" data-act="set-groups"><span class="set-name">${T`我的组`}</span>${badge(myInvites().length)}`
      + `<span class="set-val">${T`${myBoards().length} 个组`}</span>${CHEVRON}</button>
      ${onOffRow('fr-requests', me.accept_requests, T`好友申请`)}
    </div>
    ${me.accept_requests ? '' : `<p class="set-note">${T`别人搜不到你的用户名，同组的人也不能加你为好友。已经是好友的不受影响。`}</p>`}
    <p class="set-group">${T`管理`}</p>
    <div class="set-list">
      <button type="button" class="set-row" data-act="set-comments"><span class="set-name">${T`管理评论`}</span><span class="set-val">${n}</span>${CHEVRON}</button>
    </div>
    <p class="set-group">${T`图片`}</p>
    <div class="set-list">
      <button type="button" class="set-row" data-act="set-photos"><span class="set-name">${T`压缩以前的大图`}</span><span class="set-val">${esc(shrinkSummary())}</span>${CHEVRON}</button>
    </div>
    <p class="set-group">${T`帮助`}</p>
    <div class="set-list">
      <button type="button" class="set-row" data-act="set-feedback"><span class="set-name">${T`反馈`}</span><span class="set-val">${T`提建议、说问题`}</span>${CHEVRON}</button>
    </div>
    <p class="set-group">${T`账户`}</p>
    <div class="set-list">
      <button type="button" class="set-row" data-act="password"><span class="set-name">${T`改密码`}</span>${CHEVRON}</button>
      <button type="button" class="set-row" data-act="set-backup"><span class="set-name">${T`导出备份`}</span><span class="set-val">${T`文字资料，或连图片一起打包`}</span>${CHEVRON}</button>
      <button type="button" class="set-row danger-row" data-act="logout"><span class="set-name">${T`退出登录`}</span></button>
    </div>
    <p class="set-foot">${T`登录的账号：${esc(me.username)}`}</p>`;
}

/* ---------- 设置 → 反馈 ----------
   谁都能写。收到的只有网站主人看得到：TA 会收到消息，点了去管理页面（admin.html）看和删 */
const MAX_FEEDBACK = 500;
// 写反馈的人：不一定是主人的好友，看不到资料的话用一起拿来的名字
const feedbackFrom = (f) => profileOf(f.user_id) || { id: f.user_id, username: f.username, nickname: f.nickname };
const reportedIn = (f) => profileOf(f.about) || { id: f.about, username: f.about_username, nickname: f.about_nickname };

function settingsFeedbackHtml() {
  return `${settingsHead(T`反馈`)}
    <form class="c-form" id="feedbackForm" novalidate>
      <textarea name="body" rows="5" maxlength="${MAX_FEEDBACK}" data-keep="feedback" placeholder="${T`BUG、显示错误、拓展功能建议等`}" aria-label="${T`反馈`}">${esc(feedbackDraft)}</textarea>
      <div class="c-form-foot">
        <span class="count">${feedbackDraft.length}/${MAX_FEEDBACK}</span>
        <button type="submit" class="primary small-btn" id="feedbackSubmit">${T`发送`}</button>
      </div>
    </form>
    <p class="set-note">${T`将网页问题或建议提供给开发者`}</p>`;
}

async function sendFeedback(e) {
  e.preventDefault();
  const body = feedbackDraft.trim();
  if (!body) { toast(T`先写点什么`, true); return; }
  await busy($('#feedbackSubmit'), async () => {
    await must(sb.rpc('send_feedback', { what: body, app_version: APP_VERSION }));
    feedbackDraft = '';
    const box = $('#feedbackForm')?.elements.body;
    if (box) { box.value = ''; $('#feedbackForm .count').textContent = `0/${MAX_FEEDBACK}`; }
    toast(T`收到了，谢谢你的反馈`);
  });
}

/* ---------- 设置 → 好友 ----------
   用用户名发好友申请，对方同意以后才是好友；一个人删除，两边都没有了 */
// 名字后面放不下用户名的话，用户名整个不显示（样式里做的）
const personHtml = (p, tag = '') => `<span class="set-who">${avatarHtml(p, 'ava-xs')}<span class="who-text"><span class="who-name">${esc(displayName(p))}</span>`
  + `<span class="muted small who-id">${p ? `@${esc(p.username)}` : ''}</span></span>${tag ? `<span class="who-tag">${tag}</span>` : ''}</span>`;
const rowHtml = (who, buttons = '') => `<div class="set-row static">${who}${buttons}</div>`;
const actBtn = (act, id, label, kind = 'ghost') => `<button type="button" class="${kind} small-btn" data-act="${act}" data-id="${esc(id)}">${label}</button>`;

let openFriend = null; // 展开了谁的组
let remarkOf = null; // 正在给谁写备注

// 加好友找不到人、加了自己：在输入框下面用红框提示，中文随机说一句
const NO_SUCH_USER = ['锟斤拷', '异次元用户？', '打错了吧你', '复制>手打>瞎打'];
const THATS_YOU = ['找不到另一个自己', '我', '你和自己还没成为朋友吗？', '你迷失自我了吗？'];
let addErr = ''; // 现在显示的那一句
function addErrOf(e) {
  const lines = /^找不到这个用户名/.test(e.message) ? NO_SUCH_USER : /^不能加自己/.test(e.message) ? THATS_YOU : null;
  if (!lines) return '';
  return LANG === 'en' ? errMsg(e) : pick(lines.filter((x) => x !== addErr)); // 不连着说同一句
}
function showAddErr(text) {
  addErr = text;
  const box = $('#friendAddErr');
  if (!box) return;
  box.textContent = text;
  box.hidden = !text;
}

// 一个好友：点头像和名字去 TA 的主页，点「N 个组」展开 TA 的组，三个点里是备注和删除
function friendHtml(p) {
  const open = openFriend === p.id;
  const theirs = groupsOf(p.id);
  const name = esc(displayName(p));
  const count = T`${theirs.length} 个组`;
  const row = `<div class="set-row static"><button type="button" class="who-btn" data-go-user="${esc(p.id)}" title="${T`去看 ${name} 的主页`}">${personHtml(p)}</button>`
    + `<button type="button" class="fr-open" data-act="fr-open" data-id="${esc(p.id)}" aria-expanded="${open}" aria-label="${T`${name} 的组`} · ${count}">${count}${CARET_ICON}</button>`
    + `<button type="button" class="icon-btn row-btn" data-act="fr-more" data-id="${esc(p.id)}" aria-haspopup="menu" aria-label="${T`更多`}">${DOTS_ICON}</button></div>`;
  const form = remarkOf === p.id ? `<form class="set-row set-edit" id="remarkForm" data-id="${esc(p.id)}" novalidate>
        <input name="name" data-keep="remark-${esc(p.id)}" maxlength="${MAX_NICK}" value="${esc(state.remarks.get(p.id) || '')}" placeholder="${esc(ownName(p))}" aria-label="${T`备注`}" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="primary small-btn" id="remarkSubmit">${T`保存`}</button>
        <button type="button" class="ghost small-btn" data-act="fr-remark-cancel">${T`取消`}</button>
      </form>` : '';
  if (!open) return row + form;
  const groups = theirs.map((b) => `<button type="button" class="set-row" data-go-board="${esc(b.id)}">
        ${starHtml(b)}<span class="set-name">${esc(b.name)}</span>${b.closed ? LOCK_ICON : ''}
        <span class="set-val">${isMemberOf(b.id) ? `${T`已加入`} · ` : ''}${b.leader_id === p.id ? T`组长` : T`组员`} · ${T`${membersOf(b.id).length} 人`}</span>${CHEVRON}</button>`);
  return `${row}${form}<div class="fr-groups">${groups.join('') || `<p class="fr-none">${T`空`}</p>`}</div>`;
}

function toggleFriend(id) {
  openFriend = openFriend === id ? null : id;
  renderSettings();
  $(`.fr-open[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  $('.fr-groups')?.scrollIntoView({ block: 'nearest' });
}

// 三个点的菜单：放在弹窗里、按钮下面（下面放不下就放上面），不会被列表的滚动区域挡住
function openFriendMenu(btn) {
  const again = $('#friendMenu')?.dataset.id === btn.dataset.id;
  closeFriendMenu();
  if (again) return;
  const { id } = btn.dataset;
  const dlg = $('#settingsDialog');
  const menu = document.createElement('div');
  menu.id = 'friendMenu';
  menu.className = 'menu';
  menu.dataset.id = id;
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `<button type="button" role="menuitem" data-act="fr-remark" data-id="${esc(id)}">${state.remarks.has(id) ? T`修改备注` : T`添加备注`}</button>
    <button type="button" role="menuitem" class="danger-text" data-act="fr-remove" data-id="${esc(id)}">${T`删除`}</button>`;
  dlg.append(menu);
  const b = btn.getBoundingClientRect();
  const d = dlg.getBoundingClientRect();
  const up = b.bottom + 4 + menu.offsetHeight > d.bottom - 8;
  menu.classList.toggle('up', up);
  menu.style.top = `${dlg.scrollTop + (up ? b.top - 4 - menu.offsetHeight : b.bottom + 4) - d.top}px`;
  menu.style.right = `${d.right - b.right}px`;
}
const closeFriendMenu = () => $('#friendMenu')?.remove();

function startRemark(id) {
  remarkOf = id;
  renderSettings();
  const input = $('#remarkForm input');
  input.focus({ preventScroll: true });
  input.select();
  input.form.scrollIntoView({ block: 'nearest' });
}

// 备注清空再保存 = 变回 TA 原来的名字
async function saveRemark(e) {
  e.preventDefault();
  const { id } = e.target.dataset;
  const remark = cleanName(e.target.elements.name.value);
  await act1($('#remarkSubmit'), async () => {
    await must(sb.rpc('set_remark', { friend: id, new_remark: remark }));
    remarkOf = null;
  }, remark ? T`备注改好了` : T`备注清除了`);
}

function settingsFriendsHtml() {
  const section = (title, rows) => (rows.length ? `<p class="set-group">${title}</p><div class="set-list">${rows.join('')}</div>` : '');
  const list = friends();
  return `${settingsHead(T`好友`)}
    <form class="set-add" id="friendAddForm" novalidate>
      <input name="name" data-keep="friend" maxlength="20" placeholder="${T`对方的用户名`}" aria-label="${T`对方的用户名`}" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="send">
      <button type="submit" class="primary small-btn" id="friendAddSubmit">${T`发送申请`}</button>
    </form>
    <p class="add-err" id="friendAddErr" role="alert"${addErr ? '' : ' hidden'}>${esc(addErr)}</p>
    <p class="set-note">${T`我的用户名：${esc(state.me.username)}`}</p>
    <div class="set-scroll">${section(T`想加你为好友`, incoming().map((r) => rowHtml(personHtml(profileOf(r.from_user)),
    actBtn('fr-accept', r.from_user, T`同意`, 'primary') + actBtn('fr-decline', r.from_user, T`拒绝`))))}
    ${section(T`等对方同意`, outgoing().map((r) => rowHtml(personHtml(profileOf(r.to_user)), actBtn('fr-cancel', r.to_user, T`撤回`))))}
    ${section(T`我的好友 · ${list.length}`, list.map(friendHtml))}
    ${list.length ? '' : `<p class="empty-note">${T`还没有好友`}</p>`}</div>`;
}

async function sendFriendRequest(e) {
  e.preventDefault();
  const input = e.target.elements.name;
  const name = input.value.trim().toLowerCase().replace(/^@/, '');
  if (!USERNAME_RE.test(name)) { toast(T`用户名只能用英文字母和数字，3–20 位`, true); return; }
  await busy($('#friendAddSubmit'), async () => {
    try {
      await askFriend(name);
    } catch (err) {
      showAddErr(addErrOf(err));
      if (!addErr) throw err; // 别的错误还是用提示条
      return;
    }
    showAddErr('');
    const form = $('#friendAddForm'); // 重新加载以后输入框是新的
    if (form) form.elements.name.value = '';
  });
}

async function askFriend(username) {
  const result = await must(sb.rpc('send_friend_request', { user_name: username }));
  await loadAll();
  toast(result === 'friends' ? T`你们现在是好友了` : T`申请发出去了，等对方同意`);
}

// 好友、组里的各种按钮：做完以后重新加载，再提示一句
async function act1(btn, fn, done) {
  await busy(btn, async () => {
    await fn();
    await loadAll();
    if (done) toast(done);
  });
}

// 设置里的「好友申请」：关闭以后谁都搜不到、加不了自己（数据库里的 send_friend_request 也会拦）
function setRequests(btn, on) {
  if (on === state.me.accept_requests) return;
  act1(btn, () => must(sb.from('profiles').update({ accept_requests: on }).eq('id', state.me.id)), on ? T`卍！` : T`世界的悲欢与我无关`);
}

function removeFriend(btn) {
  const { id } = btn.dataset;
  // 自己加入了 TA 当组长的组：删好友的时候会一起退出（数据库里的 remove_friend 做的）。其他一起在的组不受影响
  const together = myBoards().filter((b) => membersOf(b.id).some((p) => p.id === id));
  const theirs = together.filter((b) => b.leader_id === id).map((b) => b.name);
  const others = together.filter((b) => b.leader_id !== id).map((b) => b.name);
  const text = [T`确认删除 @${nameOf(id)}？`];
  if (theirs.length) text.push(`${T`你已加入他的组：`}\n${theirs.join('\n')}`, T`删除好友会自动退出这些组，但不会删除已添加的内容。`);
  if (others.length) text.push(T`你们共同存在的组：${others.join(T`、`)}`, T`删除好友不会退出共同的组，但无法再互相查看其他榜单，对方也不会收到提醒。`);
  if (!together.length) text.push(T`你们当前无共同组。删除后无法互相查看榜单，对方也不会收到提醒。`);
  if (!confirm(text.join('\n\n'))) return;
  act1(btn, async () => {
    await must(sb.rpc('remove_friend', { other: id }));
    if (state.visit === id) dropLinkParams(); // 正在看 TA 的主页：回到自己的
  }, T`已删除`);
}

/* ---------- 设置 → 我的组 ----------
   每个人最多当 3 个组的组长，一个组最多 7 个人。组长管名字、开放 / 封闭、榜单和成员；组员能添加、排序 */
let settingsGroup = null; // 正在看哪个组的设置
let kicking = null; // 正要踢谁（先选留不留 TA 添加的东西）

const ledCount = () => myBoards().filter((b) => isLeader(b.id)).length; // 当了几个组的组长

function inviteHtml(i) {
  const b = boardOf(i.board_id);
  return `<div class="set-row static inv">
      <p>${T`${esc(nameOf(b?.leader_id))} 邀请你加入「${esc(b?.name || '')}」`}</p>
      <div class="inv-btns">${actBtn('inv-accept', i.board_id, T`加入`, 'primary')}${actBtn('inv-decline', i.board_id, T`拒绝`)}</div>
    </div>`;
}

function settingsGroupsHtml() {
  const mine = myBoards();
  const led = ledCount();
  const invites = myInvites();
  return `${settingsHead(T`我的组`)}
    ${invites.length ? `<p class="set-group">${T`收到的邀请`}</p><div class="set-list">${invites.map(inviteHtml).join('')}</div>` : ''}
    ${mine.length ? `<p class="set-group">${T`我在的组`}</p><div class="set-list">${mine.map((b) => `<button type="button" class="set-row" data-act="set-group" data-id="${esc(b.id)}">
        <span class="set-name">${esc(b.name)}</span>${b.closed ? LOCK_ICON : ''}
        <span class="set-val">${b.leader_id === state.me.id ? T`组长` : T`组员`} · ${T`${membersOf(b.id).length} 人`}</span>${CHEVRON}</button>`).join('')}</div>` : ''}
    ${led < MAX_GROUPS ? `<p class="set-group">${T`新建一个组`}</p>
    <form class="set-add" id="groupAddForm" novalidate>
      <input name="name" data-keep="group" maxlength="${MAX_LIST}" placeholder="${T`组的名字`}" aria-label="${T`组的名字`}" autocomplete="off" enterkeyhint="done">
      <button type="submit" class="primary small-btn" id="groupAddSubmit">${T`新建`}</button>
    </form>` : ''}
    <p class="set-note">${T`你是 ${led} 个组的组长（最多 ${MAX_GROUPS} 个）`}</p>`;
}

const optionBtn = (act, value, on, label) => `<button type="button" role="radio" aria-checked="${on}" data-act="${act}" data-value="${value}">${label}</button>`;

// 一行「打开 | 关闭」的开关
const onOffRow = (act, on, label) => `<div class="set-row static"><span class="set-name">${label}</span>
        <div class="seg" role="radiogroup" aria-label="${label}">${optionBtn(act, 'on', on, T`打开`)}${optionBtn(act, 'off', !on, LANG === 'en' ? 'Off' : '关闭')}</div></div>`;

// 邀请发出去了、对方还没答应的（管理页和邀请页都显示）
const waitingOf = (boardId) => state.invites.filter((i) => i.board_id === boardId).sort(byCreated);
function waitingHtml(boardId) {
  const rows = waitingOf(boardId).map((i) => rowHtml(personHtml(profileOf(i.user_id)), actBtn('inv-cancel', i.user_id, T`撤回`)));
  return rows.length ? `<p class="set-group">${T`等对方答应`}</p><div class="set-list">${rows.join('')}</div>` : '';
}

// 邀请好友（从组的管理页点进来）；好友多的时候可以搜索
function settingsInviteHtml() {
  const b = boardOf(settingsGroup);
  const skip = new Set([...membersOf(b.id).map((p) => p.id), ...waitingOf(b.id).map((i) => i.user_id)]);
  const free = friends().filter((p) => !skip.has(p.id));
  const head = settingsHead(T`邀请好友`, 'group');
  if (membersOf(b.id).length >= MAX_MEMBERS) return `${head}<p class="set-note">${T`这个组满了，最多 ${MAX_MEMBERS} 个人`}</p>${waitingHtml(b.id)}`;
  return `${head}
    ${friends().length > SEARCH_FRIENDS ? `<input class="inv-search" id="inviteSearch" type="search" data-keep="invite-q" placeholder="${T`搜索昵称或用户名`}" aria-label="${T`搜索昵称或用户名`}" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search">` : ''}
    <div class="set-list set-gap" id="inviteList">${free.map((p) => rowHtml(personHtml(p), actBtn('inv-send', p.id, T`邀请`, 'primary'))).join('')
      || `<p class="empty-note set-pad">${T`没有可以邀请的好友，先去「好友」里加一个`}</p>`}</div>
    <p class="empty-note" id="inviteNone" hidden>${T`没找到`}</p>
    ${waitingHtml(b.id)}`;
}

// 邀请页的搜索：只留下昵称或用户名里有这个词的好友
function filterInvite() {
  const input = $('#inviteSearch');
  if (!input) return;
  const q = input.value.trim().toLowerCase().replace(/^@/, '');
  const rows = $$('#inviteList .set-row');
  rows.forEach((row) => {
    const p = profileOf($('[data-id]', row).dataset.id);
    row.hidden = !!q && ![displayName(p), ownName(p), p.username].some((s) => s.toLowerCase().includes(q));
  });
  const none = rows.length > 0 && rows.every((row) => row.hidden);
  $('#inviteList').hidden = none;
  $('#inviteNone').hidden = !none;
}

function settingsGroupHtml() {
  const b = boardOf(settingsGroup);
  const lead = isLeader(b.id);
  const people = membersOf(b.id);
  const memberRows = people.map((p) => {
    const row = rowHtml(personHtml(p, p.id === b.leader_id ? T`组长` : ''), lead && p.id !== b.leader_id ? actBtn('kick', p.id, T`踢出`, 'danger') : '');
    if (kicking !== p.id) return row;
    const added = state.myRestaurants.filter((r) => r.board_id === b.id && r.created_by === p.id).length;
    return `${row}<div class="set-row static inv">
        <p>${T`踢出 ${esc(displayName(p))}：要保留 TA 添加的 ${added} 个标签吗？`}</p>
        <p class="muted small">${T`保留：标签上会写「${esc(displayName(p))}（离组）」。不保留：TA 添加的会删掉，不能恢复；TA 排过的会放回待评区。`}</p>
        <div class="inv-btns">${actBtn('kick-keep', p.id, T`保留`)}${actBtn('kick-drop', p.id, T`不保留`, 'danger')}${actBtn('kick-cancel', p.id, T`取消`)}</div>
      </div>`;
  }).join('');
  const manage = lead ? `
    <form class="set-add" id="groupNameForm" novalidate>
      <input name="name" data-keep="name-${esc(b.id)}" maxlength="${MAX_LIST}" value="${esc(b.name)}" aria-label="${T`组的名字`}" autocomplete="off" enterkeyhint="done">
      <button type="submit" class="ghost small-btn" id="groupNameSubmit">${T`改名`}</button>
    </form>
    <div class="set-list set-gap">
      <div class="set-row static"><span class="set-name">${T`权限`}</span>
        <div class="seg" role="radiogroup" aria-label="${T`权限`}">${optionBtn('grp-vis', 'open', !b.closed, T`开放`)}${optionBtn('grp-vis', 'closed', b.closed, T`封闭`)}</div></div>
    </div>` : '';
  const note = b.closed ? T`封闭：只有组员能看到这个组。`
    : T`开放：组员和组员的好友能看到，好友不能改。`;
  const invite = !lead ? '' : people.length >= MAX_MEMBERS ? `<p class="set-note">${T`这个组满了，最多 ${MAX_MEMBERS} 个人`}</p>` : `
    <div class="set-list set-gap"><button type="button" class="set-row" data-act="grp-invite"><span class="set-name">${T`邀请好友`}</span>${CHEVRON}</button></div>`;
  return `${settingsHead(b.name, 'groups')}
    ${manage}
    <p class="set-note">${note}</p>
    <p class="set-group">${T`榜单`}</p>
    ${lead ? groupListsHtml(b.id) : `<div class="set-list">${listsOf(b.id).map((l) => `<div class="set-row static"><span class="set-name">${esc(l.name)}</span></div>`).join('')}</div>`}
    <p class="set-group">${T`成员 · ${people.length} / ${MAX_MEMBERS}`}</p>
    <div class="set-list">${memberRows}</div>
    ${invite}
    ${lead ? waitingHtml(b.id) : ''}
    <div class="set-list set-gap">
      <button type="button" class="set-row danger-row" data-act="${lead ? 'grp-delete' : 'grp-leave'}"><span class="set-name">${lead ? T`解散这个组` : T`退出这个组`}</span></button>
    </div>`;
}

function groupListsHtml(boardId) {
  const lists = listsOf(boardId);
  const count = (id) => state.myRestaurants.filter((r) => r.list_id === id).length;
  const rows = lists.map((l) => (listEditing?.id === l.id
    ? `<form class="set-row set-edit" id="listRenameForm" data-id="${esc(l.id)}" novalidate>
        <input name="name" maxlength="${MAX_LIST}" value="${esc(listEditing.text ?? l.name)}" aria-label="${T`榜单的新名字`}" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="primary small-btn" id="listRenameSubmit">${T`保存`}</button>
        <button type="button" class="ghost small-btn" data-act="list-rename-cancel">${T`取消`}</button>
      </form>`
    : `<div class="set-row static">
        <span class="set-name">${esc(l.name)}</span><span class="set-val">${T`${count(l.id)} 个`}</span>
        <button type="button" class="ghost small-btn" data-act="list-rename" data-id="${esc(l.id)}">${T`改名`}</button>
        <button type="button" class="danger small-btn" data-act="list-delete" data-id="${esc(l.id)}"${lists.length < 2 ? ` disabled title="${T`至少要留一份榜单`}"` : ''}>${T`删除`}</button>
      </div>`)).join('');
  return `<div class="set-list" id="groupLists">${rows || `<p class="empty-note set-pad">${T`还没有榜单`}</p>`}</div>
    <form class="set-add" id="listAddForm" novalidate>
      <input name="name" data-keep="list" maxlength="${MAX_LIST}" placeholder="${T`新榜单的名字，比如 Montreal、奶茶、电影`}" aria-label="${T`新榜单的名字`}" autocomplete="off" enterkeyhint="done">
      <button type="submit" class="ghost small-btn" id="listAddSubmit">${T`添加`}</button>
    </form>`;
}

function openGroup(id) {
  settingsGroup = id;
  kicking = null;
  if ($('#settingsDialog').open) setSettingsView('group'); else openSettings('group');
}

const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// 建一个组，然后就看这个组
async function createGroup(raw) {
  const name = cleanName(raw);
  if (!name) throw new Error(T`先写个名字`);
  const id = await must(sb.rpc('create_group', { group_name: name, list_name: T`默认` }));
  history.pushState(null, '', linkUrl({ g: id }));
  await loadAll();
  toast(T`「${name}」建好了`);
  return id;
}

// 设置 → 我的组里新建：建好了接着打开它的管理页
async function addGroup(e) {
  e.preventDefault();
  const input = e.target.elements.name;
  await busy($('#groupAddSubmit'), async () => {
    const id = await createGroup(input.value);
    input.value = '';
    openGroup(id);
  });
}

// 主页上的加号：创建组
function openGroupDialog() {
  if (ledCount() >= MAX_GROUPS) return toast(T`每个人最多只能当 3 个组的组长`, true);
  closeMenus();
  const f = $('#groupForm');
  f.reset();
  $('#groupMsg').textContent = '';
  openSheet($('#groupDialog'));
  setTimeout(() => f.elements.name.focus(), 50);
}

async function submitGroupDialog(e) {
  e.preventDefault();
  const msg = $('#groupMsg');
  msg.textContent = '';
  await busy($('#groupSubmit'), async () => {
    try {
      await createGroup(e.target.elements.name.value);
    } catch (err) {
      msg.textContent = errMsg(err);
      return;
    }
    closeSheet($('#groupDialog'));
    window.scrollTo({ top: 0 });
    animateBoard();
  });
}

async function saveGroup(btn, values) {
  await act1(btn, async () => {
    const rows = await must(sb.from('boards').update(values).eq('id', settingsGroup).select('id'));
    if (!rows.length) throw new Error(T`这个组已经不在了`);
  }, T`改好了`);
}

function saveGroupName(e) {
  e.preventDefault();
  const name = cleanName(e.target.elements.name.value);
  if (!name) { toast(T`先写个名字`, true); return; }
  if (name !== boardOf(settingsGroup).name) saveGroup($('#groupNameSubmit'), { name });
}

function answerInvite(btn, accept) {
  const id = btn.dataset.id;
  const name = boardOf(id)?.name || '';
  act1(btn, async () => {
    await must(sb.rpc('answer_group_invite', { b: id, accept }));
    if (accept) history.pushState(null, '', linkUrl({ g: id })); // 加入以后就看这个组
  }, accept ? T`你加入了「${name}」` : T`已拒绝`);
}

function kickMember(btn, keep) {
  act1(btn, async () => {
    const photos = await must(sb.rpc('kick_member', { b: settingsGroup, member: btn.dataset.id, keep }));
    kicking = null;
    removePhotoFiles(photos || []);
  }, T`已踢出`);
}

function leaveGroup(btn) {
  if (!confirm(T`退出「${boardOf(settingsGroup).name}」？\n\n你添加的东西会留在组里。想再进来要组长重新邀请。`)) return;
  act1(btn, () => must(sb.rpc('leave_group', { b: settingsGroup })), T`已退出这个组`);
}

async function deleteGroup(btn) {
  const b = boardOf(settingsGroup);
  const n = state.myRestaurants.filter((r) => r.board_id === b.id).length;
  if (!confirm(T`解散「${b.name}」？\n\n里面所有的榜单、${n} 个标签、图片、投票和留言都会删掉，所有组员都看不到了，不能恢复。`)) return;
  await act1(btn, async () => {
    try {
      await emptyAndDeleteGroup(b.id);
    } catch (e) {
      await loadAll().catch((err) => console.warn(err)); // 可能已经删了一部分：页面上换成现在的样子
      throw e;
    }
  }, T`「${b.name}」解散了`);
}

async function emptyAndDeleteGroup(id) {
  // 先删榜单和标签，再把这个组的图片文件夹清空（包括传了没用上的），最后删组：组员、邀请、留言跟着一起没了。
  // 组没了以后就没有权限删文件了，所以文件没删完的话数据库不让删组；中间断了，再点一次「解散」会接着删
  await must(sb.rpc('group_files', { b: id })); // 数据库还没升级的话在这里就停下，什么都不删
  await must(sb.from('lists').delete().eq('board_id', id));
  let last = '';
  for (;;) {
    const files = await must(sb.rpc('group_files', { b: id })); // 一次最多 1000 个
    if (!files.length) break;
    if (files.join() === last) throw new Error(T`有图片没删掉，请再点一次「解散这个组」`);
    last = files.join();
    for (let i = 0; i < files.length; i += 100) await must(sb.storage.from(BUCKET).remove(files.slice(i, i + 100)));
  }
  await must(sb.from('boards').delete().eq('id', id));
}

// 某条留言在哪个组里（后来看不到那个组了，就只写「某个组」）
const whereOf = (boardId) => boardTitle(boardId) || T`某个组`;

function settingsCommentsHtml() {
  const d = settingsData;
  const head = settingsHead(T`管理评论`);
  if (!d || d.loading) return `${head}<p class="empty-note">${T`加载中…`}</p>`;
  if (d.error) return `${head}<p class="empty-note">${T`加载失败：${esc(d.error)}`}</p>`;
  if (!d.mine.length) return `${head}<p class="empty-note">${T`还没有写过评论。去好友的组下面「锐评锐评」吧`}</p>`;
  const list = [...d.mine].sort(newestFirst);
  const n = d.selected.size;
  const allOn = n === list.length;
  const byIdAll = new Map(d.all.map((c) => [c.id, c]));
  const items = list.map((c) => {
    const on = d.selected.has(c.id);
    const parent = c.parent_id ? byIdAll.get(c.parent_id) : null;
    const replies = descendantsOf(c.id, d.all).length;
    const body = d.editingId === c.id
      ? `<form class="c-form cm-form" id="cmEditForm" data-id="${esc(c.id)}" novalidate>
          <textarea name="body" rows="3" maxlength="${MAX_COMMENT}" aria-label="${T`改评论`}">${esc(d.editText ?? c.body)}</textarea>
          <div class="c-form-foot">
            <span class="count">${(d.editText ?? c.body).length}/${MAX_COMMENT}</span>
            <button type="button" class="ghost small-btn" data-act="cm-edit-cancel">${T`取消`}</button>
            <button type="submit" class="primary small-btn" id="cmEditSubmit">${T`保存`}</button>
          </div>
        </form>`
      : `<p class="cm-body">${parent ? `<span class="c-to">${T`回复 @${esc(nameOf(parent.author_id))}：`}</span>` : ''}${esc(c.body)}${isEdited(c) ? `<i class="c-edited">${T`（已编辑）`}</i>` : ''}</p>
        <div class="c-actions">
          <button type="button" class="link" data-act="cm-edit" data-id="${esc(c.id)}">${T`编辑`}</button>
          <button type="button" class="link" data-act="cm-delete-one" data-id="${esc(c.id)}">${T`删除`}</button>
          ${canSee(c.board_id) ? `<button type="button" class="link" data-act="cm-go" data-id="${esc(c.id)}">${T`去看看`}</button>` : ''}
          ${replies ? `<span class="muted small">${T`有 ${replies} 条回复`}</span>` : ''}
        </div>`;
    return `<div class="cm-item${on ? ' on' : ''}" data-id="${esc(c.id)}">
        <label class="cm-check"><input type="checkbox" data-cm="${esc(c.id)}"${on ? ' checked' : ''} aria-label="${T`选中这条`}"></label>
        <div class="cm-main">
          <p class="cm-meta">${esc(whereOf(c.board_id))} · ${esc(shortDate(c.created_at))}</p>
          ${body}
        </div>
      </div>`;
  }).join('');
  return `${head}
    <div class="cm-bar">
      <label class="cm-all"><input type="checkbox" id="cmAll"${allOn ? ' checked' : ''}> ${T`全选`}</label>
      <span class="muted small">${n ? T`已选 ${n} 条` : T`一共 ${list.length} 条`}</span>
      <button type="button" class="danger small-btn" data-act="cm-delete"${n ? '' : ' disabled'}>${T`删除所选`}</button>
    </div>
    <div class="cm-list">${items}</div>`;
}

// 自己写过的所有评论（和这些评论所在榜单上的全部留言，用来算「删了会连带删几条回复」）
async function loadMyComments() {
  if (!state.me) return;
  const d = settingsData || (settingsData = { loading: true, mine: [], all: [], selected: new Set(), editingId: null, editText: null });
  try {
    const mine = await allRows(() => sb.from('comments').select('*').eq('author_id', state.me.id));
    const boards = [...new Set(mine.map((c) => c.board_id))];
    const all = boards.length ? await allRows(() => sb.from('comments').select('id,parent_id,board_id,author_id').in('board_id', boards)) : [];
    if (settingsData !== d) return; // 设置已经关了
    const ids = new Set(mine.map((c) => c.id));
    Object.assign(d, { loading: false, error: null, mine, all, selected: new Set([...d.selected].filter((id) => ids.has(id))) });
    if (d.editingId && !ids.has(d.editingId)) d.editingId = null;
  } catch (e) {
    console.error(e);
    if (settingsData !== d) return;
    Object.assign(d, { loading: false, error: errMsg(e) });
  }
  if ($('#settingsDialog').open) renderSettings();
}

// 一条留言下面所有的回复（回复的回复也算）
function descendantsOf(id, all) {
  const out = [];
  const walk = (pid) => all.filter((c) => c.parent_id === pid).forEach((c) => { out.push(c); walk(c.id); });
  walk(id);
  return out;
}

async function deleteMyComments(ids, btn) {
  const d = settingsData;
  if (!ids.length) return;
  const gone = new Set();
  ids.forEach((id) => descendantsOf(id, d.all).forEach((c) => { if (!ids.includes(c.id)) gone.add(c.id); }));
  const extra = gone.size ? T`\n\n回复它们的 ${gone.size} 条留言也会一起删掉。` : '';
  if (!confirm(T`删除${ids.length > 1 ? T`选中的 ${ids.length} 条评论` : T`这条评论`}？${extra}\n删了就不能恢复。`)) return;
  await busy(btn, async () => {
    await must(sb.from('comments').delete().in('id', ids));
    toast(T`删掉了 ${ids.length} 条`);
    ids.forEach((id) => d.selected.delete(id));
    await loadMyComments();
    refreshComments();
  });
}

async function saveMyComment(e) {
  e.preventDefault();
  const d = settingsData;
  const id = e.target.dataset.id;
  const body = e.target.elements.body.value.trim();
  if (!body) { toast(T`先写点什么`, true); return; }
  await busy($('#cmEditSubmit'), async () => {
    const rows = await must(sb.from('comments').update({ body }).eq('id', id).select());
    d.editingId = null;
    d.editText = null;
    if (!rows.length) toast(T`评论已消失`, true); else toast(T`改好了`);
    await loadMyComments();
    refreshComments();
  });
}

// 「去看看」：关掉设置，换到那份榜单，滚到那条评论
function goComment(id) {
  const c = settingsData?.mine.find((x) => x.id === id);
  if (!c) return;
  commentFocus = c.id;
  closeSheet($('#settingsDialog'));
  if (c.board_id === state.boardId) focusComment();
  else goToBoard(c.board_id);
}

function focusComment() {
  const id = commentFocus;
  commentFocus = null;
  const el = id && $(`#comments .c-item[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1800);
}

/* ---------- 压缩以前的大图（设置 → 压缩以前的大图） ----------
   以前的版本按原图上传，一张好几 MB（手机拍的 2400 万像素），打开、翻图都很慢。
   这里把自己组里的大图一张一张下载下来，缩成长边 2048 的 JPG 传上去，换掉原来那张（缩略图不变），再删掉原图。
   一次只处理一张（不占太多内存）；中途关掉设置就停下，下次进来接着压剩下的。 */
let shrinkJob = null; // { phase: scan 检查中 / ready 等着开始 / run 压缩中 / done 压完了, items, bytes, pos, done, failed, saved, stop }
const mbOf = (bytes) => (bytes / 1048576).toFixed(1);
const sizeText = (bytes) => (bytes >= 1048576 ? `${mbOf(bytes)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

function shrinkSummary() {
  const j = shrinkJob;
  if (!j || j.phase === 'scan') return '';
  if (j.phase === 'run') return T`正在压缩…`;
  return j.items.length ? T`${j.items.length} 张大图` : T`都是小图了`;
}

// 同时最多跑 limit 个
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const k = next++;
      out[k] = await fn(list[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

// 一张图的文件大小（只问大小，不下载）；问不到就当 0
async function photoSize(src) {
  try {
    const res = await fetch(photoUrl(src), { method: 'HEAD' });
    return res.ok ? Number(res.headers.get('content-length')) || 0 : 0;
  } catch {
    return 0;
  }
}

// 看看自己的组里哪些图大于 1.5 MB（只问文件大小，不下载）
async function scanBigPhotos() {
  const job = { phase: 'scan', items: [], bytes: 0, pos: 0, done: 0, failed: 0, saved: 0, stop: false };
  shrinkJob = job;
  renderSettings();
  const all = state.myRestaurants.flatMap((r) => (r.photos || []).map((p) => ({ rid: r.id, board: r.board_id, src: p.src })));
  // 动图不压（压了就不会动了）
  const sizes = await mapLimit(all, 6, (it) => (/\.gif$/i.test(it.src) ? 0 : photoSize(it.src)));
  if (shrinkJob !== job) return;
  job.items = all.map((it, k) => ({ ...it, size: sizes[k] })).filter((it) => it.size > KEEP_BYTES);
  job.bytes = job.items.reduce((s, it) => s + it.size, 0);
  job.phase = 'ready';
  if ($('#settingsDialog').open) renderSettings();
}

async function runShrink() {
  const job = shrinkJob;
  if (!job || !['ready', 'done'].includes(job.phase) || !job.items.length) return;
  Object.assign(job, { phase: 'run', pos: 0, done: 0, failed: 0, saved: 0, stop: false, lastError: '' });
  renderSettings();
  for (const it of job.items) {
    if (job.stop || shrinkJob !== job) break;
    job.pos++;
    if (settingsView === 'photos' && $('#settingsDialog').open) renderSettings();
    try {
      job.saved += await shrinkPhoto(it);
      job.done++;
      it.ok = true;
    } catch (e) {
      console.error(e);
      job.failed++;
      job.lastError = errMsg(e);
    }
  }
  // 图片路径换了：拿最新的（设置关了也要拿，不然页面上还是旧路径）
  if (job.done) await loadAll().catch((e) => console.warn(e));
  if (shrinkJob !== job) return;
  job.items = job.items.filter((it) => !it.ok); // 没压成的（失败、被停下的）留着，可以再来一次
  job.bytes = job.items.reduce((s, it) => s + it.size, 0);
  job.phase = 'done';
  if ($('#settingsDialog').open) renderSettings();
  toast(job.done ? T`压缩好了 ${job.done} 张，省下 ${mbOf(job.saved)} MB` : T`没有压缩成功的图片`, !job.done);
}

// 压缩一张：下载原图 → 缩成长边 2048 → 传上去 → 换掉标签里的那一张 → 删掉原图。返回省下了多少字节
async function shrinkPhoto(it) {
  const res = await fetch(photoUrl(it.src));
  if (!res.ok) throw new Error(T`下载原图失败（${res.status}）`);
  const blob = await res.blob();
  const img = await loadImage(blob);
  let out;
  try {
    if (Math.max(img.naturalWidth, img.naturalHeight) <= PHOTO_PX && blob.size <= KEEP_BYTES) return 0;
    await nextFrame();
    const c = drawScaled(img, PHOTO_PX);
    out = await canvasBlob(c, PHOTO_QUALITY);
    c.width = c.height = 0; // 早点把画布的内存还回去
  } finally {
    URL.revokeObjectURL(img.src);
  }
  if (out.size >= blob.size) return 0; // 压不小就不换
  const path = `${it.board}/${uid()}.jpg`;
  await putFile(BUCKET, path, out, () => {});
  // 写回去：拿这一行最新的图片列表，只换这一张。用 updated_at 对一下：
  // 别的组员刚好在改这个标签的话，不会把 TA 的改动盖掉，重新拿一次再换
  for (let attempt = 0; attempt < 3; attempt++) {
    const [row] = await must(sb.from('restaurants').select('photos,updated_at').eq('id', it.rid));
    const photos = (row?.photos || []).map((p) => (p.src === it.src ? { ...p, src: path } : p));
    if (!row || !photos.some((p) => p.src === path)) { // 这张图（或这个标签）已经被删掉了
      removeFiles([path]);
      return 0;
    }
    const done = await must(sb.from('restaurants').update({ photos }).eq('id', it.rid).eq('updated_at', row.updated_at).select('id'));
    if (done.length) {
      await removePhotoFiles([{ src: it.src }]); // 原图没别的标签在用就删掉（缩略图还在用，留着）
      return blob.size - out.size;
    }
  }
  removeFiles([path]);
  throw new Error(T`这个标签刚好有人在改，下次再压缩它`);
}

function settingsPhotosHtml() {
  const j = shrinkJob;
  let body;
  if (!j || j.phase === 'scan') {
    body = `<p class="empty-note">${T`正在看你的榜单里有多少大图…`}</p>`;
  } else if (j.phase === 'run') {
    const pct = Math.round((100 * (j.done + j.failed)) / j.items.length);
    body = `<div class="photo-progress"><div class="pp-row"><span>${T`正在压缩第 ${j.pos} / ${j.items.length} 张…`}</span><span>${T`省下 ${mbOf(j.saved)} MB`}</span></div>`
      + `<div class="pp-bar"><i style="width:${pct}%"></i></div></div>`
      + `<p class="set-note">${T`压缩的时候别关掉设置（关掉就会停下，下次进来可以接着压）。`}</p>`
      + `<button type="button" class="ghost block shrink-btn" data-act="shrink-stop">${T`停下`}</button>`;
  } else {
    const result = j.phase === 'done'
      ? `<p class="set-note${j.failed ? ' err' : ''}">${T`压缩好了 ${j.done} 张，省下 ${mbOf(j.saved)} MB${j.failed ? T`；有 ${j.failed} 张没成功${j.lastError ? T`（${esc(j.lastError)}）` : ''}` : ''}。`}</p>`
      : '';
    body = j.items.length
      ? `${result}<div class="shrink-sum"><b>${j.items.length}</b> ${T`张大图，一共`} <b>${mbOf(j.bytes)}</b> MB</div>`
        + `<button type="button" class="primary block shrink-btn" data-act="shrink-start">${j.phase === 'done' ? T`再试一次` : T`开始压缩`}</button>`
      : `${result}<p class="shrink-sum">${T`你的榜单里没有需要压缩的大图了`}</p>`;
  }
  return `${settingsHead(T`压缩以前的大图`)}
    <p class="set-note">${T`如果点开图片感觉到明显卡顿，请尝试压缩图片，压缩后画质会略微降低但不影响观感（会压缩你所有组里的图）`}</p>
    <p class="set-note">${T`必要时请备份或下载原图。`}</p>
    <button type="button" class="link set-link" data-act="set-backup">${T`去导出备份（可以连原图一起打包）`}</button>
    ${body}`;
}

/* ---------- 榜单：添加（左上角下拉框、设置里）、改名、删除 ---------- */
function openListDialog() {
  if (!state.me) return openAuth('login', T`登录后才能添加榜单`);
  if (!isLeader()) return;
  closeMenus();
  const f = $('#listForm');
  f.reset();
  $('#listMsg').textContent = '';
  openSheet($('#listDialog'));
  setTimeout(() => f.elements.name.focus(), 50);
}

async function createList(raw, boardId) {
  const name = cleanName(raw);
  if (!name) throw new Error(T`先写个名字`);
  if ([...name].length > MAX_LIST) throw new Error(T`名字最多 ${MAX_LIST} 个字`);
  if (listsOf(boardId).some((l) => l.name.toLowerCase() === name.toLowerCase())) throw new Error(T`已经有一份叫这个名字的榜单了`);
  const rows = await must(sb.from('lists').insert({ board_id: boardId, name }).select());
  const row = rows?.[0];
  if (!row) throw new Error(T`没建成功，刷新一下再试`);
  state.lists.push(row);
  return row;
}

async function submitListDialog(e) {
  e.preventDefault();
  const f = $('#listForm');
  const msg = $('#listMsg');
  msg.textContent = '';
  await busy($('#listSubmit'), async () => {
    let row;
    try {
      row = await createList(f.elements.name.value, state.boardId);
    } catch (err) {
      msg.textContent = errMsg(err);
      return;
    }
    closeSheet($('#listDialog'));
    if (row.board_id === state.boardId) {
      listId = row.id;
      wantListName = row.name;
      rememberList();
      renderAll();
      window.scrollTo({ top: 0 });
      animateBoard();
    }
    toast(T`「${row.name}」建好了，点「添加」放第一个进去吧`);
  });
}

async function addListInline(e) {
  e.preventDefault();
  const f = e.target;
  await busy($('#listAddSubmit'), async () => {
    const row = await createList(f.elements.name.value, settingsGroup);
    f.elements.name.value = '';
    toast(T`「${row.name}」建好了`);
    renderAll();
    animateIn([$$('#groupLists .set-row').pop()], { y: 6 });
  });
}

function startListRename(id) {
  const l = state.lists.find((x) => x.id === id);
  if (!l) return;
  listEditing = { id, text: l.name };
  renderSettings();
  const input = $('#listRenameForm').elements.name;
  input.focus();
  input.select();
}

async function saveListRename(e) {
  e.preventDefault();
  const f = e.target;
  const id = f.dataset.id;
  const name = f.elements.name.value.replace(/\s+/g, ' ').trim();
  const l = state.lists.find((x) => x.id === id);
  if (!l) return;
  if (!name) { toast(T`先写个名字`, true); return; }
  if (name === l.name) { listEditing = null; renderSettings(); return; }
  if (listsOf(l.board_id).some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) { toast(T`已经有一份叫这个名字的榜单了`, true); return; }
  await busy($('#listRenameSubmit'), async () => {
    const rows = await must(sb.from('lists').update({ name }).eq('id', id).select());
    if (!rows.length) throw new Error(T`这份榜单刚被删掉了`);
    if (wantListName && wantListName.toLowerCase() === l.name.toLowerCase()) wantListName = rows[0].name;
    Object.assign(l, rows[0]);
    listEditing = null;
    toast(T`改好了`);
    renderAll();
  });
}

async function deleteList(btn) {
  const l = state.lists.find((x) => x.id === btn.dataset.id);
  if (!l) return;
  const lists = listsOf(l.board_id);
  if (lists.length < 2) { toast(T`至少要留一份榜单`, true); return; }
  const items = state.myRestaurants.filter((r) => r.list_id === l.id);
  const what = items.length ? T`里面的 ${items.length} 个标签、它们的图片和别人的投票都会一起删掉，不能恢复。` : T`这份榜单现在是空的。`;
  const shared = membersOf(l.board_id).length > 1 ? T`\n其他组员也会一起没了这份榜单。` : '';
  if (!confirm(T`删除「${l.name}」？\n\n${what}${shared}`)) return;
  await busy(btn, async () => {
    // 先记下要删的图片（标签删掉以后就查不到了）
    const rows = await must(sb.from('restaurants').select('photos').eq('list_id', l.id));
    await must(sb.from('lists').delete().eq('id', l.id));
    toast(T`「${l.name}」删掉了`);
    await loadAll();
    removePhotoFiles(rows.flatMap((r) => r.photos || []));
  });
}

/* ---------- 导出备份（设置 → 导出备份） ----------
   导出自己在的所有组（就算现在正在看别人的）：所有榜单和里面的标签。两种：
   - 只导出文字资料：一个 JSON，图片只存链接；
   - 连图片一起打包：一个 ZIP，里面是 backup.json 和每张图的文件（按「图片/组/榜单/标签/1.jpg」分好文件夹）。
     ZIP 在浏览器里自己拼，不用额外的库；只「存」不再压缩（JPG 本来就压缩过了）。 */
let backupJob = null; // { phase: size 算大小 / ready / run 下载中 / zip 打包中 / done, items, bytes, pos, got, failed, stop }

// backup.json 的内容。files = 标签 id → 它的图片在 ZIP 里的路径（只导出 JSON 时没有）
function backupData(files = null) {
  return {
    app: 'ruiping',
    version: 6,
    exported_at: new Date().toISOString(),
    user: state.me.username,
    groups: myBoards().map((b) => ({
      id: b.id,
      name: b.name,
      closed: b.closed,
      leader: b.leader_id ? usernameOf(b.leader_id) : null,
      members: membersOf(b.id).map((p) => p.username),
      lists: listsOf(b.id).map((l) => ({ id: l.id, name: l.name, created_at: l.created_at })),
    })),
    restaurants: state.myRestaurants.map((r) => ({
      ...r,
      group: boardTitle(r.board_id),
      list: state.lists.find((l) => l.id === r.list_id)?.name || null,
      created_by: usernameOf(r.created_by),
      ranked_by: r.ranked_by ? usernameOf(r.ranked_by) : null,
      photo_urls: (r.photos || []).map((p) => photoUrl(p.src)),
      ...(files ? { photo_files: files.get(r.id) || [] } : {}),
    })),
  };
}

// 让浏览器把一个文件存下来（大文件要给它一点时间开始下载，再收回链接）
function saveFile(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function exportBackup() {
  if (!state.me) return;
  saveFile(new Blob([JSON.stringify(backupData(), null, 2)], { type: 'application/json' }), `ruiping-backup-${today()}.json`);
  toast(T`备份开始下载了`);
}

// 文件夹、文件名里不能有的字符换成 _
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || T`未命名`;

// 要打包的每张图：在 ZIP 里叫「图片/组/榜单/标签/1.jpg」（同一份榜单里同名的标签加上 (2)、(3)）
function backupPhotos() {
  const used = new Set();
  const out = [];
  [...state.myRestaurants].sort(byCreated).forEach((r) => {
    const photos = r.photos || [];
    if (!photos.length) return;
    const folder = `${T`图片`}/${safeName(boardTitle(r.board_id))}/${safeName(state.lists.find((l) => l.id === r.list_id)?.name || T`其他`)}`;
    let dir = `${folder}/${safeName(r.name)}`;
    for (let k = 2; used.has(dir.toLowerCase()); k++) dir = `${folder}/${safeName(r.name)} (${k})`;
    used.add(dir.toLowerCase());
    photos.forEach((p, i) => {
      const ext = (String(p.src).split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
      out.push({ rid: r.id, src: p.src, name: `${dir}/${i + 1}.${ext}`, size: 0 });
    });
  });
  return out;
}

// 先算一下图片一共多大（只问文件大小，不下载）
async function scanBackup() {
  const job = { phase: 'size', items: backupPhotos(), bytes: 0, pos: 0, got: 0, failed: 0, stop: false };
  backupJob = job;
  renderSettings();
  const sizes = await mapLimit(job.items, 6, (it) => photoSize(it.src));
  if (backupJob !== job) return;
  job.items.forEach((it, k) => { it.size = sizes[k]; });
  job.bytes = sizes.reduce((s, n) => s + n, 0);
  job.phase = 'ready';
  if ($('#settingsDialog').open) renderSettings();
}

// 下载每张图（同时 3 张），拼成 ZIP，交给浏览器存下来
async function runBackupZip() {
  const job = backupJob;
  if (!job || !['ready', 'done'].includes(job.phase)) return;
  Object.assign(job, { phase: 'run', pos: 0, got: 0, failed: 0, stop: false });
  renderSettings();
  const files = new Array(job.items.length);
  const paint = () => { if (backupJob === job && settingsView === 'backup' && $('#settingsDialog').open) renderSettings(); };
  await mapLimit(job.items, 3, async (it, k) => {
    if (job.stop || backupJob !== job) return;
    try {
      const res = await fetch(photoUrl(it.src));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      files[k] = { name: it.name, blob: await res.blob() };
      job.got += files[k].blob.size;
    } catch (e) {
      console.warn('图片没下载下来', it.src, e);
      job.failed++;
    }
    job.pos++;
    soon(paint);
  });
  if (backupJob !== job) return; // 设置关了：不要了
  if (job.stop) {
    job.phase = 'ready';
    renderSettings();
    toast(T`已经停下，没有导出`);
    return;
  }
  job.phase = 'zip';
  renderSettings();
  await nextFrame();
  const where = new Map(); // 标签 id → 它的图片在 ZIP 里的路径
  job.items.forEach((it, k) => {
    if (!files[k]) return;
    if (!where.has(it.rid)) where.set(it.rid, []);
    where.get(it.rid).push(it.name);
  });
  const json = new Blob([JSON.stringify(backupData(where), null, 2)], { type: 'application/json' });
  const zip = await makeZip([{ name: 'backup.json', blob: json }, ...files.filter(Boolean)]);
  if (backupJob !== job) return;
  saveFile(zip, `ruiping-backup-${today()}.zip`);
  job.phase = 'done';
  job.zipSize = zip.size;
  renderSettings();
  toast(job.failed ? T`打包好了，开始下载；有 ${job.failed} 张图没下载下来` : T`打包好了，开始下载`, !!job.failed);
}

// CRC-32：ZIP 里每个文件都要带一个校验码
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// 拼一个最简单的 ZIP：每个文件「存」进去（不再压缩），文件名用 UTF-8（中文名在电脑、手机上解压都正常）。
// files = [{ name: 'ZIP 里的路径', blob }]。文件内容直接用原来的 Blob 拼，不在内存里再复制一份
async function makeZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const crc = crc32(new Uint8Array(await f.blob.arrayBuffer()));
    const size = f.blob.size;
    const name = enc.encode(f.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // 文件头
    local.setUint16(4, 20, true); // 解压需要的版本 2.0
    local.setUint16(6, 0x0800, true); // 文件名是 UTF-8
    local.setUint16(8, 0, true); // 0 = 只存不压缩
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true); // 压缩后大小
    local.setUint32(22, size, true); // 原来大小
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name, f.blob);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true); // 目录里的一条
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, time, true);
    dir.setUint16(14, date, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, size, true);
    dir.setUint32(24, size, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true); // 这个文件的文件头在 ZIP 里的位置
    central.push(dir.buffer, name);
    offset += 30 + name.length + size;
  }
  const dirSize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // 目录结束
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

function settingsBackupHtml() {
  const j = backupJob;
  const n = j?.items.length || 0;
  let zip;
  if (!j || j.phase === 'size') {
    zip = `<p class="empty-note">${T`正在算图片一共多大…`}</p>`;
  } else if (j.phase === 'run') {
    const pct = n ? Math.round((100 * j.pos) / n) : 100;
    zip = `<div class="photo-progress"><div class="pp-row"><span>${T`正在下载图片 ${j.pos} / ${n}`}</span><span>${sizeText(j.got)}</span></div>`
      + `<div class="pp-bar"><i style="width:${pct}%"></i></div></div>`
      + `<p class="set-note">${T`打包的时候别关掉设置（关掉就会停下）。`}</p>`
      + `<button type="button" class="ghost block shrink-btn" data-act="backup-stop">${T`停下`}</button>`;
  } else if (j.phase === 'zip') {
    zip = `<p class="empty-note">${T`图片都下载好了，正在打包…`}</p>`;
  } else {
    const done = j.phase === 'done'
      ? `<p class="set-note${j.failed ? ' err' : ''}">${T`打包好了（${sizeText(j.zipSize)}），已经开始下载${j.failed ? T`；有 ${j.failed} 张图没下载下来，可以再打包一次` : ''}。`}</p>`
      : '';
    zip = n
      ? `${done}<button type="button" class="primary block shrink-btn" data-act="backup-zip">${T`连图片一起打包（ZIP，${n} 张图，约 ${sizeText(j.bytes)}）`}</button>`
      : `${done}<p class="set-note">${T`你的榜单里还没有图片，只导出文字资料就行。`}</p>`;
  }
  return `${settingsHead(T`导出备份`)}
    <p class="set-note">${T`把你在的所有组里的标签存成文件，放在自己的电脑或手机里。`}</p>
    <button type="button" class="ghost block shrink-btn" data-act="backup-json">${T`只导出文字资料（JSON，很小，图片只存链接）`}</button>
    ${zip}
    <p class="set-note">${T`ZIP 里有 backup.json 和每张图的原文件，按「图片 / 组 / 榜单 / 标签」分好文件夹。图片多的话文件比较大，建议在电脑上、连着 Wi-Fi 导出。压缩以前的大图之前先打包一份，就能留住原图。`}</p>`;
}

/* ---------- 留言（锐评锐评）：在页面最下面 ----------
   在好友的组里可以留很多条（每条最多 120 字的纯文字），每条下面都能回复（自己的组里也能回复别人）；
   自己写的能改（改过的后面写「已编辑」）、能删（回复它的一起删掉），别人留在你组里的你删不了。
   点头像或名字看这个人在这个组里的统计（卡片上能去 TA 的主页）；长按别人的留言可以举报。正在回复的那条被作者删了：提示「评论已消失」。 */
function renderComments() {
  const box = $('#comments');
  if (!state.loaded || !state.boardId || state.loadError) { box.hidden = true; return; }
  box.hidden = false;
  const all = state.comments;
  const byIdC = new Map(all.map((c) => [c.id, c]));
  // 每条回复挂在它最上面那条留言（楼主）下面，按时间从早到晚；楼主按时间从新到旧
  const rootOf = (c) => {
    let x = c;
    for (let k = 0; x.parent_id && k < 50; k++) {
      const up = byIdC.get(x.parent_id);
      if (!up) return null;
      x = up;
    }
    return x;
  };
  const roots = all.filter((c) => !c.parent_id).sort(newestFirst);
  const replies = new Map(roots.map((c) => [c.id, []]));
  all.filter((c) => c.parent_id).forEach((c) => replies.get(rootOf(c)?.id)?.push(c));
  const canWrite = !isOwn(); // 自己的组不能评自己
  let html = `<div class="c-head"><h3>${T`留言`}</h3>${all.length ? `<span class="muted small">${T`${all.length} 条`}</span>` : ''}</div>`;
  if (state.commentsError) {
    setHtml(box, `${html}<p class="empty-note">${esc(state.commentsError)}</p>`);
    return;
  }
  if (canWrite) {
    html += commentDraft?.mode === 'new'
      ? commentFormHtml()
      : `<button type="button" class="ghost block c-write" data-act="comment">${T`锐评锐评`}</button>`;
  }
  html += roots.map((c) => threadHtml(c, replies.get(c.id).sort(byCreated), byIdC)).join('');
  if (!roots.length) html += `<p class="empty-note">${T`0个人说话`}</p>`;
  setHtml(box, html);
}

function threadHtml(root, replies, byIdC) {
  const one = (c, isReply) => {
    // 回复的是楼里的某条回复（不是楼主）：写上「回复 @谁」
    const to = isReply && c.parent_id !== root.id ? byIdC.get(c.parent_id) : null;
    const d = commentDraft;
    const item = d?.mode === 'edit' && d.id === c.id ? commentFormHtml() : commentHtml(c, { reply: isReply, to });
    const form = d?.mode === 'reply' && d.parentId === c.id ? commentFormHtml() : '';
    return item + form;
  };
  return `<div class="c-thread">${one(root, false)}${replies.length ? `<div class="c-replies">${replies.map((c) => one(c, true)).join('')}</div>` : ''}</div>`;
}

function commentHtml(c, { reply = false, to = null } = {}) {
  const a = profileOf(c.author_id);
  const name = esc(displayName(a));
  const go = a ? ` data-profile="${esc(a.id)}"` : ' disabled';
  const mine = state.me && c.author_id === state.me.id;
  const toA = to ? profileOf(to.author_id) : null;
  const toHtml = to
    ? `<span class="c-to">${T`回复 ${`<button type="button" class="c-at"${toA ? ` data-profile="${esc(toA.id)}"` : ' disabled'}>@${esc(displayName(toA))}</button>`}`}</span>`
    : '';
  return `<article class="c-item${reply ? ' c-reply' : ''}" data-id="${esc(c.id)}"${a && state.me && !mine ? ` data-other="${esc(a.id)}"` : ''}>
    <button type="button" class="c-ava"${go} aria-label="${T`看 ${name} 的统计`}">${avatarHtml(a)}</button>
    <div class="c-main">
      <div class="c-meta"><button type="button" class="c-name"${go}>${name}</button>${toHtml}<span class="c-time">${esc(shortDate(c.created_at))}</span></div>
      <p class="c-body">${esc(c.body)}${isEdited(c) ? `<i class="c-edited">${T`（已编辑）`}</i>` : ''}</p>
      <div class="c-actions">
        <button type="button" class="link" data-act="comment-reply" data-id="${esc(c.id)}">${T`回复`}</button>
        ${mine ? `<button type="button" class="link" data-act="comment-edit" data-id="${esc(c.id)}">${T`编辑`}</button>
        <button type="button" class="link" data-act="comment-delete" data-id="${esc(c.id)}">${T`删除`}</button>` : ''}
      </div>
    </div>
  </article>`;
}

/* 长按别人的留言（手指，或者按住鼠标）半秒：在旁边跳出「举报」。手指动了就是在滑动页面，不算 */
let press = null;

function onPressDown(e) {
  if (press) endPress();
  closePressMenu();
  const el = e.target.closest('.c-item[data-other]');
  if (!el || (e.pointerType === 'mouse' && e.button !== 0)) return;
  press = { user: el.dataset.other, comment: el.dataset.id, pid: e.pointerId, touch: e.pointerType !== 'mouse', x: e.clientX, y: e.clientY, fired: false };
  press.timer = setTimeout(openPressMenu, 500);
  window.addEventListener('pointermove', onPressMove);
  window.addEventListener('pointerup', onPressUp);
  window.addEventListener('pointercancel', onPressUp);
}

function onPressMove(e) {
  if (press && !press.fired && e.pointerId === press.pid && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) endPress();
}

function onPressUp(e) { if (press && e.pointerId === press.pid) endPress(); }

function endPress() {
  const p = press;
  press = null;
  clearTimeout(p.timer);
  window.removeEventListener('pointermove', onPressMove);
  window.removeEventListener('pointerup', onPressUp);
  window.removeEventListener('pointercancel', onPressUp);
  if (!p.fired) return;
  // 松手也会算点了一下：不要因为这一下关掉「举报」，或者打开头像、回复。只管这一下
  const skip = (e) => {
    done();
    if (!e.target.closest('#pressMenu')) { e.preventDefault(); e.stopPropagation(); }
  };
  const done = () => window.removeEventListener('click', skip, true);
  window.addEventListener('click', skip, true);
  setTimeout(done, 300);
}

function openPressMenu() {
  press.fired = true;
  const menu = $('#pressMenu');
  menu.innerHTML = `<button type="button" role="menuitem" data-act="report" data-id="${esc(press.user)}" data-comment="${esc(press.comment)}">${T`举报`}</button>`;
  menu.hidden = false;
  // 放在手指上面一点，不被挡住，也不超出屏幕
  const { offsetWidth: w, offsetHeight: h } = menu;
  menu.style.left = `${Math.max(8, Math.min(press.x - w / 2, document.documentElement.clientWidth - w - 8))}px`;
  menu.style.top = `${press.y - h - 14 > 8 ? press.y - h - 14 : press.y + 14}px`;
  navigator.vibrate?.(10);
}

function closePressMenu() { $('#pressMenu').hidden = true; }

function commentFormHtml() {
  const d = commentDraft;
  const label = d.mode === 'edit' ? T`保存` : d.mode === 'reply' ? T`回复` : T`发布`;
  return `<form class="c-form${d.mode === 'reply' ? ' c-reply-form' : ''}" id="commentForm" novalidate>
    <textarea name="body" rows="3" maxlength="${MAX_COMMENT}" placeholder="${esc(d.hint)}" aria-label="${d.mode === 'reply' ? T`回复` : T`留言`}">${esc(d.text)}</textarea>
    <div class="c-form-foot">
      <span class="count">${d.text.length}/${MAX_COMMENT}</span>
      <button type="button" class="ghost small-btn" data-act="comment-cancel">${T`取消`}</button>
      <button type="submit" class="primary small-btn" id="commentSubmit">${label}</button>
    </div>
  </form>`;
}

function openCommentBox(draft) {
  commentDraft = { text: '', ...draft };
  renderComments();
  if (draft.mode !== 'new') startDraftWatch(); else stopDraftWatch();
  const ta = $('#commentForm textarea');
  if (!ta) return;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  $('#commentForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  animateIn([$('#commentForm')], { y: 6, duration: 320 });
}

function startComment() {
  if (!state.me) return openAuth('login', T`登录后才能锐评`);
  if (isOwn()) return; // 不能评自己
  openCommentBox({ mode: 'new', hint: pick(COMMENT_HINTS) });
}

function startReply(id) {
  const c = state.comments.find((x) => x.id === id);
  if (!c) return;
  if (!state.me) return openAuth('login', T`登录后才能回复`);
  openCommentBox({ mode: 'reply', parentId: id, hint: T`回复 @${nameOf(c.author_id)}` });
}

function editComment(id) {
  const c = state.comments.find((x) => x.id === id);
  if (c) openCommentBox({ mode: 'edit', id, text: c.body, hint: '' });
}

function cancelComment() {
  commentDraft = null;
  stopDraftWatch();
  renderComments();
}

// 正在回复 / 改的那条被作者删了：收起输入框，说一声
function draftGone() {
  commentDraft = null;
  stopDraftWatch();
  toast(T`评论已消失`, true);
}

// 回复 / 改的那条还在不在：拿到新的留言以后看一眼；写回复的时候每 8 秒也问一次数据库
function checkDraftTarget() {
  const d = commentDraft;
  if (!d || d.mode === 'new') return;
  const target = d.mode === 'reply' ? d.parentId : d.id;
  if (!state.comments.some((c) => c.id === target)) draftGone();
}

let draftWatch = 0;
function startDraftWatch() {
  stopDraftWatch();
  draftWatch = setInterval(async () => {
    const d = commentDraft;
    if (!d || d.mode === 'new') { stopDraftWatch(); return; }
    if (document.visibilityState !== 'visible') return;
    const target = d.mode === 'reply' ? d.parentId : d.id;
    const { data, error } = await sb.from('comments').select('id').eq('id', target);
    if (error || commentDraft !== d) return;
    if (!data.length) { draftGone(); refreshComments(); }
  }, 8000);
}

function stopDraftWatch() {
  clearInterval(draftWatch);
  draftWatch = 0;
}

async function submitComment(e) {
  e.preventDefault();
  const d = commentDraft;
  if (!d) return;
  const body = $('#commentForm').elements.body.value.trim();
  if (!body) { toast(T`先写点什么`, true); return; }
  await busy($('#commentSubmit'), async () => {
    let rows;
    try {
      if (d.mode === 'edit') {
        rows = await must(sb.from('comments').update({ body }).eq('id', d.id).select());
        if (!rows.length) throw new Error('comments_parent_fk'); // 改的那条已经没了（回复的原留言被删了）
      } else {
        const row = { board_id: state.boardId, body };
        if (d.mode === 'reply') row.parent_id = d.parentId;
        rows = await must(sb.from('comments').insert(row).select());
      }
    } catch (err) {
      if (errMsg(err) === T`评论已消失`) {
        draftGone();
        await refreshComments();
        return;
      }
      throw err;
    }
    commentDraft = null;
    stopDraftWatch();
    toast(d.mode === 'edit' ? T`改好了` : d.mode === 'reply' ? T`回复好了` : T`锐评成功`);
    await refreshComments();
    // 刚写好 / 改好的那条浮上来
    const id = rows?.[0]?.id;
    if (id) animateIn([$(`#comments .c-item[data-id="${CSS.escape(id)}"]`)], { y: 8 });
  });
}

async function deleteComment(btn) {
  const n = descendantsOf(btn.dataset.id, state.comments).length;
  if (!confirm(n ? T`删除你的这条评论？\n\n回复它的 ${n} 条留言也会一起删掉，不能恢复。` : T`删除你的这条评论？`)) return;
  await busy(btn, async () => {
    await must(sb.from('comments').delete().eq('id', btn.dataset.id));
    commentDraft = null;
    stopDraftWatch();
    toast(T`已删除`);
    await refreshComments();
  });
}

/* ---------- 消息（右上角的铃铛） ----------
   从上到下分三组：直接留在自己组里的言、直接回复自己的（别人之间互相回复不提醒）；好友（和同组的人）新排了什么；其他：网站更新了、开发者发来的消息（包括举报处理好了）、进组邀请、好友申请，网站主人还有别人写的反馈。
   只显示没看过的：点开一条，或者打开过那份更新的榜单，就不再显示；「全部已读」一次全部去掉。
   邀请和申请看过以后，答不答应还是在「组」「好友」里选 */
// 放进刚拿到的消息。拿不到的话留着以前的；force = 正开着消息页，要说清楚为什么没有
function setMessages({ data, error }, force = false) {
  if (!error) { state.messages = data; dropSeen(); } else {
    console.warn('消息加载失败', error);
    if (force || !state.messages?.now) state.messages = { error: errMsg(error) };
  }
}

// 去掉点开过的。刚点开时数据库可能还没记下，所以网页自己也记着
const seenKey = (kind, x) => [kind, x.id || x.board_id || x.from_user, x.created_at].join(' ');
function dropSeen() {
  const m = state.messages;
  const left = (kind) => (x) => !state.msgSeen.has(seenKey(kind, x));
  m.comments = m.comments.filter(left('comment'));
  m.invites = m.invites.filter(left('invite'));
  m.requests = m.requests.filter(left('request'));
  m.feedback = m.feedback.filter(left('feedback'));
  m.notices = m.notices.filter(left('notice'));
  // 刚注册的人还没有记录：现在就是最新的，不用告诉 TA 更新了
  if (!m.versions) readVersion();
}

// 这一版更新了什么：点「已更新到 …」时显示。每次更新和 index.html 里的版本号一起改；
// 这里的 version 前面带 v（index.html 里是 3.0，这里就是 v3.0）；对不上（只改了小地方，没写）就只说一句「一些小的改进和修复」
const WHATS_NEW = { version: 'v3.0', items: () => [
  [T`消息中心`, T`收到和你相关的内容提醒`],
  [T`NEW 标记`, T`上次看过以后别人新排的标签，左上角会有 NEW`],
  [T`添加和排序时间`, T`添加了标签的添加时间、排序时间`],
  [T`反馈`, T`在「设置 → 反馈」里，有建议或者问题可以直接告诉开发者`],
] };
function openNews() {
  const items = WHATS_NEW.version === APP_VERSION ? WHATS_NEW.items() : [];
  setHtml($('#newsBody'), `<div class="sheet-head"><h2 id="newsTitle">${T`已更新到 ${esc(APP_VERSION)}`}</h2>
      <button type="button" class="icon-btn" data-close aria-label="${T`关闭`}">×</button></div>
    ${items.length ? `<dl class="news">${items.map(([name, text]) => `<div><dt>${name}</dt><dd>${text}</dd></div>`).join('')}</dl>` : `<p class="news">${T`一些小的改进和修复`}</p>`}
    <button type="button" class="primary news-ok" data-close autofocus>${T`知道了`}</button>`);
  openSheet($('#newsDialog'));
}
// 开发者发来的消息：点开看全文，和更新细节用同一个弹窗
const noticeTitle = (n) => (n.kind === 'report' ? T`举报处理结果` : T`开发者发来的消息`);
const noticeText = (n) => (n.kind === 'report' ? T`你举报的 @${n.body} 违反了规则，已经处理了。谢谢你的举报！` : n.body);
let openedNotice = null; // 正在看的那条；没有就是在看更新细节
function openNotice(id) {
  const n = state.messages.notices.find((x) => x.id === id);
  if (!n) return;
  openedNotice = id;
  setHtml($('#newsBody'), `<div class="sheet-head"><h2 id="newsTitle">${noticeTitle(n)}</h2>
      <button type="button" class="icon-btn" data-close aria-label="${T`关闭`}">×</button></div>
    <div class="news"><p class="notice-text">${esc(noticeText(n))}</p>
      <time class="msg-time" datetime="${esc(n.created_at)}">${dateTime(n.created_at, true)}</time>
      ${n.kind === 'text' ? `<p class="muted small">${T`想回复的话，可以在「设置 → 反馈」里写`}</p>` : ''}</div>
    <button type="button" class="primary news-ok" data-close autofocus>${T`知道了`}</button>`);
  openSheet($('#newsDialog'));
}

// 关掉弹窗：这条消息就算看过了
function closeNews() {
  const id = openedNotice;
  openedNotice = null;
  if (!state.messages?.now) return;
  if (id) { readMessage('notice', id); return; }
  if (!isNewVersion()) return;
  readVersion();
  renderChrome();
}

// 「已更新到 …」：这个版本还没告诉过 TA
const isNewVersion = () => !!APP_VERSION && !state.msgSeen.has(APP_VERSION) && !state.messages.versions.includes(APP_VERSION);
async function readVersion() {
  const m = state.messages;
  m.versions = [...(m.versions || []), APP_VERSION];
  state.msgSeen.add(APP_VERSION);
  if (!APP_VERSION) return;
  const { error } = await sb.rpc('read_version', { v: APP_VERSION });
  if (error) console.warn('没能记下看过这个版本了', error);
}

// 打开过这份榜单：里面的更新都算看过了（数据库那边 open_list 已经记下）
function listSeen(id) {
  const m = state.messages;
  if (m?.now) m.updates = m.updates.filter((r) => r.list_id !== id);
}

// 三组消息，每组里新的在前。好友新排的：一个人合成一条，下面按榜单分开写
function messageGroups() {
  const m = state.messages;
  if (!m?.now) return [];
  const bold = (text) => `<b>${esc(text)}</b>`;
  const who = (id) => bold(nameOf(id));
  const where = (id) => esc(whereOf(id));
  const groupBy = (rows, key) => {
    const map = new Map();
    rows.forEach((r) => (map.get(r[key]) || map.set(r[key], []).get(r[key])).push(r));
    return [...map.values()];
  };
  const newest = (x, y) => y.at.localeCompare(x.at);
  const updates = [...m.updates].sort((x, y) => y.ranked_at.localeCompare(x.ranked_at));
  return [
    { key: 'comments', title: T`留言和回复`, items: m.comments.map((c) => ({ kind: 'comment', id: c.id, board: c.board_id, user: c.author_id, at: c.created_at,
      title: c.to_me ? T`${who(c.author_id)} 在「${where(c.board_id)}」回复了你` : T`${who(c.author_id)} 在「${where(c.board_id)}」留言`, body: c.body })).sort(newest) },
    { key: 'updates', title: T`标签更新`, items: groupBy(updates, 'ranked_by').map((rows) => ({ kind: 'update', user: rows[0].ranked_by, at: rows[0].ranked_at,
      title: T`${who(rows[0].ranked_by)} 最近有 ${rows.length} 条更新`,
      lists: groupBy(rows, 'list_id').map((part) => {
        const list = state.lists.find((l) => l.id === part[0].list_id);
        return { board: part[0].board_id, list: part[0].list_id, count: part.length,
          name: `${where(part[0].board_id)}${list ? ` · ${esc(list.name)}` : ''}`, body: part.map((r) => r.name).join(T`、`) };
      }) })) },
    { key: 'others', title: T`其他消息`, items: [...(isNewVersion() ? [{ kind: 'version', icon: UPDATE_ICON, title: T`已更新到 ${bold(APP_VERSION)}`, body: T`点开看看更新了什么` }] : []),
    ...m.notices.map((n) => ({ kind: 'notice', id: n.id, icon: NOTICE_ICON, at: n.created_at, title: bold(noticeTitle(n)), body: noticeText(n) })), ...[...m.invites.map((i) => ({ kind: 'invite', id: i.board_id, board: i.board_id, user: boardOf(i.board_id)?.leader_id, at: i.created_at,
      title: T`${who(boardOf(i.board_id)?.leader_id)} 邀请你加入「${where(i.board_id)}」`, body: T`点这里去「组」里选择加入或拒绝` })),
    ...m.requests.map((r) => ({ kind: 'request', id: r.from_user, user: r.from_user, at: r.created_at,
      title: T`${who(r.from_user)} 想加你为好友`, body: T`点这里去「好友」里同意或拒绝` })),
    ...m.feedback.map((f) => ({ kind: 'feedback', id: f.id, person: feedbackFrom(f), at: f.created_at, body: f.body,
      title: f.about_owner ? T`${bold(displayName(feedbackFrom(f)))} 举报了你` : f.about ? T`${bold(displayName(feedbackFrom(f)))} 举报了 ${bold(displayName(reportedIn(f)))}` : T`${bold(displayName(feedbackFrom(f)))} 发来反馈` }))].sort(newest)] },
  ].filter((g) => g.items.length);
}

// 几条消息：好友的更新一个人算一条
const unreadCount = () => messageGroups().reduce((sum, g) => sum + g.items.length, 0);

// 每组先显示最近几条，其他的点「展开 N 条」；不然留言一多，下面两组要翻很久
const MSG_FIRST = 5;
const msgMore = new Set(); // 展开了的组

function messageHtml(x) {
  const time = x.at ? `<time class="msg-time" datetime="${esc(x.at)}">${dateTime(x.at, true)}</time>` : '';
  const go = (y) => `data-act="msg-go" data-kind="${x.kind}" data-id="${esc(y.id || '')}" data-board="${esc(y.board || '')}" data-list="${esc(y.list || '')}"`;
  const ava = x.icon ? `<span class="ava" aria-hidden="true">${x.icon}</span>` : avatarHtml(x.person || profileOf(x.user));
  if (x.kind !== 'update') {
    return `<button type="button" class="msg" ${go(x)}>${ava}
      <span class="msg-text"><span class="msg-title">${x.title}</span><span class="msg-body">${esc(x.body)}</span>${time}</span></button>`;
  }
  // 好友的更新：一份榜单一行，点哪行打开哪份；点上面的名字打开最近更新的那份
  const part = (y) => `<button type="button" class="msg-part" ${go(y)}>
      <span class="msg-text"><span class="msg-title">${T`在榜单「${y.name}」中更新了 ${y.count} 条`}</span><span class="msg-body">${esc(y.body)}</span></span>${CHEVRON}</button>`;
  return `<div class="msg msg-friend"><button type="button" class="msg-top" ${go(x.lists[0])}>${ava}
      <span class="msg-text"><span class="msg-title">${x.title}</span>${time}</span></button>
      <div class="msg-parts">${x.lists.map(part).join('')}</div></div>`;
}

// 一条消息都没有：随机说一句。每次打开消息换一句，开着的时候不变
let msgEmpty = '';
const pickMsgEmpty = () => { msgEmpty = pick([T`没有新东西了`, '🕸️🕸️🕸️', T`空`, T`没有最新消息`, T`作者怎么还没更新`].filter((x) => x !== msgEmpty)); };

function renderMessages() {
  const m = state.messages;
  const groups = messageGroups();
  const groupHtml = (g) => {
    const open = msgMore.has(g.key);
    const fold = Math.max(0, g.items.length - MSG_FIRST);
    const shown = open ? g.items : g.items.slice(0, MSG_FIRST);
    return `<section class="msg-group" data-group="${g.key}" aria-labelledby="msg-${g.key}"><h3 class="msg-head" id="msg-${g.key}">${g.title}</h3>
      <div class="msg-list">${shown.map(messageHtml).join('')}${fold ? `<button type="button" class="msg-more" data-act="msg-more" data-group="${g.key}" aria-expanded="${open}">${open ? T`收起` : T`展开 ${fold} 条`}</button>` : ''}</div></section>`;
  };
  let body;
  if (!m) body = `<p class="empty-note">${T`加载中…`}</p>`;
  else if (m.error) body = `<p class="empty-note">${T`加载失败：${esc(m.error)}`}</p>`;
  else if (!groups.length) body = `<p class="msg-empty">${msgEmpty}</p>`;
  else body = groups.map(groupHtml).join('');
  setHtml($('#msgBody'), `<div class="sheet-head"><h2 id="msgTitle">${T`消息`}</h2>
      ${groups.length ? `<button type="button" class="ghost small-btn msg-all" data-act="msg-read">${T`全部已读`}</button>` : ''}
      <button type="button" class="icon-btn" data-close autofocus aria-label="${T`关闭`}">×</button></div>${body}`);
}

// 「展开 N 条」「收起」。键盘的位置：展开以后放到新出来的第一条上，收起以后留在这个按钮上
function foldMessages(key) {
  const open = !msgMore.has(key);
  if (open) msgMore.add(key); else msgMore.delete(key);
  renderMessages();
  const box = $(`#msgBody .msg-group[data-group="${key}"]`);
  const row = open ? box?.querySelectorAll('.msg')[MSG_FIRST] : box?.querySelector('.msg-more');
  (row?.matches('button') ? row : row?.querySelector('button'))?.focus({ preventScroll: true });
  if (!open) row?.scrollIntoView({ block: 'center' }); // 列表变短了，别跳到别的地方去
}

// 消息里有页面还不知道的组、榜单、人、邀请、申请（刚建的、刚发来的）：重新拿一次名单，
// 不然只能写「某个组」，点过去「组」「好友」里也还没有
async function knowMessages() {
  const m = state.messages;
  if (!m?.now) return;
  if ([...m.comments, ...m.updates, ...m.invites].every((x) => boardOf(x.board_id) && (!x.list_id || state.lists.some((l) => l.id === x.list_id))
    && [x.author_id, x.ranked_by].every((id) => !id || profileOf(id)))
    && m.invites.every((x) => myInvites().some((i) => i.board_id === x.board_id))
    && m.requests.every((x) => incoming().some((r) => r.from_user === x.from_user))) return;
  const user = state.user?.id;
  const basics = await fetchBasics();
  if (user && user === state.user?.id) Object.assign(state, basics);
}

async function openMessages() {
  closeMenus();
  msgMore.clear();
  pickMsgEmpty();
  renderMessages(); // 先显示已经拿到的，再拿最新的
  openSheet($('#msgDialog'));
  $('#msgDialog').scrollTop = 0;
  const user = state.user?.id;
  const res = await sb.rpc('my_messages');
  if (user !== state.user?.id) return;
  setMessages(res, true);
  await knowMessages().catch((e) => console.warn(e));
  if (user !== state.user?.id) return;
  if ($('#msgDialog').open) renderMessages();
  renderChrome();
}

// 点开了一条留言、邀请、申请或者反馈
async function readMessage(kind, id) {
  const m = state.messages;
  const x = { comment: m.comments, invite: m.invites, request: m.requests, feedback: m.feedback, notice: m.notices }[kind].find((r) => (r.id || r.board_id || r.from_user) === id);
  if (!x) return;
  state.msgSeen.add(seenKey(kind, x));
  dropSeen();
  renderChrome();
  const { error } = await sb.rpc('read_message', { what: kind, which: id });
  if (error) console.warn('没能记下这条消息看过了', error);
}

async function readAllMessages() {
  const user = state.user?.id;
  if (isNewVersion()) await readVersion();
  const { error } = await sb.rpc('read_messages', { until: state.messages.now });
  if (user !== state.user?.id) return;
  if (error) { toast(errMsg(error), true); return; }
  Object.assign(state.messages, { comments: [], updates: [], invites: [], requests: [], feedback: [], notices: [] });
  renderMessages();
  renderChrome();
  $('#msgBody [data-close]').focus({ preventScroll: true }); // 「全部已读」按钮没了
}

// 页面开着的时候，隔一会儿看看有没有新消息
async function checkMessages() {
  if (document.visibilityState !== 'visible' || !state.loaded || !state.me || editing || $('#msgDialog').open) return;
  const user = state.user?.id;
  const res = await sb.rpc('my_messages');
  if (user !== state.user?.id) return;
  const kinds = res.data?.limits || [];
  if (kinds.includes('ban')) { await leaveBanned(); return; }
  if (res.data && String(kinds) !== String(state.limited[user] || []) && !$$('dialog[open]').length) { loadAll(); return; } // 刚被限制，或者刚解除
  setMessages(res);
  await knowMessages().catch((e) => console.warn(e));
  renderChrome();
}

// 点一条消息：留言跳到那一条，新排的打开那份榜单，邀请去「组」，申请去「好友」，反馈去管理页面，
// 「已更新到 …」和开发者发来的消息弹出来看，关掉以后才不再显示
async function goMessage(btn) {
  const { kind, id, board, list } = btn.dataset;
  if (kind === 'version') { openNews(); return; }
  if (kind === 'notice') { openNotice(id); return; }
  if (kind === 'feedback') { // 管理页面列出来以后才算看过
    const page = `admin.html#${state.messages.feedback.find((f) => f.id === id)?.about ? 'reports' : 'feedback'}`;
    if (!window.open(page, '_blank')) location.href = page;
    return;
  }
  if (kind !== 'update') readMessage(kind, id);
  if (kind === 'invite') { openSettings('groups'); return; }
  if (kind === 'request') { openFriends(); return; }
  if (!canSee(board)) { toast(T`没有找到这个组（也可能是没有权限看）`, true); return; }
  closeSheet($('#msgDialog'));
  const same = board === state.boardId;
  if (kind === 'comment') {
    commentFocus = id;
    if (!same) { goToBoard(board); return; }
    await refreshComments();
    focusComment();
    return;
  }
  if (same) {
    if (list === listId) visitList(list); else chooseList(list);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    refreshRestaurants().catch((e) => console.warn(e)); // 页面打开以后才排的也显示出来
    return;
  }
  wantListName = state.lists.find((l) => l.id === list)?.name || wantListName;
  goToBoard(board);
}

/* ---------- 删除 / 放回待评 ---------- */
async function deleteRestaurant(btn) {
  const r = byId(detailId);
  if (!r || !confirm(T`删除「${r.name}」？图片和别人的投票也会一起删掉，不能恢复。`)) return;
  await busy(btn, async () => {
    await must(sb.from('restaurants').delete().eq('id', r.id));
    closeSheet($('#detailDialog'));
    dropRow(r.id);
    toast(T`已删除`);
    renderAll();
    removePhotoFiles(r.photos || []);
  });
}

async function unrank(btn) {
  const r = byId(detailId);
  if (!r) return;
  await busy(btn, async () => {
    await must(sb.rpc('save_ranking', { items: [{ id: r.id, level: null }] }));
    closeSheet($('#detailDialog'));
    toast(T`「${r.name}」放回待评区了`);
    await refreshRestaurants();
  });
}

/* ---------- 事件 ---------- */
function bindEvents() {
  // 左上角的榜单下拉框
  $('#listBtn').addEventListener('click', toggleListMenu);
  $('#listMenu').addEventListener('click', (e) => {
    const b = e.target.closest('[data-list]');
    if (b) chooseList(b.dataset.list);
  });
  document.addEventListener('click', (e) => {
    if (!$('#listMenu').hidden && !e.target.closest('.brand')) closeListMenu();
    if (!$('#friendsMenu').hidden && !e.target.closest('.friends')) closeFriendsMenu();
    if (!$('#pressMenu').hidden) closePressMenu();
  });
  $('#comments').addEventListener('pointerdown', onPressDown);
  $('#comments').addEventListener('contextmenu', (e) => { if (press?.touch) e.preventDefault(); }); // 手机长按：不要出系统的菜单
  window.addEventListener('scroll', closePressMenu, { passive: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });

  // 组下拉框；点好友：去看这个人的主页
  document.addEventListener('click', stopWrites, true);
  document.addEventListener('submit', stopWrites, true);
  document.head.append(Object.assign(document.createElement('style'), { textContent: `.read-only :is(${WRITES}) { opacity: .4; }` }));

  $('#friendsBtn').addEventListener('click', toggleFriendsMenu);
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-go-board]');
    if (g) { closeFriendsMenu(); goToBoard(g.dataset.goBoard); return; }
    const b = e.target.closest('[data-go-user]');
    if (b && !b.disabled) goHomeOf(b.dataset.goUser);
    const x = e.target.closest('[data-limited]');
    if (x) explainLimit(x.dataset.limited);
    const s = e.target.closest('[data-profile]'); // 组名旁边、留言旁边的头像：看这个人的统计
    if (s) openProfile(s.dataset.profile);
  });
  $('#profileDialog').addEventListener('close', () => { profileId = null; });
  // 浏览器的「返回 / 前进」：网址里的 ?g= 变了，换成对应的组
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
  // 拖标签、拖图片排序的时候不让页面跟着滚
  document.addEventListener('touchmove', (e) => { if (drag?.active || photoDrag?.active) e.preventDefault(); }, { passive: false });

  // 各种按钮（data-act）
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (act === 'home') {
      if (state.me) goHomeOf(state.me.id);
      else { closeAllSheets(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    }
    else if (act === 'add') state.visit ? openGroupDialog() : openEditor();
    else if (act === 'group-new') openGroupDialog();
    else if (act === 'settings') openSettings();
    else if (act === 'messages') openMessages();
    else if (act === 'msg-go') goMessage(b);
    else if (act === 'msg-more') foldMessages(b.dataset.group);
    else if (act === 'msg-read') readAllMessages();
    else if (act === 'lang') setLang(b.dataset.lang);
    else if (act === 'login') openAuth('login');
    else if (act === 'edit') { const r = byId(detailId); closeSheet($('#detailDialog')); openEditor(r); }
    else if (act === 'unrank') unrank(b);
    else if (act === 'delete') deleteRestaurant(b);
    else if (act === 'logout') { closeAllSheets(); sb.auth.signOut().then(() => toast(T`已退出`)); }
    else if (act === 'copylink') copyLink();
    else if (act === 'password') openPassword();
    else if (act === 'avatar') $('#avatarInput').click();
    else if (act === 'avatar-view') openAvatar(b.dataset.id);
    else if (act === 'report') openReport(b.dataset.id, { comment: b.dataset.comment, item: b.dataset.item });
    else if (act === 'rename') startRename();
    else if (act === 'rename-cancel') cancelRename();
    else if (act === 'list-add') openListDialog();
    else if (act === 'friends') openFriends();
    else if (act === 'groups') openSettings('groups');
    else if (act === 'group') openGroup(state.boardId);
    else if (act === 'set-friends') setSettingsView('friends');
    else if (act === 'set-groups') setSettingsView('groups');
    else if (act === 'set-group') openGroup(b.dataset.id);
    else if (act === 'fr-add') busy(b, () => askFriend(profileOf(b.dataset.id).username));
    else if (act === 'fr-requests') setRequests(b, b.dataset.value === 'on');
    else if (act === 'fr-accept' || act === 'fr-decline') act1(b, () => must(sb.rpc('answer_friend_request', { requester: b.dataset.id, accept: act === 'fr-accept' })), act === 'fr-accept' ? T`你们现在是好友了` : T`已拒绝`);
    else if (act === 'fr-cancel') act1(b, () => must(sb.from('friend_requests').delete().eq('to_user', b.dataset.id)), T`已撤回`);
    else if (act === 'fr-open') toggleFriend(b.dataset.id);
    else if (act === 'fr-more') openFriendMenu(b);
    else if (act === 'fr-remark') startRemark(b.dataset.id);
    else if (act === 'fr-remark-cancel') { remarkOf = null; renderSettings(); }
    else if (act === 'fr-remove') { closeFriendMenu(); removeFriend(b); }
    else if (act === 'inv-accept' || act === 'inv-decline') answerInvite(b, act === 'inv-accept');
    else if (act === 'grp-invite') setSettingsView('invite');
    else if (act === 'inv-send') act1(b, () => must(sb.rpc('invite_to_group', { b: settingsGroup, invitee: b.dataset.id })), T`邀请发出去了，等对方答应`);
    else if (act === 'inv-cancel') act1(b, () => must(sb.from('group_invites').delete().eq('board_id', settingsGroup).eq('user_id', b.dataset.id)), T`已撤回`);
    else if (act === 'grp-vis') { const closed = b.dataset.value === 'closed'; if (closed !== isClosed(settingsGroup)) saveGroup(b, { closed }); }
    else if (act === 'kick' || act === 'kick-cancel') { kicking = act === 'kick' ? b.dataset.id : null; renderSettings(); }
    else if (act === 'kick-keep' || act === 'kick-drop') kickMember(b, act === 'kick-keep');
    else if (act === 'grp-leave') leaveGroup(b);
    else if (act === 'grp-delete') deleteGroup(b);
    else if (act === 'set-comments') setSettingsView('comments');
    else if (act === 'set-back') setSettingsView(b.dataset.view || 'main');
    else if (act === 'set-photos') { setSettingsView('photos'); if (!shrinkJob) scanBigPhotos(); }
    else if (act === 'shrink-start') runShrink();
    else if (act === 'shrink-stop') { if (shrinkJob) shrinkJob.stop = true; b.disabled = true; b.textContent = T`这张压完就停`; }
    else if (act === 'set-backup') { setSettingsView('backup'); if (!backupJob) scanBackup(); }
    else if (act === 'set-feedback') setSettingsView('feedback');
    else if (act === 'backup-json') exportBackup();
    else if (act === 'backup-zip') runBackupZip();
    else if (act === 'backup-stop') { if (backupJob) backupJob.stop = true; b.disabled = true; b.textContent = T`正在停下…`; }
    else if (act === 'list-rename') startListRename(b.dataset.id);
    else if (act === 'list-rename-cancel') { listEditing = null; renderSettings(); }
    else if (act === 'list-delete') deleteList(b);
    else if (act === 'cm-edit') { Object.assign(settingsData, { editingId: b.dataset.id, editText: null }); renderSettings(); $('#cmEditForm textarea')?.focus(); }
    else if (act === 'cm-edit-cancel') { Object.assign(settingsData, { editingId: null, editText: null }); renderSettings(); }
    else if (act === 'cm-delete-one') deleteMyComments([b.dataset.id], b);
    else if (act === 'cm-delete') deleteMyComments([...settingsData.selected], b);
    else if (act === 'cm-go') goComment(b.dataset.id);
    else if (act === 'comment') startComment();
    else if (act === 'comment-reply') startReply(b.dataset.id);
    else if (act === 'comment-cancel') cancelComment();
    else if (act === 'comment-edit') editComment(b.dataset.id);
    else if (act === 'comment-delete') deleteComment(b);
  });

  // 弹窗：× 关闭、点背景关闭；按 Esc 或手机的「返回」也带动画关
  $$('dialog').forEach((dlg) => {
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      if ($('#friendMenu')) closeFriendMenu(); else closeSheet(dlg); // 好友的三个点菜单开着：Esc 先关菜单
    });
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
    const v = e.target.closest('.vote');
    if (v && !v.disabled) castVote(v);
  });
  // 细节关掉：把里面的图片清掉（大图很占内存）
  $('#detailDialog').addEventListener('close', () => {
    detailId = null;
    detailCarousel = null;
    $('#detailBody').innerHTML = '';
  });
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
    if (rm) return removePhoto(rm.dataset.rmPhoto);
    const re = e.target.closest('[data-retry]');
    if (re) retryPhoto(re.dataset.retry);
  });
  $('#photoSlots').addEventListener('pointerdown', onPhotoDown);
  $('#photoSlots').addEventListener('contextmenu', (e) => { if (e.target.closest('.photo-slot')) e.preventDefault(); });
  $('#photoInput').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    await addPhotos(files);
  });
  $('#editDialog').addEventListener('close', () => {
    const f = form;
    if (!f) return;
    if (!f.saved) discardUploads(f); // 没保存就关了：刚传上去的图删掉
    else f.photos.forEach((p) => p.kind === 'new' && p.preview && URL.revokeObjectURL(p.preview));
    form = null;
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

  // 添加榜单
  $('#listForm').addEventListener('submit', submitListDialog);
  $('#groupForm').addEventListener('submit', submitGroupDialog);

  // 举报
  $('#reportDialog').addEventListener('submit', sendReport);
  $('#reportDialog').addEventListener('input', (e) => {
    report.text = e.target.value;
    $('#reportForm .count').textContent = `${report.text.length}/${MAX_FEEDBACK}`;
  });

  // 设置：加好友、建组、改名，榜单改名、添加，评论多选、改
  $('#settingsDialog').addEventListener('submit', (e) => {
    if (e.target.id === 'listRenameForm') saveListRename(e);
    else if (e.target.id === 'friendAddForm') sendFriendRequest(e);
    else if (e.target.id === 'remarkForm') saveRemark(e);
    else if (e.target.id === 'groupAddForm') addGroup(e);
    else if (e.target.id === 'groupNameForm') saveGroupName(e);
    else if (e.target.id === 'listAddForm') addListInline(e);
    else if (e.target.id === 'cmEditForm') saveMyComment(e);
    else if (e.target.id === 'feedbackForm') sendFeedback(e);
  });
  // 点别处、滚动好友列表：关掉三个点的菜单
  document.addEventListener('click', (e) => { if (!e.target.closest('#friendMenu, [data-act="fr-more"]')) closeFriendMenu(); });
  $('#settingsDialog').addEventListener('scroll', closeFriendMenu, { capture: true, passive: true });
  $('#settingsDialog').addEventListener('input', (e) => {
    if (e.target.closest('#listRenameForm') && listEditing) listEditing.text = e.target.value;
    if (e.target.id === 'inviteSearch') filterInvite();
    if (e.target.closest('#friendAddForm')) showAddErr('');
    if (e.target.closest('#feedbackForm')) {
      feedbackDraft = e.target.value;
      $('#feedbackForm .count').textContent = `${feedbackDraft.length}/${MAX_FEEDBACK}`;
    }
    if (e.target.closest('#cmEditForm') && settingsData) {
      settingsData.editText = e.target.value;
      $('#cmEditForm .count').textContent = `${e.target.value.length}/${MAX_COMMENT}`;
    }
  });
  $('#settingsDialog').addEventListener('change', (e) => {
    const d = settingsData;
    if (!d) return;
    if (e.target.id === 'cmAll') {
      d.selected = e.target.checked ? new Set(d.mine.map((c) => c.id)) : new Set();
      renderSettings();
    } else if (e.target.dataset.cm) {
      if (e.target.checked) d.selected.add(e.target.dataset.cm); else d.selected.delete(e.target.dataset.cm);
      renderSettings();
    }
  });
  $('#newsDialog').addEventListener('close', closeNews);
  $('#settingsDialog').addEventListener('close', () => {
    settingsView = 'main';
    settingsData = null;
    listEditing = null;
    openFriend = null;
    remarkOf = null;
    closeFriendMenu();
    if (shrinkJob) shrinkJob.stop = true; // 正在压缩图片：这张压完就停
    shrinkJob = null;
    if (backupJob) backupJob.stop = true; // 正在打包备份：停下，不要了
    backupJob = null;
  });

  // 留言框：发布 / 保存，打字时更新字数（重新画的时候字也不会丢）
  $('#comments').addEventListener('submit', (e) => { if (e.target.id === 'commentForm') submitComment(e); });
  $('#comments').addEventListener('input', (e) => {
    if (!commentDraft || e.target.name !== 'body') return;
    commentDraft.text = e.target.value;
    $('#commentForm .count').textContent = `${e.target.value.length}/${MAX_COMMENT}`;
  });

  // 回到页面时，如果超过 30 秒没刷新，就拿一次最新数据（别的组员可能刚改过）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.loaded || editing || drag || photoDrag) return; // 第一次还没加载完的不算
    if ($$('dialog[open]').length) return;
    if (Date.now() - state.loadedAt > 30000) loadAll();
  });
  setInterval(checkMessages, 60000);
}

init();
