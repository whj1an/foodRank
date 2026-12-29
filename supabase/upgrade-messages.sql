-- 锐评 · 升级到 3.0：消息、「NEW」标记、反馈和管理页面（数据库第 6 版）
--
-- 已经在用的库运行这份：在 Supabase SQL Editor 里整份运行一次（要先运行过 upgrade-limits.sql）。
-- 全部成功才会生效，中间出错就什么都不变。只新加东西，不改也不删现有的账号、组、标签、留言；
-- 运行完旧版网页照样能用，所以先运行这份，再把新版网页（3.0）传上去。
--
-- 会做这些：
--   1. 记下每个人上次什么时候看的每份榜单，用来标「NEW」（只有自己的网页会用到，别人查不到）
--   2. 消息：别人的留言和回复、好友新排的标签、进组邀请和好友申请。都是从现有的表里现算的，不另外存；
--      只记下每个人什么时候点了「全部已读」、单独点开过哪几条、看过哪几个版本的「已更新到 …」
--   3. 反馈和举报：登录的人都能在设置里写反馈、在别人的资料里举报，只有网站主人看得到
--   4. 管理页面 admin.html（以前的 invite.html）：看每个人的用量，让某个人受限（只能看）或者封禁（登录不了），处理举报，删除用户。只有网站主人能用
-- 从运行这份的时候开始算：以前的留言和排序不会一下子全变成没看过的。
begin;

do $$
begin
  if to_regclass('public.signup_invites') is null then
    raise exception '请先运行 supabase/upgrade-limits.sql';
  end if;
  if to_regclass('public.list_visits') is not null then
    raise exception '这份升级已经运行过了，不用再运行';
  end if;
end;
$$;

-- ---------- 消息和 NEW ----------

-- 看得到内容的组：规则和以前一样，只是「自己在哪些组」整个查询只算一次（以前每个组都算一遍，组多了就慢）。
-- 每次读数据都要用它，所以要快
create or replace function public.visible_boards()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(id), '{}')
    from public.boards
   where id = any ((select public.my_boards())::uuid[])
      or (not closed and id in (select board_id from public.board_members
                                 where user_id = any ((select public.my_friends())::uuid[])));
$$;

-- 看得到名字和头像的人：规则和以前一样，只是边找边去重（以前是全部找出来再排序，留言多了就慢）
create or replace function public.visible_users()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  with b as materialized (select public.visible_boards() as ids)
  select coalesce(array_agg(x.u), '{}')
    from (
      select auth.uid() as u
      union select unnest(public.my_friends())
      union select to_user from public.friend_requests where from_user = auth.uid()
      union select from_user from public.friend_requests where to_user = auth.uid()
      union select m.user_id from public.board_members m, b where m.board_id = any (b.ids)
      union select r.created_by from public.restaurants r, b where r.board_id = any (b.ids)
      union select r.ranked_by from public.restaurants r, b where r.board_id = any (b.ids)
      union select c.author_id from public.comments c, b where c.board_id = any (b.ids)
    ) x
   where x.u is not null;
$$;

-- 删图之前问「还有没有标签在用这张图」：答案和以前一样，只是改成一定用索引找（原因见 file_in_use）
create or replace function public.photo_used(src text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select (select count(*) from public.restaurants
           where photos @> jsonb_build_array(jsonb_build_object('src', photo_used.src))) > 0;
$$;

-- 消息每分钟都要查一次「最近的留言和排序」，按时间找，不用把组里的全翻一遍；后两个是管理页面删除用户时用的
create index comments_board_created_idx on public.comments (board_id, created_at);
create index restaurants_board_ranked_idx on public.restaurants (board_id, ranked_at);
create index restaurants_created_by_idx on public.restaurants (created_by);
create index restaurants_ranked_by_idx on public.restaurants (ranked_by);

-- 每个人上次什么时候看的每份榜单。谁看过谁的榜单是私事：只读得到自己的，只能用 open_list() 记
--   seen_at   = 最近一次打开（或者刷新）
--   new_since = 这次来之前最后一次看的时间；在这之后排的就是「NEW」
create table public.list_visits (
  user_id   uuid not null references public.profiles (id) on delete cascade,
  list_id   uuid not null references public.lists (id) on delete cascade,
  seen_at   timestamptz not null default now(),
  new_since timestamptz not null,
  primary key (user_id, list_id)
);
create index list_visits_list_id_idx on public.list_visits (list_id);

-- 每个人上次点「全部已读」的时间：在这之后来的是没看过的。还没有记录 = 都没看过
--   versions = 看过哪几个版本的「已更新到 …」（最近 20 个）
create table public.message_reads (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  read_at timestamptz not null default now(),
  versions text[] not null default '{}'
);

-- 「全部已读」以后单独点开过的消息。ref = 留言的 id、邀请进的组的 id、申请加好友的人的 id、反馈的 id。
-- 榜单更新不用记：打开过那份榜单就算看过了（list_visits）
create table public.message_seen (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind    text not null check (kind in ('comment', 'invite', 'request', 'feedback')),
  ref     uuid not null,
  seen_at timestamptz not null default now(),
  primary key (user_id, kind, ref)
);

alter table public.list_visits   enable row level security;
alter table public.message_reads enable row level security;
alter table public.message_seen  enable row level security;
revoke all on public.list_visits, public.message_reads, public.message_seen from anon, authenticated;
grant select on public.list_visits, public.message_reads, public.message_seen to authenticated;
create policy "list_visits: 自己的" on public.list_visits
  for select to authenticated using (user_id = (select auth.uid()));
create policy "message_reads: 自己的" on public.message_reads
  for select to authenticated using (user_id = (select auth.uid()));
create policy "message_seen: 自己的" on public.message_seen
  for select to authenticated using (user_id = (select auth.uid()));

-- 从什么时候开始看得到这个组：自己进组的时间；好友的组，是和组里的人成为好友（或者好友进组）的时间。
-- 在这之前的东西不算新的，不然刚加一个好友，TA 以前排的全都会冒出来
create function public.known_since(b uuid)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select m.created_at from public.board_members m where m.board_id = b and m.user_id = auth.uid()),
    (select min(greatest(f.created_at, m.created_at))
       from public.friendships f
       join public.board_members m on m.user_id = case when f.user_a = auth.uid() then f.user_b else f.user_a end
      where auth.uid() in (f.user_a, f.user_b) and m.board_id = b));
