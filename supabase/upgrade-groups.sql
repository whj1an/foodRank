-- 锐评 · 升级到「好友 + 组」（数据库第 4 版）
--
-- 已经在用的库运行这份：在 Supabase SQL Editor 里整份运行一次。全部成功才会生效，中间出错就什么都不变。
-- 运行之前先导出一份备份（网站的「设置 → 导出备份」）。
-- 运行完旧版网页就不能用了，请马上把新版网页（2.0）传上去。
--
-- 会做这些：
--   1. 以前每个人（或者绑定的两个人）的库变成一个组，名字是「昵称 & 昵称」，开放；里面的东西都不动
--   2. 封闭榜单「世间万物」也变成组，保持封闭；组长是下面填的这个人
--   3. 现有的所有用户互相加为好友（大家看到的和以前一样；不想留的以后自己删）
--   4. 以后只有好友能看，没登录的访客什么都看不到
begin;

-- ↓↓↓ 网站主人的用户名：当「世间万物」的组长；和别人共用一个库的话，那个组的组长也是 TA
select set_config('ruiping.owner', 'whj', true);

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'boards' and column_name = 'leader_id') then
    raise exception '这份升级已经运行过了，不用再运行';
  end if;
  if not exists (select 1 from public.profiles where username = current_setting('ruiping.owner')) then
    raise exception '找不到用户 %，请改一下这份文件上面填的用户名', current_setting('ruiping.owner');
  end if;
end;
$$;

-- ---------- 以前的库变成组 ----------

-- 组（还是用 boards 这张表）：leader_id 是组长，closed = 封闭（只有组员能看）
alter table public.boards
  add column leader_id uuid references public.profiles (id) on delete set null;
alter table public.boards drop constraint boards_name_check;
drop index public.boards_closed_name_key;

insert into public.board_members (board_id, user_id, created_at)
select board_id, id, created_at from public.profiles
on conflict do nothing;

insert into public.board_members (board_id, user_id)
select b.id, p.id from public.boards b, public.profiles p
 where b.closed and p.username = current_setting('ruiping.owner')
on conflict do nothing;

-- 组长：网站主人在里面就是 TA，不然是最早注册的那个
update public.boards b
   set leader_id = (
     select m.user_id from public.board_members m join public.profiles p on p.id = m.user_id
      where m.board_id = b.id
      order by (p.username = current_setting('ruiping.owner')) desc, p.created_at, p.id
      limit 1);

-- 组名：成员的昵称用 & 连起来，最多 20 个字。没有人的旧库（用户已经被删掉了）留着，但谁都看不到
do $$
declare
  b record;
  base text;
  title text;
  k integer;
begin
  for b in select id, leader_id from public.boards where name is null order by created_at loop
    select btrim(left(string_agg(coalesce(p.nickname, p.username), ' & ' order by p.created_at, p.id), 20)) into base
      from public.board_members m join public.profiles p on p.id = m.user_id
     where m.board_id = b.id;
    base := coalesce(base, '没有人的旧榜单');
    title := base;
    k := 2;
    while exists (select 1 from public.boards x where x.leader_id = b.leader_id and lower(x.name) = lower(title)) loop
      title := btrim(left(base, 16)) || ' ' || k;
      k := k + 1;
    end loop;
    update public.boards set name = title where id = b.id;
  end loop;
end;
$$;

alter table public.boards
  alter column name set not null,
  add constraint boards_name_check
    check (name = btrim(name) and char_length(name) between 1 and 20 and name !~ '[[:cntrl:]]');
create unique index boards_leader_name_key on public.boards (leader_id, lower(name));

-- ---------- 去掉以前的权限和「绑定」 ----------

do $$
declare
  p record;
begin
  for p in select policyname, tablename from pg_policies
            where schemaname = 'public'
              and tablename in ('boards', 'profiles', 'board_members', 'lists', 'restaurants', 'votes', 'comments') loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end;
$$;

drop function public.unbind();
drop function public.bind_users(text, text);
drop function public.create_board(text);
drop function public.add_to_board(text, text);
drop function public.remove_from_board(text, text);
drop function public.my_board();

alter table public.profiles drop column board_id;

-- 删图片前要查还有没有标签在用，加个索引
create index restaurants_photos_idx on public.restaurants using gin (photos jsonb_path_ops);

