-- 锐评 · 数据库（第 6 版：好友 + 组 + 邀请码注册 + 上传限额 + 消息 + 管理页面）
--
-- 新项目：在 Supabase SQL Editor 里把整份文件运行一次。
-- 已经在用的库：不要运行这份，运行还没运行过的 upgrade-*.sql（最新的是 upgrade-messages.sql）。
-- 从第 1 版（从夯到拉）升级：先运行 upgrade-from-v1.sql，再运行这份。
-- 不要在已经有数据的库上重复运行这份文件。

-- ---------- 表 ----------

-- 用户：用户名就是登录用的名字（小写英文字母和数字，3–20 位），不能重复，加好友也是用它
--   nickname = 昵称（网页上显示的名字，最多 20 个字；没填就显示用户名。登录还是用用户名）
--   avatar   = 头像在 avatars 桶里的路径（用户 id/随机名.jpg）；没有就显示名字的第一个字
create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  username   text not null unique check (username ~ '^[a-z0-9]{3,20}$'),
  created_at timestamptz not null default now(),
  nickname   text,
  avatar     text,
  constraint profiles_nickname_check
    check (nickname is null or (nickname = btrim(nickname) and char_length(nickname) between 1 and 20 and nickname !~ '[[:cntrl:]]')),
  constraint profiles_avatar_check
    check (avatar is null or avatar ~ ('^' || id::text || '/[A-Za-z0-9_-]{1,64}\.(jpg|png|webp)$'))
);

-- 组（表名还叫 boards）：所有榜单都在组里。一个组 1–7 个人，每个人最多当 3 个组的组长，同一个组长的组不能重名
--   leader_id   = 组长（在后台把这个用户删掉的话会变成空，组员和内容都还在，可以在 SQL Editor 里换一个组长）
--   closed      = 封闭：只有组员能看；不封闭的，组里任何人的好友也能看
create table public.boards (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  closed      boolean not null default false,
  name        text not null,
  leader_id   uuid references public.profiles (id) on delete set null,
  constraint boards_name_check
    check (name = btrim(name) and char_length(name) between 1 and 20 and name !~ '[[:cntrl:]]')
);
create unique index boards_leader_name_key on public.boards (leader_id, lower(name));

-- 组里的人（组长也在里面）
create table public.board_members (
  board_id   uuid not null references public.boards (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, user_id)
);
create index board_members_user_id_idx on public.board_members (user_id);