$$;

-- 打开一份榜单时调用：记下「现在看过了」，返回这个组每份榜单从什么时候开始算新的：{ 榜单 id: 时间 }。
-- 离上一次超过 30 分钟才算又来了一次；30 分钟以内刷新、来回切换，NEW 不会马上消失
create function public.open_list(l uuid)
returns jsonb
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  b uuid;
begin
  select board_id into b from public.lists where id = l;
  if b is null or not public.can_view(b) then
    return '{}';
  end if;
  insert into public.list_visits as v (user_id, list_id, seen_at, new_since)
  values (me, l, now(), coalesce(public.known_since(b), now()))
  on conflict (user_id, list_id) do update
    set new_since = case when v.seen_at < now() - interval '30 minutes' then v.seen_at else v.new_since end,
        seen_at = now();
  return (
    select jsonb_object_agg(x.id, case when v.list_id is null then coalesce(public.known_since(b), now())
                                       when v.seen_at < now() - interval '30 minutes' then v.seen_at
                                       else v.new_since end)
      from public.lists x left join public.list_visits v on v.list_id = x.id and v.user_id = me
     where x.board_id = b);
end;
$$;

-- 被处罚的人；没有这一行 = 正常。自己只读得到自己的，只能用 set_limits() 改。两种处罚，可以同时有：
--   limited_at = 什么时候受限的。受限 = 完全只能看：什么都不能加、改、删，也不能投票、留言、加删好友、建组进组退组；还能写反馈。
--                昵称和头像也变回默认的，原来的先放在 nickname、avatar 里，解除的时候换回去
--   banned_at  = 什么时候封禁的。封禁 = 登录不了；已经登录的也什么都看不到、改不了
-- 两种都有了，才能删除这个用户（见 clear_user）
create table public.user_limits (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  limited_at timestamptz,
  banned_at  timestamptz,
  nickname   text,
  avatar     text,
  constraint user_limits_some_check check (limited_at is not null or banned_at is not null)
);
alter table public.user_limits enable row level security;
revoke all on public.user_limits from anon, authenticated;
grant select on public.user_limits to authenticated;
create policy "user_limits: 自己的" on public.user_limits
  for select to authenticated using (user_id = (select auth.uid()));

-- 自己是不是被处罚了（受限或者封禁）；是不是被封禁了
create function public.is_limited()
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.user_limits where user_id = auth.uid());
$$;
create function public.is_banned()
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.user_limits where user_id = auth.uid() and banned_at is not null);
$$;

-- 看得到的人里面，哪些被处罚了：主页和卡片上会写。返回 { 用户 id: ["limit", "ban"] }，limit = 受限，ban = 封禁
create function public.limited_users()
returns jsonb
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(jsonb_object_agg(user_id, array_remove(array[case when limited_at is not null then 'limit' end,
                                                               case when banned_at is not null then 'ban' end], null)), '{}')
    from public.user_limits
   where user_id = any ((select public.visible_users())::uuid[]);
$$;

-- 反馈和举报：网页碰不到这张表，写用 send_feedback()，网站主人看用 all_feedback()、删用 delete_feedback()。
--   version = 写的时候用的是哪一版网页
--   about   = 举报的是谁；空的 = 普通的反馈。被举报的人查不到
--   about_was = 被举报的人当时的用户名（有这个的就是举报）；TA 的账号删掉以后 about 会变成空，记录还在
--   quote_kind = 举报的是一条留言（comment）还是一个标签（item）；空的 = 举报这个人
--   quote, quote_in = 留言当时的原文，或者标签当时的名字和细节；在哪个组（以后改了、删了也还看得到）
--   decision, handled_at = 举报怎么处理的：limit 受限 / ban 封禁 / done 已受理（没有处罚 TA）/ delete 删了账号；空的 = 还没处理
--              反馈归到哪一栏：todo 要做 / no 不考虑
--   undone_at = 限制或者封禁后来什么时候解除的
create table public.feedback (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(body) <= 500 and body ~ '\S'),
  version    text not null default '' check (char_length(version) <= 20),
  created_at timestamptz not null default now(),
  about      uuid references public.profiles (id) on delete set null,
  about_was  text,
  quote_kind text check (quote_kind in ('comment', 'item')),
  quote      text,
  quote_in   text,
  decision   text check (decision in ('limit', 'ban', 'done', 'delete', 'todo', 'no')),
  handled_at timestamptz,
  undone_at  timestamptz
);
create index feedback_about_idx on public.feedback (about);
create index feedback_user_id_idx on public.feedback (user_id, created_at);
alter table public.feedback enable row level security;
revoke all on public.feedback from anon, authenticated;