-- ---------- 好友、申请、邀请 ----------

-- 好友：两个人一行（id 小的放前面），所以一个人删了就是两边都删了
create table public.friendships (
  user_a     uuid not null references public.profiles (id) on delete cascade,
  user_b     uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  constraint friendships_order_check check (user_a < user_b)
);
create index friendships_user_b_idx on public.friendships (user_b);

-- 给好友写的备注：只有写的人自己看得到，网页上用它代替好友的名字
create table public.friend_remarks (
  user_id   uuid not null references public.profiles (id) on delete cascade,
  friend_id uuid not null references public.profiles (id) on delete cascade,
  remark    text not null,
  primary key (user_id, friend_id),
  constraint friend_remarks_remark_check
    check (remark = btrim(remark) and char_length(remark) between 1 and 20 and remark !~ '[[:cntrl:]]')
);
create index friend_remarks_friend_id_idx on public.friend_remarks (friend_id);

-- 还没答应的好友申请
create table public.friend_requests (
  from_user  uuid not null references public.profiles (id) on delete cascade,
  to_user    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (from_user, to_user),
  constraint friend_requests_self_check check (from_user <> to_user)
);
create index friend_requests_to_user_idx on public.friend_requests (to_user);

-- 还没答应的进组邀请
create table public.group_invites (
  board_id   uuid not null references public.boards (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, user_id)
);
create index group_invites_user_id_idx on public.group_invites (user_id);

-- 好友申请：true = 打开（别人能用用户名加 TA），false = 关闭（谁都搜不到、加不了 TA；TA 还是可以加别人）
alter table public.profiles add column accept_requests boolean not null default true;

-- 现有的用户互相加为好友
insert into public.friendships (user_a, user_b)
select a.id, b.id from public.profiles a join public.profiles b on a.id < b.id;

-- ---------- 谁能看、谁能改 ----------

-- 自己在的组（组长和组员都算）
create or replace function public.my_boards()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(board_id), '{}') from public.board_members where user_id = auth.uid();
$$;

-- 自己的好友
create or replace function public.my_friends()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(case when user_a = auth.uid() then user_b else user_a end), '{}')
    from public.friendships
   where auth.uid() in (user_a, user_b);
$$;

-- 看得到内容的组：自己在的，加上里面有自己好友的开放组（好友是组长或组员都算）。没登录的人什么都看不到
create or replace function public.visible_boards()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(id), '{}')
    from public.boards
   where id = any (public.my_boards())
      or (not closed and id in (select board_id from public.board_members
                                 where user_id = any ((select public.my_friends())::uuid[])));
$$;