-- 榜单（list）：组里的一份排行，在网页左上角的下拉框里选。以前只有 Ottawa / Toronto 两个地区，
-- 现在可以随便加：别的城市、奶茶、电影……名字 1–20 个字，同一个组里不能重名（不分大小写）。
-- 新建组的时候里面先有一份空的。
create table public.lists (
  id         uuid primary key default gen_random_uuid(),
  board_id   uuid not null references public.boards (id) on delete cascade,
  name       text not null constraint lists_name_check
               check (name = btrim(name) and char_length(name) between 1 and 20 and name !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  constraint lists_id_board_key unique (id, board_id) -- 给 restaurants 的外键用：标签和它的榜单一定在同一个组
);
create unique index lists_board_name_key on public.lists (board_id, lower(name));

-- 每条细节最多 120 个字
create function public.details_ok(arr text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(bool_and(char_length(d) between 1 and 120), true) from unnest(arr) as d;
$$;

-- 标签（页面上的一个方块）。以前只有餐厅，现在什么都可以排，表名还叫 restaurants
--   list_id = 在哪份榜单里（榜单删掉，里面的标签跟着删掉）
--   level   = 等级 1–10（10 = A，1 = F；夯拉样式：10 夯、8 顶级、6 人上人、4 NPC、2 拉、1 拉完了，
--             9、7、5、3 夹在上下两个中间，比如 9 是「夯和顶级之间」）；null = 还在待评区
--   photos  = 最多 7 张图：[{ "src": 图片路径, "thumb": 缩略图路径 }]，第一张是封面
--   score   = 别人投票的总分（赞同 +1、反对 -1，可以是负数），投票时自动算，网页改不了
create table public.restaurants (
  id         uuid primary key default gen_random_uuid(),
  board_id   uuid not null references public.boards (id) on delete cascade,
  list_id    uuid not null,
  name       text not null check (char_length(btrim(name)) between 1 and 80),
  details    text[] not null default '{}' check (cardinality(details) <= 20 and public.details_ok(details)),
  photos     jsonb not null default '[]' check (jsonb_typeof(photos) = 'array' and jsonb_array_length(photos) <= 7),
  level      smallint check (level between 1 and 10),
  score      integer not null default 0,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  ranked_by  uuid references public.profiles (id) on delete set null,
  ranked_at  timestamptz,
  updated_at timestamptz not null default now(),
  constraint restaurants_list_fk foreign key (list_id, board_id)
    references public.lists (id, board_id) on delete cascade on update cascade
);
create index restaurants_board_id_idx on public.restaurants (board_id);
create index restaurants_list_id_idx on public.restaurants (list_id);
-- 删图片前要查还有没有标签在用
create index restaurants_photos_idx on public.restaurants using gin (photos jsonb_path_ops);

-- 投票：别人榜单上的标签，每人每个标签最多一票：赞同 1 或反对 -1（再点一次就收回）。
-- 只能通过 vote() 投；谁投了什么只有自己看得到，别人只看到总分（restaurants.score）。
create table public.votes (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  value         smallint not null check (value in (-1, 1)),
  created_at    timestamptz not null default now(),
  primary key (restaurant_id, user_id)
);
create index votes_user_id_idx on public.votes (user_id);

-- 留言（网页上的「锐评锐评」）：留在组下面，每人可以留很多条，每条最多 120 个字。
--   parent_id  = 回复的是哪一条（null = 不是回复）。回复和原留言一定在同一个组；
--                原留言删掉时，回复它的（还有回复的回复）一起删掉
--   updated_at = 最后一次改内容的时间；比 created_at 晚就是改过（网页上显示「已编辑」）
-- 只有写的人能改、能删，组长删不了；自己的组不能留言，但可以回复别人的留言（见下面的权限）。
create table public.comments (
  id         uuid primary key default gen_random_uuid(),
  board_id   uuid not null references public.boards (id) on delete cascade,
  author_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  parent_id  uuid,
  body       text not null check (char_length(body) <= 120 and body ~ '\S'), -- 至少有一个不是空白的字
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint comments_id_board_key unique (id, board_id),
  constraint comments_parent_fk foreign key (parent_id, board_id)
    references public.comments (id, board_id) on delete cascade
);
create index comments_board_id_idx on public.comments (board_id);
create index comments_author_id_idx on public.comments (author_id);
create index comments_parent_id_idx on public.comments (parent_id);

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

-- ---------- 谁能看、谁能改 ----------

-- 自己在的组（组长和组员都算）
create function public.my_boards()
returns uuid[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(board_id), '{}') from public.board_members where user_id = auth.uid();
$$;

-- 自己的好友
create function public.my_friends()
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
create function public.visible_boards()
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

create function public.can_view(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(b = any (public.visible_boards()), false);
$$;

-- 能不能往这个组里添加、排序：组长和组员
create function public.can_edit(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(b = any (public.my_boards()), false);
$$;

-- 是不是这个组的组长（改名、开放 / 封闭、榜单、成员都只有组长能管）
create function public.is_leader(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.boards where id = b and leader_id = auth.uid());
$$;

-- 看得到名字和头像的人：自己、好友、有好友申请来往的，
-- 还有看得到的组里的人（包括已经离组、但是留下了标签或留言的）
create function public.visible_users()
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
create function public.can_edit_folder(f text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(f = any (public.my_boards()::text[]), false);
$$;

-- 还有没有标签在用这张图（包括自己看不到的组）：删图片文件之前先问一下
create function public.photo_used(src text)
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
create function public.username_taken(user_name text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles where username = lower(btrim(user_name)));
$$;

-- 谁能注册：每行要么是一个邀请码，要么是一个提前允许的用户名（在后台 Add user 时用）。
-- 网页碰不到这张表，只能用 invite_ok() 问一个邀请码能不能用
create table public.signup_invites (
  id         uuid primary key default gen_random_uuid(),
  code       text unique,  -- 邀请码（大写，没有横线）
  username   text unique,  -- 提前允许的用户名
  max_uses   integer not null default 1,
  uses       integer not null default 0,
  used_by    text[] not null default '{}', -- 用它注册的人的用户名
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint signup_invites_kind_check check ((code is null) <> (username is null)),
  constraint signup_invites_uses_check check (max_uses between 1 and 100 and uses between 0 and max_uses)
);
alter table public.signup_invites enable row level security;
revoke all on public.signup_invites from anon, authenticated;

-- 邀请码写成大写、没有横线和空格的样子（输入的时候大小写、横线都不影响）
create function public.clean_invite(invite text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(regexp_replace(invite, '[^A-Za-z0-9]', '', 'g'));
$$;

-- 生成一个邀请码：people 个人用，days 天内有效。10 位，没有容易看错的 I、O、0、1。只能在 SQL Editor 里用（网页用下面的 make_invite）
create function public.new_invite(people integer default 1, days integer default 30)
returns text
language plpgsql
set search_path = ''
as $$
declare
  letters constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea := uuid_send(gen_random_uuid());
  c text := '';
  i integer;
begin
  foreach i in array array[0, 1, 2, 3, 4, 5, 9, 10, 11, 12] loop -- 跳过 uuid 里固定不变的那两个字节
    c := c || substr(letters, (get_byte(bytes, i) & 31) + 1, 1);
  end loop;
  insert into public.signup_invites (code, max_uses, expires_at) values (c, people, now() + make_interval(days => days));
  return left(c, 5) || '-' || right(c, 5);
end;
$$;

-- 提前允许一个用户名：days 天之内，可以不用邀请码、直接在后台 Add user 加这个账号。只能在 SQL Editor 里用
create function public.allow_username(user_name text, days integer default 1)
returns text
language plpgsql
set search_path = ''
as $$
declare
  u text := lower(btrim(user_name));
begin
  if u !~ '^[a-z0-9]{3,20}$' then
    raise exception '用户名只能用英文字母和数字，3–20 位';
  end if;
  if exists (select 1 from public.profiles where username = u) then
    raise exception '这个用户名已经有人用了';
  end if;
  insert into public.signup_invites (username, expires_at) values (u, now() + make_interval(days => days))
  on conflict (username) do update set uses = 0, expires_at = excluded.expires_at;
  return '可以去 Authentication → Users → Add user 加 ' || u || ' 了';
end;
$$;

-- 这个邀请码现在能不能用（注册时先问一下；没登录也能问，只回答能不能）
create function public.invite_ok(invite text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.signup_invites
                  where code = public.clean_invite(invite) and uses < max_uses and expires_at > now());
$$;

-- 网站主人：只有 TA 能用管理页面 admin.html（生成邀请码、看反馈和用量、管理用户）。网页碰不到这张表，要换人、加人就在 SQL Editor 里改：
--   insert into public.site_owners select id from public.profiles where username = '用户名';
create table public.site_owners (
  user_id uuid primary key references public.profiles (id) on delete cascade
);
alter table public.site_owners enable row level security;
revoke all on public.site_owners from anon, authenticated;

-- 下面四个是 admin.html 里「邀请码」用的
create function public.owner_only()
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

create function public.make_invite(people integer, days integer)
returns text
language plpgsql
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  if (people between 1 and 100 and days between 1 and 365) is not true then
    raise exception '人数要在 1–100 之间，天数要在 1–365 之间';
  end if;
  return public.new_invite(people, days);
end;
$$;

create function public.list_invites()
returns table (id uuid, code text, uses integer, max_uses integer, used_by text[], expires_at timestamptz)
language plpgsql
stable
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  return query
    select i.id, left(i.code, 5) || '-' || right(i.code, 5), i.uses, i.max_uses, i.used_by, i.expires_at
      from public.signup_invites i
     where i.code is not null
     order by i.created_at desc, i.id
     limit 200;
end;
$$;

-- 作废：没人用过的直接删掉；有人用过的留着记录，但是马上过期
create function public.cancel_invite(invite_id uuid)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  perform public.owner_only();
  delete from public.signup_invites where id = invite_id and code is not null and uses = 0;
  update public.signup_invites set expires_at = now() where id = invite_id and code is not null and expires_at > now();
end;
$$;

-- 新用户注册时建一条 profile，一开始没有组。要有能用的邀请码（注册时放在 user metadata 的 invite 里），
-- 或者用户名是提前允许的。没有邀请码、用户名重复或格式不对时这里会报错，整个注册会被取消，邀请码也不会被用掉
create function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  u text := lower(split_part(new.email, '@', 1));   -- 登录用的内部邮箱是「用户名@域名」
begin
  update public.signup_invites set uses = uses + 1, used_by = used_by || u
   where code = public.clean_invite(new.raw_user_meta_data ->> 'invite') and uses < max_uses and expires_at > now();
  if not found then
    update public.signup_invites set uses = uses + 1, used_by = used_by || u
     where username = u and uses < max_uses and expires_at > now();
    if not found then
      raise exception '要有邀请码才能注册';
    end if;
  end if;
  insert into public.profiles (id, username) values (new.id, u);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- 自动处理 ----------

-- 网页（authenticated）写标签时，谁添加、谁排序、什么时候排的、分数都由数据库来记，网页改不了：
--   新加的一律先进待评区；改等级时自动记下排序的人和时间（用数据库的时间；
--   几个人同时排同一个，先保存的算数，见 save_ranking）。
-- 只有名字、细节、图片、等级变了才更新 updated_at（投票改分数不算）。
-- 数据库管理员（SQL Editor，还有踢人这些函数）和投票不受这些限制。
create function public.restaurants_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user = 'authenticated' then
      new.created_by := auth.uid();
      new.created_at := now();
      new.updated_at := now();
      new.level := null;
      new.ranked_by := null;
      new.ranked_at := null;
      new.score := 0;
    end if;
  else
    if current_user = 'authenticated' then
      new.board_id := old.board_id;
      new.list_id := old.list_id;
      new.created_by := old.created_by;
      new.created_at := old.created_at;
      new.score := old.score;
      if new.level is distinct from old.level then
        new.ranked_by := case when new.level is null then null else auth.uid() end;
        new.ranked_at := case when new.level is null then null else now() end;
      else
        new.ranked_by := old.ranked_by;
        new.ranked_at := old.ranked_at;
      end if;
    end if;
    if (new.name, new.details, new.photos, new.level) is distinct from (old.name, old.details, old.photos, old.level) then
      new.updated_at := now();
    else
      new.updated_at := old.updated_at;
    end if;
  end if;
  return new;
end;
$$;

create trigger restaurants_guard before insert or update on public.restaurants
  for each row execute function public.restaurants_guard();

-- 改留言时：内容变了才记下修改时间（网页上显示「已编辑」）
create function public.comments_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$;

create trigger comments_touch before update on public.comments
  for each row execute function public.comments_touch();

-- 投票变了，标签的总分跟着加减（用加减而不是重新数，两个人同时投也不会算错）
create function public.votes_sync()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.restaurants set score = score + new.value where id = new.restaurant_id;
  elsif tg_op = 'DELETE' then
    update public.restaurants set score = score - old.value where id = old.restaurant_id;
  elsif new.restaurant_id = old.restaurant_id then
    update public.restaurants set score = score + new.value - old.value where id = new.restaurant_id;
  else
    update public.restaurants set score = score - old.value where id = old.restaurant_id;
    update public.restaurants set score = score + new.value where id = new.restaurant_id;
  end if;
  return null;
end;
$$;

create trigger votes_sync after insert or update or delete on public.votes
  for each row execute function public.votes_sync();

-- ---------- 好友 ----------

-- 用用户名发好友申请。对方关闭了好友申请的话，和没有这个用户名一样（除非对方先申请了你）。返回 sent = 发出去了，等对方同意；friends = 对方刚好也申请了你，直接成为好友
create function public.send_friend_request(user_name text)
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
create function public.answer_friend_request(requester uuid, accept boolean)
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
create function public.remove_friend(other uuid)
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
create function public.set_remark(friend uuid, new_remark text)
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
create function public.create_group(group_name text, list_name text)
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
create function public.invite_to_group(b uuid, invitee uuid)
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
create function public.answer_group_invite(b uuid, accept boolean)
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
create function public.kick_member(b uuid, member uuid, keep boolean)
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
create function public.leave_group(b uuid)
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
create function public.save_ranking(items jsonb)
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

-- 投票：v = 1 赞同、-1 反对、0 收回。只能给别人的组投（自己在的组不行）。
-- 返回这个标签现在的总分
create function public.vote(rid uuid, v integer)
returns integer
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  b uuid;
  s integer;
begin
  if me is null then
    raise exception '请先登录';
  end if;
  if v is null or v not in (-1, 0, 1) then
    raise exception '投票只能是 1、0 或 -1';
  end if;
  select board_id into b from public.restaurants where id = rid;
  if b is null or not public.can_view(b) then
    raise exception '这个标签已经不在了';
  end if;
  if public.can_edit(b) then
    raise exception '不能给自己的榜单投票';
  end if;
  if v = 0 then
    delete from public.votes where restaurant_id = rid and user_id = me;
  else
    insert into public.votes (restaurant_id, user_id, value) values (rid, me, v)
    on conflict (restaurant_id, user_id) do update set value = excluded.value;
  end if;
  select score into s from public.restaurants where id = rid;
  return s;
end;
$$;

-- 已经注册过的账号（比如第 1 版里注册的）补一条 profile；用户名不合规的会跳过
do $$
declare
  u record;
begin
  for u in select id, email from auth.users
           where id not in (select id from public.profiles) order by created_at loop
    begin
      insert into public.profiles (id, username) values (u.id, lower(split_part(u.email, '@', 1)));
    exception when others then
      raise notice '跳过 %：%', u.email, sqlerrm;
    end;
  end loop;
end;
$$;

-- ---------- 图片空间 ----------

-- 每个人的图片最多多少 MB（网页改不了，在 SQL Editor 里可以单独给某个人多一点）
alter table public.profiles add column photo_mb integer not null default 200
  constraint profiles_photo_mb_check check (photo_mb between 0 and 900);

-- 这个文件夹是不是一个还在的组
create function public.is_board_folder(f text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.boards where id::text = f);
$$;

-- 算在一个人头上的图：TA 传的，在 TA 现在的组里，或者那个组已经没了。
-- 离组以后留在别人组里的不算（TA 自己也删不了）。限额、清理没用上的图、用量报表都按这个算
create function public.photos_of(u uuid)
returns table (name text, bytes bigint, created_at timestamptz)
language sql
stable
security definer set search_path = ''
as $$
  select o.name, coalesce((o.metadata ->> 'size')::bigint, 0), o.created_at
    from storage.objects o
   where o.bucket_id = 'photos' and o.owner_id = u::text
     and ((storage.foldername(o.name))[1] in (select m.board_id::text from public.board_members m where m.user_id = u)
          or not public.is_board_folder((storage.foldername(o.name))[1]));
$$;

-- 全站的文件（图片和头像）最多多少 MB。Supabase 免费版一共 1 GB，留一点余地；升级了套餐就改大这个数字
create function public.site_mb()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 900;
$$;

create function public.site_full()
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(sum((metadata ->> 'size')::bigint), 0) >= public.site_mb() * 1024 * 1024::bigint from storage.objects;
$$;

-- 还能不能传图。full：null = 能传，site = 全站满了，mine = 自己的空间用完了；mb = 自己最多多少 MB
create function public.photo_room()
returns jsonb
language sql
stable
security definer set search_path = ''
as $$
  select jsonb_build_object('mb', p.photo_mb, 'full',
           case when public.site_full() then 'site'
                when (select coalesce(sum(f.bytes), 0) from public.photos_of(p.id) f) >= p.photo_mb * 1024 * 1024::bigint then 'mine' end)
    from public.profiles p where p.id = auth.uid();
$$;

create function public.can_upload_photo()
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce((select public.photo_room() ->> 'full' is null from public.profiles where id = auth.uid()), false);
$$;

-- 头像每人最多留 5 张（换头像时网页会删掉旧的）
create function public.can_upload_avatar()
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select not public.site_full()
     and (select count(*) from storage.objects
           where bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text) < 5;
$$;

-- 自己传了但是没有标签在用的图（比如传完没点「完成」就关掉了网页）。空间用完的时候网页会先删掉这些。
-- 一天以内的不算：可能正在填
create function public.my_unused_photos()
returns text[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(x.name), '{}')
    from (
      select o.name from public.photos_of(auth.uid()) o
       where o.created_at < now() - interval '1 day'
         and not exists (select 1 from public.restaurants r
                          where r.photos @> jsonb_build_array(jsonb_build_object('src', o.name))
                             or r.photos @> jsonb_build_array(jsonb_build_object('thumb', o.name)))
       limit 500
    ) x;
$$;

-- 组长解散组之前要删掉的图片文件（一次最多 1000 个）。别的组的标签还在用的不算（以前的旧数据可能有）
create function public.group_files(b uuid)
returns text[]
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(array_agg(x.name), '{}')
    from (
      select o.name from storage.objects o
       where public.is_leader(b)
         and o.bucket_id = 'photos' and (storage.foldername(o.name))[1] = b::text
         and not exists (select 1 from public.restaurants r
                          where r.board_id <> b
                            and (r.photos @> jsonb_build_array(jsonb_build_object('src', o.name))
                                 or r.photos @> jsonb_build_array(jsonb_build_object('thumb', o.name))))
       limit 1000
    ) x;
$$;

-- 图片文件没删完就不能解散组：组没了以后谁都删不了那些文件，会一直占着空间。
-- 在 SQL Editor 里删组不受限制
create function public.boards_files_first()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and cardinality(public.group_files(old.id)) > 0 then
    raise exception '组里的图片还没删完，请再点一次「解散这个组」';
  end if;
  return old;
end;
$$;

create trigger boards_files_first before delete on public.boards
  for each row execute function public.boards_files_first();

-- 每个人用了多少图片空间（和限额的算法一样），第一行是全站一共用了多少。只能在 SQL Editor 里用
create function public.photo_usage()
returns table (username text, files bigint, used_mb numeric, limit_mb integer)
language sql
stable
set search_path = ''
as $$
  select x.who, x.files, round(x.bytes / 1048576.0, 1), x.mb
    from (
      select 0 as part, '（全站，包括头像）' as who, count(*) as files,
             coalesce(sum((o.metadata ->> 'size')::bigint), 0) as bytes, public.site_mb() as mb
        from storage.objects o
      union all
      select 1, p.username, count(f.name), coalesce(sum(f.bytes), 0), p.photo_mb
        from public.profiles p left join lateral public.photos_of(p.id) f on true
       group by p.id
    ) x
   order by x.part, x.bytes desc, x.who;
$$;

-- ---------- 条数 ----------

-- 防止有人用脚本狂发。在 SQL Editor 里加的不受限制。先锁一下再数，同时发很多条也不会超过
create function public.row_limits()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_table_name = 'comments' then
    perform pg_advisory_xact_lock(hashtextextended('comments ' || auth.uid(), 0));
    if (select count(*) from public.comments
         where author_id = auth.uid() and created_at > now() - interval '1 day') >= 200 then
      raise exception '你今天的留言太多了，明天再来吧';
    end if;
  elsif tg_table_name = 'lists' then
    perform pg_advisory_xact_lock(hashtextextended('lists ' || new.board_id, 0));
    if (select count(*) from public.lists where board_id = new.board_id) >= 50 then
      raise exception '这个组的榜单满了，最多 50 份';
    end if;
  else
    perform pg_advisory_xact_lock(hashtextextended('restaurants ' || new.board_id, 0));
    if (select count(*) from public.restaurants where board_id = new.board_id) >= 1000 then
      raise exception '这个组的标签满了，最多 1000 个';
    end if;
  end if;
  return new;
end;
$$;

create trigger restaurants_limit before insert on public.restaurants
  for each row execute function public.row_limits();
create trigger lists_limit before insert on public.lists
  for each row execute function public.row_limits();
create trigger comments_limit before insert on public.comments
  for each row execute function public.row_limits();

-- 图片列表里只有 7 组路径，用不了 4000 个字节；不限制的话可以往里面塞很大的东西
alter table public.restaurants add constraint restaurants_photos_size_check check (octet_length(photos::text) <= 4000);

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

-- 邀请码、图片空间、条数
revoke execute on function public.clean_invite(text), public.new_invite(integer, integer),
  public.owner_only(), public.make_invite(integer, integer), public.list_invites(), public.cancel_invite(uuid),
  public.allow_username(text, integer), public.invite_ok(text), public.is_board_folder(text),
  public.photos_of(uuid), public.site_mb(), public.site_full(), public.photo_room(), public.can_upload_photo(),
  public.can_upload_avatar(), public.my_unused_photos(), public.group_files(uuid),
  public.boards_files_first(), public.photo_usage(), public.row_limits()
  from public, anon, authenticated;
grant execute on function public.invite_ok(text) to anon, authenticated;
grant execute on function public.make_invite(integer, integer), public.list_invites(), public.cancel_invite(uuid)
  to authenticated;
grant execute on function public.is_board_folder(text), public.photo_room(), public.can_upload_photo(),
  public.can_upload_avatar(), public.my_unused_photos(), public.group_files(uuid)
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

-- ---------- 图片 ----------
-- 公开的 photos 桶：谁都能看图（链接里有随机的名字，拿不到链接就看不到）；
-- 登录的人只能往自己的组的文件夹（组 id/…）里传、删。单张最大 8 MB，每个人、全站的总量见上面的「图片空间」。

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 8388608,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "photos: 看能编辑的库里的" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1]));
create policy "photos: 传到能编辑的库里" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1])
              and (select public.can_upload_photo()));
create policy "photos: 删能编辑的库里的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1]));

-- 组已经没了、文件还在的：传的人自己可以删
create policy "photos: 看自己传的、组没了的" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and owner_id = (select auth.uid())::text
         and not public.is_board_folder((storage.foldername(name))[1]));
create policy "photos: 删自己传的、组没了的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and owner_id = (select auth.uid())::text
         and not public.is_board_folder((storage.foldername(name))[1]));

-- 公开的 avatars 桶（头像）：谁都能看；每个人只能往自己的文件夹（用户 id/…）里传、删。
-- 网页会先把头像裁成 256×256 的 JPG（几十 KB），这里最大给 2 MB。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "avatars: 看自己的" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "avatars: 传自己的" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
              and (select public.can_upload_avatar()));
create policy "avatars: 删自己的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