-- 系统消息：显示在消息中心的「其他消息」里，点开看过就不再显示
--   kind = text：网站主人在管理页面写给 TA 的，body 是内容
--          report：TA 举报的人被处罚了，自动发的，body 是那个人的用户名（网页按 TA 的语言写成一句话）
create table public.notices (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('text', 'report')),
  body       text not null constraint notices_body_check check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index notices_user_id_idx on public.notices (user_id, created_at);
alter table public.notices enable row level security;
revoke all on public.notices from anon, authenticated;
grant select on public.notices to authenticated;
create policy "notices: 自己的" on public.notices
  for select to authenticated using (user_id = (select auth.uid()));

-- 告诉举报的人：TA 举报的人处理了。同一个人的还没看过就不重复发；网站主人自己举报的不用告诉
create function public.tell_reporter(who uuid, name text)
returns void
language sql
security definer set search_path = ''
as $$
  insert into public.notices (user_id, kind, body)
  select who, 'report', name
   where not exists (select 1 from public.site_owners o where o.user_id = who)
     and not exists (select 1 from public.notices n where n.user_id = who and n.kind = 'report' and n.body = name and n.read_at is null);
$$;

-- 写一条反馈；about = 举报谁（只能举报自己看得到的人），comment_id / item_id = 举报哪条留言、哪个标签（写了就不用写 about）。
-- 防止有人用脚本狂发：一个人 24 小时内最多 20 条，举报也算在里面
create function public.send_feedback(what text, app_version text, about uuid default null, comment_id uuid default null,
                                     item_id uuid default null)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  kind text;
  said text;
  place text;
  banned boolean := false;
begin
  if comment_id is not null then
    kind := 'comment';
    select c.author_id, c.body, b.name into about, said, place
      from public.comments c join public.boards b on b.id = c.board_id
     where c.id = comment_id and public.can_view(c.board_id);
    if not found then
      raise exception '这条留言已经不在了';
    end if;
  elsif item_id is not null then
    kind := 'item';
    select r.created_by, concat_ws(e'\n', r.name, nullif(array_to_string(r.details, e'\n'), '')), b.name || ' · ' || l.name into about, said, place
      from public.restaurants r join public.boards b on b.id = r.board_id join public.lists l on l.id = r.list_id
     where r.id = item_id and r.created_by is not null and public.can_view(r.board_id);
    if not found then
      raise exception '这个标签已经不在了';
    end if;
  end if;
  if about = auth.uid() then
    raise exception '不能举报自己';
  end if;
  if about is not null and public.is_limited() then
    raise exception '受限期间不能举报，有问题可以在「设置 → 反馈」里说';
  end if;
  if about is not null and not about = any (public.visible_users()) then
    raise exception '找不到这个用户';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('feedback ' || auth.uid(), 0));
  if (select count(*) from public.feedback
       where user_id = auth.uid() and created_at > now() - interval '1 day') >= 20 then
    raise exception '你今天的反馈太多了，明天再来吧';
  end if;
  if about is not null then -- 已经封禁了的人：没有更多要处理的，直接归到「已处理」
    banned := exists (select 1 from public.user_limits l where l.user_id = about and l.banned_at is not null);
  end if;
  insert into public.feedback (user_id, body, version, about, about_was, quote_kind, quote, quote_in, decision, handled_at)
    values (auth.uid(), btrim(what), left(coalesce(app_version, ''), 20), send_feedback.about,
            (select p.username from public.profiles p where p.id = send_feedback.about), kind, said, place,
            case when banned then 'ban' end, case when banned then now() end);
  if banned then
    perform public.tell_reporter(auth.uid(), (select p.username from public.profiles p where p.id = send_feedback.about));
  end if;
end;
$$;

-- 收到的反馈和举报，没处理的在前，然后是 TODO，新的在前，最多 1000 条。不是网站主人的话是空的。
-- 写的人和被举报的人不一定是主人的好友，主人看不到 TA 们的资料，所以名字在这里一起给。
-- about_owner = 举报的是网站主人自己（网页上就没有「限制」「封禁」）
create function public.all_feedback()
returns jsonb
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by coalesce(x.handled_at, x.created_at) desc), '[]')
    from (select f.id, f.user_id, p.username, p.nickname, o.user_id is not null as about_owner, f.body, f.version, f.created_at,
                 f.about, coalesce(a.username, f.about_was) as about_username, a.nickname as about_nickname,
                 f.quote_kind, f.quote, f.quote_in, f.decision, f.handled_at, f.undone_at,
                 l.limited_at as about_limited_at, l.banned_at as about_banned_at
            from public.feedback f join public.profiles p on p.id = f.user_id
            left join public.profiles a on a.id = f.about
            left join public.user_limits l on l.user_id = f.about
            left join public.site_owners o on o.user_id = f.about
           where exists (select 1 from public.site_owners x where x.user_id = auth.uid())
           order by case when f.decision is null then 0 when f.decision = 'todo' then 1 else 2 end, coalesce(f.handled_at, f.created_at) desc
           limit 1000) x;