create or replace function public.can_view(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(b = any (public.visible_boards()), false);
$$;

-- 能不能往这个组里添加、排序：组长和组员
create or replace function public.can_edit(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(b = any (public.my_boards()), false);
$$;

-- 是不是这个组的组长（改名、开放 / 封闭、榜单、成员都只有组长能管）
create or replace function public.is_leader(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.boards where id = b and leader_id = auth.uid());
$$;

-- 看得到名字和头像的人：自己、好友、有好友申请来往的，
-- 还有看得到的组里的人（包括已经离组、但是留下了标签或留言的）
create or replace function public.visible_users()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  with b as materialized (select public.visible_boards() as ids)
  select coalesce(array_agg(distinct u), '{}')
    from (
      select auth.uid() as u
      union all select unnest(public.my_friends())
      union all select to_user from public.friend_requests where from_user = auth.uid()
      union all select from_user from public.friend_requests where to_user = auth.uid()
      union all select m.user_id from public.board_members m, b where m.board_id = any (b.ids)
      union all select r.created_by from public.restaurants r, b where r.board_id = any (b.ids)
      union all select r.ranked_by from public.restaurants r, b where r.board_id = any (b.ids)
      union all select c.author_id from public.comments c, b where c.board_id = any (b.ids)
    ) x
   where u is not null;
$$;

-- 图片的文件夹（名字就是组 id）能不能往里传、删：自己在的组才行
create or replace function public.can_edit_folder(f text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(f = any (public.my_boards()::text[]), false);
$$;

-- 还有没有标签在用这张图（包括自己看不到的组）：删图片文件之前先问一下
create or replace function public.photo_used(src text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (
    select 1 from public.restaurants
     where photos @> jsonb_build_array(jsonb_build_object('src', photo_used.src)));
$$;

-- ---------- 注册 ----------

-- 用户名有没有人用了（注册时检查；没登录也能问，只回答有没有，不给别的资料）。
-- 真正保证不重复的是 profiles.username 的 unique：两个人同时注册同一个名字，只有一个会成功
create or replace function public.username_taken(user_name text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles where username = lower(btrim(user_name)));
$$;

-- 新用户注册时建一条 profile，一开始没有组。用户名重复或格式不对时这里会报错，整个注册会被取消
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, username)
  values (new.id, lower(split_part(new.email, '@', 1)));   -- 登录用的内部邮箱是「用户名@域名」
  return new;
end;
$$;

-- ---------- 好友 ----------

-- 用用户名发好友申请。对方关闭了好友申请的话，和没有这个用户名一样（除非对方先申请了你）。返回 sent = 发出去了，等对方同意；friends = 对方刚好也申请了你，直接成为好友
create or replace function public.send_friend_request(user_name text)
returns text
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  other uuid;
begin
  if me is null then
    raise exception '请先登录';
  end if;
  select id into other from public.profiles where username = lower(btrim(user_name));
  if other is null then
    raise exception '找不到这个用户名：可能打错了，或者对方关闭了好友申请';
  end if;
  if other = me then
    raise exception '不能加自己为好友';
  end if;
  if exists (select 1 from public.friendships where user_a = least(me, other) and user_b = greatest(me, other)) then
    raise exception '你们已经是好友了';
  end if;
  if exists (select 1 from public.friend_requests where from_user = other and to_user = me) then
    perform public.answer_friend_request(other, true);
    return 'friends';
  end if;
  if not (select accept_requests from public.profiles where id = other) then
    raise exception '找不到这个用户名：可能打错了，或者对方关闭了好友申请';
  end if;
  if (select count(*) from public.friend_requests where from_user = me) >= 50 then
    raise exception '等对方同意的申请太多了，先撤回几个';
  end if;
  insert into public.friend_requests (from_user, to_user) values (me, other) on conflict do nothing;
  return 'sent';
end;
$$;

-- 同意 / 拒绝别人发来的好友申请
create or replace function public.answer_friend_request(requester uuid, accept boolean)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception '请先登录';
  end if;
  delete from public.friend_requests where from_user = requester and to_user = me;
  if not found then
    raise exception '这个申请已经不在了';
  end if;
  if accept then
    delete from public.friend_requests where from_user = me and to_user = requester;
    insert into public.friendships (user_a, user_b)
    values (least(me, requester), greatest(me, requester)) on conflict do nothing;
  end if;
end;
$$;

-- 删除好友：一个人删了，两边都没有了。互相发的、还没答应的组邀请也一起取消。
-- 删的人会退出对方当组长的组（和自己退出一样，添加的东西留在组里）；其他一起在的组不受影响
create or replace function public.remove_friend(other uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception '请先登录';
  end if;
  delete from public.friendships where user_a = least(me, other) and user_b = greatest(me, other);
  delete from public.friend_remarks where (user_id = me and friend_id = other) or (user_id = other and friend_id = me);
  delete from public.group_invites i
   using public.boards b
   where b.id = i.board_id
     and ((b.leader_id = me and i.user_id = other) or (b.leader_id = other and i.user_id = me));
  delete from public.board_members m
   using public.boards b
   where b.id = m.board_id and b.leader_id = other and m.user_id = me;
end;
$$;

-- 给好友写备注；空的 = 清除备注
create or replace function public.set_remark(friend uuid, new_remark text)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception '请先登录';
  end if;
  if not coalesce(friend = any (public.my_friends()), false) then
    raise exception '只能给好友写备注';
  end if;
  if btrim(coalesce(new_remark, '')) = '' then
    delete from public.friend_remarks where user_id = me and friend_id = friend;
  else
    insert into public.friend_remarks (user_id, friend_id, remark) values (me, friend, btrim(new_remark))
    on conflict (user_id, friend_id) do update set remark = excluded.remark;
  end if;
end;
$$;

-- ---------- 组 ----------

-- 新建一个组：自己是组长，里面先有一份空的榜单。每个人最多当 3 个组的组长
create or replace function public.create_group(group_name text, list_name text)
returns uuid
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  b uuid;
begin
  if me is null then
    raise exception '请先登录';
  end if;
  perform 1 from public.profiles where id = me for update; -- 同时点两次也不会超过 3 个
  if (select count(*) from public.boards where leader_id = me) >= 3 then
    raise exception '每个人最多只能当 3 个组的组长';
  end if;
  insert into public.boards (name, leader_id) values (btrim(group_name), me) returning id into b;
  insert into public.board_members (board_id, user_id) values (b, me);
  insert into public.lists (board_id, name) values (b, btrim(list_name));
  return b;
end;
$$;

-- 组长邀请好友进组（对方自己原来的组不变）
create or replace function public.invite_to_group(b uuid, invitee uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  if not public.is_leader(b) then
    raise exception '只有组长能邀请';
  end if;
  if not coalesce(invitee = any (public.my_friends()), false) then
    raise exception '只能邀请自己的好友';
  end if;
  if exists (select 1 from public.board_members where board_id = b and user_id = invitee) then
    raise exception 'TA 已经在这个组里了';
  end if;
  if (select count(*) from public.board_members where board_id = b) >= 7 then
    raise exception '这个组满了，最多 7 个人';
  end if;
  insert into public.group_invites (board_id, user_id) values (b, invitee) on conflict do nothing;
end;
$$;

-- 同意 / 拒绝进组的邀请
create or replace function public.answer_group_invite(b uuid, accept boolean)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception '请先登录';
  end if;
  perform 1 from public.boards where id = b for update; -- 几个人同时进组也不会超过 7 个
  delete from public.group_invites where board_id = b and user_id = me;
  if not found then
    raise exception '这个邀请已经不在了';
  end if;
  if not accept then
    return;
  end if;
  if (select count(*) from public.board_members where board_id = b) >= 7 then
    raise exception '这个组满了，最多 7 个人';
  end if;
  insert into public.board_members (board_id, user_id) values (b, me) on conflict do nothing;

  -- 以前给这个组投过的票，进组以后成了「给自己投票」，删掉
  delete from public.votes v
   using public.restaurants r
   where v.restaurant_id = r.id and r.board_id = b
     and v.user_id in (select user_id from public.board_members where board_id = b);
end;
$$;

-- 组长把组员踢出去。keep = 保留 TA 添加的标签（网页上写「用户名（离组）」）；
-- 不保留的话：TA 添加的删掉，TA 排过的别人的标签放回待评区。返回删掉的标签的图片，网页再去删文件
create or replace function public.kick_member(b uuid, member uuid, keep boolean)
returns jsonb
language plpgsql
security definer set search_path = ''
as $$
declare
  gone jsonb := '[]';
begin
  if not public.is_leader(b) then
    raise exception '只有组长能踢人';
  end if;
  if member = auth.uid() then
    raise exception '组长不能踢自己';
  end if;
  delete from public.board_members where board_id = b and user_id = member;
  if not found then
    raise exception 'TA 已经不在这个组里了';
  end if;
  if not keep then
    with d as (
      delete from public.restaurants where board_id = b and created_by = member returning photos
    )
    select coalesce(jsonb_agg(p), '[]') into gone from d, jsonb_array_elements(d.photos) p;
    update public.restaurants set level = null, ranked_by = null, ranked_at = null
     where board_id = b and ranked_by = member;
  end if;
  return gone;
end;
$$;

-- 组员自己退出：添加的东西留在组里（网页上写「用户名（离组）」）。组长不能退出，只能解散
create or replace function public.leave_group(b uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  if public.is_leader(b) then
    raise exception '组长不能退出，可以解散这个组';
  end if;
  delete from public.board_members where board_id = b and user_id = auth.uid();
end;
$$;

-- ---------- 排序 ----------

-- 点「完成」时一次保存所有刚排好的标签：items = [{ "id": "...", "level": 1–10 或 null }]
-- 几个人同时在排：先保存的算数。只有还在待评区的才会被排上去，别人先排好的不会被盖掉。
-- （level 是 null = 放回待评区，随时都可以。）返回真正保存了几个。
-- 在一个事务里完成，所以同一批的排序时间完全相同（页面上同一批按添加时间从左往右排）
create or replace function public.save_ranking(items jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  n integer;
begin
  -- 先按固定的顺序锁住这些标签：两个人同时保存时一个等另一个，不会互相卡死
  perform 1 from public.restaurants
    where id in (select (i ->> 'id')::uuid from jsonb_array_elements(items) as i)
    order by id for update;
  update public.restaurants r
     set level = (i ->> 'level')::smallint
    from jsonb_array_elements(items) as i
   where r.id = (i ->> 'id')::uuid
     and public.can_edit(r.board_id)
     and (r.level is null or (i ->> 'level') is null);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------- 权限 ----------
-- 没登录的人什么都看不到（只能问「这个用户名有没有人用了」）。
-- 登录的人能看自己在的组，和有好友在里面的开放组；组员能添加、排序，组长还能管榜单、成员和组本身。

alter table public.boards          enable row level security;
alter table public.profiles        enable row level security;
alter table public.board_members   enable row level security;
alter table public.lists           enable row level security;
alter table public.restaurants     enable row level security;
alter table public.votes           enable row level security;
alter table public.comments        enable row level security;
alter table public.friendships     enable row level security;
alter table public.friend_requests enable row level security;
alter table public.friend_remarks  enable row level security;
alter table public.group_invites   enable row level security;

-- 表权限（grant）：决定网页能不能碰这张表（和哪几列）；RLS 再决定能碰哪几行。
-- 有些 Supabase 项目不会自动给新表开权限，所以这里明确写出来，先全部收回再按需给。
revoke all on public.boards, public.profiles, public.board_members, public.lists, public.restaurants,
  public.votes, public.comments, public.friendships, public.friend_requests, public.friend_remarks,
  public.group_invites
  from anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select on public.boards, public.profiles, public.board_members, public.lists, public.restaurants,
  public.votes, public.comments, public.friendships, public.friend_requests, public.friend_remarks,
  public.group_invites
  to authenticated;
-- 标签：加的时候只能填这几列（谁加的、等级、分数这些由数据库管）；改的时候只能改内容和等级
grant insert (board_id, list_id, name, details, photos) on public.restaurants to authenticated;
grant update (name, details, photos, level) on public.restaurants to authenticated;
grant delete on public.restaurants to authenticated;
-- 榜单：加的时候填「哪个组」和名字，之后只能改名字
grant insert (board_id, name) on public.lists to authenticated;
grant update (name) on public.lists to authenticated;
grant delete on public.lists to authenticated;
-- 组：只能改名字、开放 / 封闭，和解散（新建用 create_group）
grant update (name, closed) on public.boards to authenticated;
grant delete on public.boards to authenticated;
-- 用户只能改自己的昵称、头像，和开关好友申请（用户名改不了）
grant update (nickname, avatar, accept_requests) on public.profiles to authenticated;
-- 留言：只能填「留给哪个组」「回复哪一条」和内容，写的人和时间由数据库记；改的时候只能改内容
grant insert (board_id, parent_id, body) on public.comments to authenticated;
grant update (body) on public.comments to authenticated;
grant delete on public.comments to authenticated;
-- 撤回自己发的好友申请、组邀请
grant delete on public.friend_requests, public.group_invites to authenticated;
-- 投票、好友、备注，还有谁进组、谁离组，只能通过上面的函数，不能直接写表

-- 函数权限：Supabase 默认允许网页调用 public 里的所有函数，所以先全部收回
revoke execute on function public.details_ok(text[]), public.handle_new_user(), public.my_boards(),
  public.my_friends(), public.visible_boards(), public.visible_users(), public.can_view(uuid),
  public.can_edit(uuid), public.is_leader(uuid), public.can_edit_folder(text), public.photo_used(text),
  public.restaurants_guard(), public.comments_touch(), public.votes_sync(),
  public.save_ranking(jsonb), public.vote(uuid, integer), public.username_taken(text),
  public.send_friend_request(text), public.answer_friend_request(uuid, boolean), public.remove_friend(uuid),
  public.set_remark(uuid, text),
  public.create_group(text, text), public.invite_to_group(uuid, uuid),
  public.answer_group_invite(uuid, boolean), public.kick_member(uuid, uuid, boolean), public.leave_group(uuid)
  from public, anon, authenticated;
grant execute on function public.username_taken(text) to anon, authenticated;
grant execute on function public.details_ok(text[]), public.my_boards(),
  public.my_friends(), public.visible_boards(), public.visible_users(), public.can_view(uuid),
  public.can_edit(uuid), public.is_leader(uuid), public.can_edit_folder(text), public.photo_used(text),
  public.save_ranking(jsonb), public.vote(uuid, integer),
  public.send_friend_request(text), public.answer_friend_request(uuid, boolean), public.remove_friend(uuid),
  public.set_remark(uuid, text),
  public.create_group(text, text), public.invite_to_group(uuid, uuid),
  public.answer_group_invite(uuid, boolean), public.kick_member(uuid, uuid, boolean), public.leave_group(uuid)
  to authenticated;

-- 写成 (select f())：一次查询只算一遍，不会每一行都算
create policy "boards: 能看的和被邀请的" on public.boards
  for select to authenticated
  using (id = any ((select public.visible_boards())::uuid[])
         or id in (select i.board_id from public.group_invites i where i.user_id = (select auth.uid())));
create policy "boards: 组长能改" on public.boards
  for update to authenticated
  using (leader_id = (select auth.uid()))
  with check (leader_id = (select auth.uid()));
create policy "boards: 组长能解散" on public.boards
  for delete to authenticated using (leader_id = (select auth.uid()));

create policy "profiles: 能看到的人" on public.profiles
  for select to authenticated using (id = any ((select public.visible_users())::uuid[]));
create policy "profiles: 改自己的资料" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy "board_members: 能看的组" on public.board_members
  for select to authenticated using (board_id = any ((select public.visible_boards())::uuid[]));

create policy "friendships: 自己的" on public.friendships
  for select to authenticated using ((select auth.uid()) in (user_a, user_b));
create policy "friend_requests: 自己发的和收到的" on public.friend_requests
  for select to authenticated using ((select auth.uid()) in (from_user, to_user));
create policy "friend_requests: 撤回自己发的" on public.friend_requests
  for delete to authenticated using (from_user = (select auth.uid()));

create policy "friend_remarks: 自己写的" on public.friend_remarks
  for select to authenticated using (user_id = (select auth.uid()));

create policy "group_invites: 收到的和自己组的" on public.group_invites
  for select to authenticated using (user_id = (select auth.uid()) or public.is_leader(board_id));
create policy "group_invites: 组长能撤回" on public.group_invites
  for delete to authenticated using (public.is_leader(board_id));

create policy "lists: 能看的" on public.lists
  for select to authenticated using (board_id = any ((select public.visible_boards())::uuid[]));
create policy "lists: 组长能加" on public.lists
  for insert to authenticated with check (public.is_leader(board_id));
create policy "lists: 组长能改" on public.lists
  for update to authenticated
  using (public.is_leader(board_id))
  with check (public.is_leader(board_id));
create policy "lists: 组长能删" on public.lists
  for delete to authenticated using (public.is_leader(board_id));

create policy "restaurants: 能看的" on public.restaurants
  for select to authenticated using (board_id = any ((select public.visible_boards())::uuid[]));
create policy "restaurants: 往自己的组里加" on public.restaurants
  for insert to authenticated with check (public.can_edit(board_id));
create policy "restaurants: 改自己组里的" on public.restaurants
  for update to authenticated
  using (public.can_edit(board_id))
  with check (public.can_edit(board_id));
create policy "restaurants: 删自己组里的" on public.restaurants
  for delete to authenticated using (public.can_edit(board_id));

create policy "votes: 只看自己投的" on public.votes
  for select to authenticated using (user_id = (select auth.uid()));

-- 自己写过的留言，就算后来看不到那个组了，也还能在设置里找到、删掉
create policy "comments: 能看的和自己写的" on public.comments
  for select to authenticated
  using (board_id = any ((select public.visible_boards())::uuid[]) or author_id = (select auth.uid()));
-- 留言（不是回复）不能留在自己的组；回复哪里都可以（包括回复别人留在自己组里的言）
create policy "comments: 留言和回复" on public.comments
  for insert to authenticated
  with check (author_id = (select auth.uid())
              and public.can_view(board_id)
              and (parent_id is not null or not public.can_edit(board_id)));
create policy "comments: 改自己的" on public.comments
  for update to authenticated
  using (author_id = (select auth.uid()))
  with check (author_id = (select auth.uid()));
create policy "comments: 删自己的" on public.comments
  for delete to authenticated using (author_id = (select auth.uid()));

commit;