$$;

create function public.delete_feedback(which uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  delete from public.feedback where id = which;
end;
$$;

-- 一条反馈（不是举报）归到哪一栏：todo = 要做，no = 不考虑，空的 = 放回还没处理的
create function public.sort_feedback(which uuid, what text)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  if what is not null and what not in ('todo', 'no') then
    raise exception '不认识的处理方式';
  end if;
  update public.feedback set decision = what, handled_at = case when what is not null then now() end
   where id = which and about_was is null;
  if not found then
    raise exception '这条反馈已经不在了';
  end if;
end;
$$;

-- 自己还没看过的消息，新的在前；看过的不再给。只在自己能看的组里找，看不到的组不会出现在里面。
--   comments = 直接留在自己组里的言，和直接回复自己的（to_me = 是回复自己的）：最近 90 天，最多 50 条。
--              别人之间互相回复的不算，就算是在自己的组里
--   updates  = 好友（和同组的人）新排的标签：最近 30 天，最多 200 个；网页再把同一个人的合成一条
--   invites  = 进组邀请：看过以后，答不答应还是在「组」里
--   requests = 好友申请：看过以后，答不答应还是在「好友」里
--   feedback = 别人写的反馈和举报，只有网站主人有
--   versions = 看过哪几个版本的「已更新到 …」；null = 刚注册的，还没有记录
--   limits   = 自己有没有被处罚，见 limited_users()；网页看到 ban 就退出登录
-- 每一块都自己限定了「我的」和「我能看的组」（b），所以不用再按行检查权限，不然每个组都要检查一遍，组多了就慢
create function public.my_messages()
returns jsonb
language sql
stable
security definer set search_path = ''
as $$
  with me as materialized (
    select auth.uid() as id,
           coalesce((select r.read_at from public.message_reads r where r.user_id = auth.uid()), '-infinity') as read_at
  ), f as materialized (
    select m.board_id, min(greatest(f.created_at, m.created_at)) as since
      from public.friendships f
      join public.board_members m on m.user_id = case when f.user_a = auth.uid() then f.user_b else f.user_a end
     where auth.uid() in (f.user_a, f.user_b)
     group by m.board_id
  ), b as materialized ( -- since 和 known_since() 一样，这里一次算好所有的组
    select x.id, x.id = any ((select public.my_boards())::uuid[]) as mine, coalesce(m.created_at, f.since) as since
      from public.boards x
      left join public.board_members m on m.board_id = x.id and m.user_id = (select auth.uid())
      left join f on f.board_id = x.id
     where x.id = any ((select public.visible_boards())::uuid[])
  )
  select jsonb_build_object(
    'now', now(),
    'versions', (select r.versions from public.message_reads r where r.user_id = auth.uid()),
    'limits', coalesce(public.limited_users() -> auth.uid()::text, '[]'),
    'comments', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]')
        from (select c.id, c.board_id, c.author_id, c.body, c.created_at,
                     coalesce(p.author_id = me.id, false) as to_me
                from me cross join b
                join public.comments c on c.board_id = b.id
                left join public.comments p on p.id = c.parent_id
                left join public.message_seen s on s.user_id = me.id and s.kind = 'comment' and s.ref = c.id
               where c.author_id <> me.id and (p.author_id = me.id or (b.mine and c.parent_id is null))
                 and c.created_at > greatest(me.read_at, b.since, now() - interval '90 days') and (s.seen_at is null or c.created_at > s.seen_at)
               order by c.created_at desc
               limit 50) x),
    'updates', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.ranked_at desc), '[]')
        from (select r.id, r.name, r.board_id, r.list_id, r.ranked_by, r.ranked_at
                from me cross join b
                join public.restaurants r on r.board_id = b.id
                left join public.list_visits v on v.user_id = me.id and v.list_id = r.list_id
               where r.level is not null and r.ranked_by <> me.id
                 and (b.mine or r.ranked_by = any ((select public.my_friends())::uuid[]))
                 and r.ranked_at > greatest(me.read_at, b.since, now() - interval '30 days') and (v.seen_at is null or r.ranked_at > v.seen_at)
               order by r.ranked_at desc
               limit 200) x),
    'invites', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]')
        from (select i.board_id, i.created_at
                from me join public.group_invites i on i.user_id = me.id
                left join public.message_seen s on s.user_id = me.id and s.kind = 'invite' and s.ref = i.board_id
               where i.created_at > greatest(me.read_at, s.seen_at)) x),
    'requests', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]')
        from (select f.from_user, f.created_at
                from me join public.friend_requests f on f.to_user = me.id
                left join public.message_seen s on s.user_id = me.id and s.kind = 'request' and s.ref = f.from_user
               where f.created_at > greatest(me.read_at, s.seen_at)) x),
    'feedback', (
      select coalesce(jsonb_agg(f.x order by f.x ->> 'created_at' desc), '[]')
        from me cross join jsonb_array_elements(public.all_feedback()) f(x)
        left join public.message_seen s on s.user_id = me.id and s.kind = 'feedback' and s.ref = (f.x ->> 'id')::uuid
       where (f.x ->> 'user_id')::uuid <> me.id and f.x ->> 'decision' is null
         and (f.x ->> 'created_at')::timestamptz > greatest(me.read_at, s.seen_at)),
    'notices', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]')
        from (select n.id, n.kind, n.body, n.created_at
                from me join public.notices n on n.user_id = me.id and n.read_at is null
               order by n.created_at desc
               limit 50) x));
$$;

-- 点开了一条消息：这一条算看过了（只能记真的发给自己的）。what = 哪种，which = 是哪条，见 message_seen；
-- 系统消息（notice）直接记在那一条上，管理页面能看到 TA 看了没有
create function public.read_message(what text, which uuid)
returns void
language sql
security definer set search_path = ''
as $$
  update public.notices set read_at = now() where what = 'notice' and id = which and user_id = auth.uid() and read_at is null;
  insert into public.message_seen as s (user_id, kind, ref)
  select auth.uid(), what, which
   where case what
           when 'comment' then exists (select 1 from public.comments c where c.id = which and public.can_view(c.board_id))
           when 'invite'  then exists (select 1 from public.group_invites i where i.board_id = which and i.user_id = auth.uid())
           when 'request' then exists (select 1 from public.friend_requests f where f.from_user = which and f.to_user = auth.uid())
           when 'feedback' then exists (select 1 from public.feedback f, public.site_owners o where f.id = which and o.user_id = auth.uid())
         end
  on conflict (user_id, kind, ref) do update set seen_at = now();
$$;

-- 看过了「已更新到 …」（刚注册的人第一次打开时也记一下，不用告诉 TA）。别的消息还是没看过的
create function public.read_version(v text)
returns void
language sql
security definer set search_path = ''
as $$
  insert into public.message_reads as r (user_id, read_at, versions)
  select p.id, '-infinity', array[v] from public.profiles p where p.id = auth.uid() and char_length(v) between 1 and 20
  on conflict (user_id) do update
    set versions = (array_append(r.versions, v))[greatest(1, cardinality(r.versions) - 18):]
    where v <> all (r.versions);
$$;

-- 「全部已读」。until = 拿这批消息的时间（my_messages 返回的 now）：在那以后才来的还是没看过的
create function public.read_messages(until timestamptz)
returns void
language sql
security definer set search_path = ''
as $$
  insert into public.message_reads as r (user_id, read_at)
  select p.id, least(until, now()) from public.profiles p where p.id = auth.uid() and until is not null
  on conflict (user_id) do update set read_at = greatest(r.read_at, excluded.read_at);
  delete from public.message_seen s where s.user_id = auth.uid() and s.seen_at <= until; -- 不用再单独记了
  update public.notices set read_at = now() where user_id = auth.uid() and read_at is null and created_at <= until;
$$;

revoke execute on function public.known_since(uuid), public.open_list(uuid), public.my_messages(),
  public.read_message(text, uuid), public.read_messages(timestamptz), public.read_version(text),
  public.send_feedback(text, text, uuid, uuid, uuid), public.all_feedback(), public.delete_feedback(uuid),
  public.sort_feedback(uuid, text), public.tell_reporter(uuid, text)
  from public, anon, authenticated;
grant execute on function public.known_since(uuid), public.open_list(uuid), public.my_messages(),
  public.read_message(text, uuid), public.read_messages(timestamptz), public.read_version(text),
  public.send_feedback(text, text, uuid, uuid, uuid), public.all_feedback(), public.delete_feedback(uuid),
  public.sort_feedback(uuid, text)
  to authenticated;

-- ---------- 管理页面 ----------
-- admin.html 用的，只有网站主人能用（site_owners 表）。每个函数都自己检查，绕过网页也不行。

-- 封禁以后，已经登录的网页最多还能用一个小时（登录凭证要到期才失效）。这三个检查都认不出 TA，
-- 所以这段时间里也看不到组、改不了东西；自己当组长的组也动不了
create or replace function public.my_boards()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(board_id), '{}') from public.board_members
   where user_id = auth.uid() and not public.is_banned();
$$;
create or replace function public.my_friends()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(case when user_a = auth.uid() then user_b else user_a end), '{}')
    from public.friendships
   where auth.uid() in (user_a, user_b) and not public.is_banned();
$$;
create or replace function public.is_leader(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.boards where id = b and leader_id = auth.uid()) and not public.is_banned();
$$;
create policy "boards: 被封禁的人动不了" on public.boards
  as restrictive for all to authenticated
  using (not (select public.is_banned()));

-- 受限和封禁的人什么都写不了：每张表都拦，加、改、删都算，绕过网页也不行。
-- 只剩受限的人还能写反馈；记下「看到哪里了」（list_visits、message_reads、message_seen）不算
create function public.limits_guard()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  if public.is_banned() then
    raise exception '这个账号由于违反规则已被封禁';
  end if;
  if tg_table_name <> 'feedback' and public.is_limited() then
    raise exception '你的账号由于违反规则已被限制，只能看，有问题可以在「设置 → 反馈」里说';
  end if;
  return null;
end;
$$;
do $$
declare
  t text;
begin
  foreach t in array array['profiles', 'boards', 'board_members', 'lists', 'restaurants', 'votes', 'comments',
                           'friendships', 'friend_remarks', 'friend_requests', 'group_invites', 'feedback'] loop
    execute format('create trigger limits_guard before insert or update or delete on public.%I
                      for each statement execute function public.limits_guard()', t);
  end loop;
end;
$$;

-- 也不能和受限、封禁的人成为好友：发申请、同意 TA 以前发来的申请都不行（拒绝和撤回可以）
create function public.friend_limits_guard()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  people uuid[];
begin
  if tg_table_name = 'friendships' then
    people := array[new.user_a, new.user_b];
  else
    people := array[new.from_user, new.to_user];
  end if;
  if exists (select 1 from public.user_limits where user_id = any (people)) then
    raise exception '对方账号异常，无法添加';
  end if;
  return new;
end;
$$;
create trigger friend_limits_guard before insert on public.friend_requests
  for each row execute function public.friend_limits_guard();
create trigger friend_limits_guard before insert on public.friendships
  for each row execute function public.friend_limits_guard();

create function public.is_owner()
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.site_owners where user_id = auth.uid());
$$;

-- 图片和头像也不能传、不能删
create policy "被限制的人不能传图" on storage.objects
  as restrictive for insert to authenticated
  with check (not (select public.is_limited()));
create policy "被限制的人不能删图" on storage.objects
  as restrictive for delete to authenticated
  using (not (select public.is_limited()));
-- 删除用户的时候，要能删掉 TA 传的图和头像
create policy "网站主人能看所有图片" on storage.objects
  for select to authenticated
  using (bucket_id in ('photos', 'avatars') and (select public.is_owner()));
create policy "网站主人能删所有图片" on storage.objects
  for delete to authenticated
  using (bucket_id in ('photos', 'avatars') and (select public.is_owner()));

-- 全站和每个人的用量。files / bytes 和限额的算法一样（见 photos_of），头像不算在每个人里面。
-- 后面几个是删除之前要说清楚的：
--   others = TA 当组长的组里一共还有几个别人；unrank = 别人的标签里有几个是 TA 排的；uploads = TA 传过的图片文件
create function public.admin_overview()
returns jsonb
language plpgsql
stable
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  return (
    with made as (select r.created_by as u, count(*) as num from public.restaurants r group by 1),
    ranked as (select r.ranked_by as u, count(*) as num,
                      count(*) filter (where r.created_by is distinct from r.ranked_by and b.leader_id is distinct from r.ranked_by) as unrank
                 from public.restaurants r join public.boards b on b.id = r.board_id where r.ranked_by is not null group by 1),
    said as (select c.author_id as u, count(*) as num from public.comments c group by 1),
    joined as (select m.user_id as u, count(*) as num from public.board_members m group by 1),
    led as (select b.leader_id as u, count(distinct b.id) as num, count(distinct m.user_id) filter (where m.user_id <> b.leader_id) as others
              from public.boards b left join public.board_members m on m.board_id = b.id group by 1),
    pics as ( -- counted 和 photos_of() 的算法一样
      select o.owner_id as u, count(*) as uploads, count(*) filter (where o.counted) as files, coalesce(sum(o.bytes) filter (where o.counted), 0) as bytes
        from (select o.owner_id, coalesce((o.metadata ->> 'size')::bigint, 0) as bytes, m.user_id is not null or b.id is null as counted
                from (select x.owner_id, x.metadata, (storage.foldername(x.name))[1] as folder from storage.objects x where x.bucket_id = 'photos') o
                left join public.boards b on b.id::text = o.folder
                left join public.board_members m on m.board_id = b.id and m.user_id::text = o.owner_id) o
       group by 1)
    select jsonb_build_object(
      'site', (select jsonb_build_object('files', count(*), 'limit_mb', public.site_mb(),
                                         'bytes', coalesce(sum((o.metadata ->> 'size')::bigint), 0))
                 from storage.objects o),
      'users', (
        select coalesce(jsonb_agg(to_jsonb(x) order by x.owner, x.bytes desc, x.username), '[]') -- 网站主人自己排在最后
          from (select p.id, p.username, p.nickname, p.avatar, p.created_at, p.photo_mb as limit_mb,
                       exists (select 1 from public.site_owners o where o.user_id = p.id) as owner,
                       l.limited_at, l.banned_at,
                       (select coalesce(jsonb_agg(to_jsonb(n) order by n.created_at desc), '[]') -- 主人写给 TA 的，最近 20 条
                          from (select m.id, m.body, m.created_at, m.read_at from public.notices m
                                 where m.user_id = p.id and m.kind = 'text' order by m.created_at desc limit 20) n) as notices,
                       coalesce(pics.files, 0) as files, coalesce(pics.bytes, 0) as bytes, coalesce(joined.num, 0) as groups, coalesce(led.num, 0) as led,
                       coalesce(made.num, 0) as items, coalesce(ranked.num, 0) as ranked, coalesce(said.num, 0) as comments,
                       coalesce(led.others, 0) as others, coalesce(ranked.unrank, 0) as unrank, coalesce(pics.uploads, 0) as uploads
                  from public.profiles p
                  left join public.user_limits l on l.user_id = p.id
                  left join made on made.u = p.id
                  left join ranked on ranked.u = p.id
                  left join said on said.u = p.id
                  left join joined on joined.u = p.id
                  left join led on led.u = p.id
                  left join pics on pics.u = p.id::text) x)));
end;
$$;

-- 给一个人发消息
create function public.send_notice(u uuid, what text)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  what := btrim(coalesce(what, ''), E' \n\r\t'); -- 前后的空格和空行不要
  if char_length(what) not between 1 and 500 then
    raise exception '消息要写 1 到 500 个字';
  end if;
  if not exists (select 1 from public.profiles where id = u) then
    raise exception '这个用户已经不在了';
  end if;
  insert into public.notices (user_id, kind, body) values (u, 'text', what);
end;
$$;

-- 撤回一条还没看过的
create function public.undo_notice(which uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  delete from public.notices where id = which and kind = 'text' and read_at is null;
  if not found then
    raise exception 'TA 已经看过了，撤不回来了';
  end if;
end;
$$;

-- 对这个人的举报都算处理过了，记下怎么处理的，并且告诉每个举报的人（只有受限、封禁、删除账号会来这里，「已受理」不会）
create function public.close_reports(u uuid, what text)
returns void
language sql
security definer set search_path = ''
as $$
  select public.tell_reporter(f.user_id, p.username)
    from (select distinct user_id from public.feedback where about = u and handled_at is null) f, public.profiles p where p.id = u;
  update public.feedback set decision = what, handled_at = now() where about = u and handled_at is null;
$$;

-- 处罚一个人，或者解除：limited = 要不要受限，banned = 要不要封禁。
-- 多了一种处罚，对 TA 的举报就算处理过了；解除了，记录上也会写什么时候解除的
create function public.set_limits(u uuid, limited boolean, banned boolean)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  was public.user_limits;
begin
  perform public.owner_only();
  limited := coalesce(limited, false);
  banned := coalesce(banned, false);
  if exists (select 1 from public.site_owners where user_id = u) then
    raise exception '不能限制开发者';
  end if;
  perform 1 from public.profiles where id = u for update;
  if not found then
    raise exception '这个用户已经不在了';
  end if;
  select * into was from public.user_limits where user_id = u;
  if limited or banned then
    insert into public.user_limits as l (user_id, limited_at, banned_at)
    values (u, case when limited then now() end, case when banned then now() end)
    on conflict (user_id) do update set limited_at = case when limited then coalesce(l.limited_at, now()) end,
                                        banned_at = case when banned then coalesce(l.banned_at, now()) end;
  end if;
  if limited and was.limited_at is null then -- 昵称和头像：先收起来
    update public.user_limits l set nickname = p.nickname, avatar = p.avatar from public.profiles p where l.user_id = u and p.id = u;
    update public.profiles set nickname = null, avatar = null where id = u;
  elsif not limited and was.limited_at is not null then -- 换回去
    update public.profiles set nickname = was.nickname, avatar = was.avatar where id = u;
    update public.user_limits set nickname = null, avatar = null where user_id = u;
  end if;
  if not limited and not banned then
    delete from public.user_limits where user_id = u;
  end if;
  if banned <> (was.banned_at is not null) then -- Supabase 登录的时候会看这一栏；没有到期时间，一直到解除
    update auth.users set banned_until = case when banned then now() + interval '100 years' end where id = u;
  end if;
  if banned and was.banned_at is null then
    perform public.close_reports(u, 'ban');
  elsif limited and was.limited_at is null then
    perform public.close_reports(u, 'limit');
  end if;
  update public.feedback set undone_at = now()
   where about = u and undone_at is null
     and ((decision = 'ban' and not banned) or (decision = 'limit' and not limited));
end;
$$;

-- 处理一条举报：done = 已受理，只归档这一条，不处罚 TA；limit = 受限；ban = 封禁。
-- 受限和封禁是对这个人的，所以对 TA 的其他举报也一起归档
create function public.handle_report(which uuid, what text)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  u uuid;
  now_ public.user_limits;
begin
  perform public.owner_only();
  select about into u from public.feedback where id = which and about is not null and handled_at is null;
  if not found then
    raise exception '这条举报已经处理过了';
  end if;
  if what = 'done' then
    update public.feedback set decision = 'done', handled_at = now() where id = which;
    return;
  end if;
  if what is null or what not in ('limit', 'ban') then
    raise exception '不认识的处理方式';
  end if;
  select * into now_ from public.user_limits where user_id = u;
  perform public.set_limits(u, what = 'limit' or now_.limited_at is not null, what = 'ban' or now_.banned_at is not null);
  perform public.close_reports(u, what); -- 本来就有这个处罚的，上面不会归档
end;
$$;

-- 有没有标签在用这个图片文件（原图或者缩略图）
create function public.file_in_use(f text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  -- 用 count 不用 exists：exists 会让数据库以为很快就能碰到，改成从头翻所有标签；没人用的图就要全部翻完
  select (select count(*) from public.restaurants r
           where r.photos @> jsonb_build_array(jsonb_build_object('src', f))
              or r.photos @> jsonb_build_array(jsonb_build_object('thumb', f))) > 0;
$$;

-- 删除用户：要先受限并且封禁，免得点错，也免得一边删一边加。分三步，中间断了可以从头再来一遍：
--   1. clear_user：TA 当组长的组（连同里面别人的东西）、添加的标签、留言都删掉；TA 排过的别人的标签放回待评区；
--      TA 传到别人标签里的图也拿掉。
--      返回删掉的标签用过、现在没有标签在用的图片（可能是别人帮忙压缩过的）
--   2. user_files：还要删的图片文件，网页去删（直接删数据库里的记录，文件还会留着占空间）
--   3. delete_user：都干净了才删账号。好友、投票、反馈这些会跟着一起删掉；对 TA 的举报留在「已处理」里
create function public.clear_user(u uuid)
returns text[]
language plpgsql
security definer set search_path = ''
as $$
declare
  names text[];
begin
  perform public.owner_only();
  if exists (select 1 from public.site_owners where user_id = u) then
    raise exception '不能删除开发者';
  end if;
  if not exists (select 1 from public.profiles where id = u) then
    raise exception '这个用户已经不在了';
  end if;
  if not exists (select 1 from public.user_limits where user_id = u and limited_at is not null and banned_at is not null) then
    raise exception '要先受限并且封禁，才能删除';
  end if;
  update public.user_limits set nickname = null, avatar = null where user_id = u; -- 头像文件会删掉，不能再换回来了

  select array_agg(distinct f) into names
    from public.restaurants r, jsonb_array_elements(r.photos) e, unnest(array[e ->> 'src', e ->> 'thumb']) f
   where r.created_by = u and f is not null;
  delete from public.boards where leader_id = u;
  delete from public.restaurants where created_by = u;
  update public.restaurants set level = null, ranked_by = null, ranked_at = null where ranked_by = u;
  delete from public.comments where author_id = u;
  with mine as materialized (
    select o.name from storage.objects o where o.bucket_id = 'photos' and o.owner_id = u::text
  )
  update public.restaurants r
     set photos = (select coalesce(jsonb_agg(e.p order by e.k), '[]')
                     from jsonb_array_elements(r.photos) with ordinality e(p, k)
                    where not exists (select 1 from mine where mine.name in (e.p ->> 'src', e.p ->> 'thumb')))
   where exists (select 1 from jsonb_array_elements(r.photos) e(p) join mine on mine.name in (e.p ->> 'src', e.p ->> 'thumb'));
  update public.profiles set nickname = null, avatar = null where id = u;

  return (select coalesce(array_agg(o.name), '{}') from storage.objects o
           where o.bucket_id = 'photos' and o.name = any (names) and not public.file_in_use(o.name));
end;
$$;

-- 一次最多 1000 个：TA 传的图、TA 的头像，还有组已经没了、没有标签在用的图
create function public.user_files(u uuid)
returns jsonb
language plpgsql
stable
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  return (
    select jsonb_build_object('photos', coalesce(jsonb_agg(x.name) filter (where x.bucket_id = 'photos'), '[]'),
                              'avatars', coalesce(jsonb_agg(x.name) filter (where x.bucket_id = 'avatars'), '[]'))
      from (select o.bucket_id, o.name from storage.objects o
             where (o.bucket_id = 'avatars' and (storage.foldername(o.name))[1] = u::text)
                or (o.bucket_id = 'photos'
                    and (o.owner_id = u::text or not public.is_board_folder((storage.foldername(o.name))[1]))
                    and not public.file_in_use(o.name))
             limit 1000) x);
end;
$$;

create function public.delete_user(u uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  perform public.clear_user(u);
  if public.user_files(u) <> '{"photos": [], "avatars": []}' then
    raise exception '还有图片没删完，请再点一次「删除」';
  end if;
  perform public.close_reports(u, 'delete');
  delete from auth.users where id = u;
end;
$$;

revoke execute on function public.is_limited(), public.is_banned(), public.limited_users(), public.is_owner(), public.limits_guard(), public.friend_limits_guard(),
  public.admin_overview(), public.close_reports(uuid, text), public.handle_report(uuid, text),
  public.set_limits(uuid, boolean, boolean), public.file_in_use(text), public.clear_user(uuid), public.user_files(uuid),
  public.delete_user(uuid), public.send_notice(uuid, text), public.undo_notice(uuid)
  from public, anon, authenticated;
grant execute on function public.is_limited(), public.is_banned(), public.limited_users(), public.is_owner(), public.admin_overview(),
  public.handle_report(uuid, text), public.set_limits(uuid, boolean, boolean), public.clear_user(uuid), public.user_files(uuid), public.delete_user(uuid),
  public.send_notice(uuid, text), public.undo_notice(uuid)
  to authenticated;

-- ---------- 现有的用户：从现在开始算 ----------

-- 2.2 就有的检查，只改了提示：网页上现在叫「开发者」
create or replace function public.owner_only()
returns void
language plpgsql
stable
security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.site_owners where user_id = auth.uid()) then
    raise exception '只有开发者能用这个页面';
  end if;
end;
$$;

insert into public.message_reads (user_id, read_at) select id, now() from public.profiles;

-- 每个人现在看得到的每份榜单，都当作刚看过
insert into public.list_visits (user_id, list_id, seen_at, new_since)
select x.user_id, l.id, now(), now()
  from (select m.user_id, m.board_id from public.board_members m
        union
        select f.me, m.board_id
          from (select user_a as me, user_b as friend from public.friendships
                union all select user_b, user_a from public.friendships) f
          join public.board_members m on m.user_id = f.friend
          join public.boards b on b.id = m.board_id and not b.closed) x
  join public.lists l on l.board_id = x.board_id;

commit;
