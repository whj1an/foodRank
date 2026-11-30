-- 锐评 · 数据库（第 3 版）
-- 新项目：在 Supabase SQL Editor 里把整份文件运行一次。
-- 已经在用的库：不要运行这份，运行还没运行过的 upgrade-*.sql（最新的是 upgrade-lists.sql）。
-- 从第 1 版（从夯到拉）升级：先运行 upgrade-from-v1.sql，再运行这份。
-- 不要在已经有数据的库上重复运行这份文件。

-- ---------- 表 ----------

-- 库（board）：一个人（或者绑定的两个人）的全部榜单。每个用户注册时自动有一个自己的库；
-- 绑定的两个人共用同一个库，所以一个人添加的东西另一个人也能看到、也能排。
-- 封闭的库（closed，比如「世间万物」）不属于任何人：只有被加进 board_members 的人能看到、能编辑，
-- 其他人在好友列表里看不到它，用网址也进不去。name 是封闭库的名字（普通的库没有名字，网页上显示主人的名字）。
create table public.boards (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  closed     boolean not null default false,
  name       text,
  constraint boards_name_check check (
    (not closed and name is null)
    or (closed and name = btrim(name) and char_length(name) between 1 and 20 and name !~ '[[:cntrl:]]'))
);
create unique index boards_closed_name_key on public.boards (lower(name)) where closed;

-- 用户：用户名就是登录用的名字（小写英文字母和数字，3–20 位）
--   board_id = 自己的库（绑定的两个人是同一个）
--   nickname = 昵称（网页上显示的名字，最多 20 个字；没填就显示用户名。登录还是用用户名）
--   avatar   = 头像在 avatars 桶里的路径（用户 id/随机名.jpg）；没有就显示名字的第一个字
create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  username   text not null unique check (username ~ '^[a-z0-9]{3,20}$'),
  board_id   uuid not null references public.boards (id),
  created_at timestamptz not null default now(),
  nickname   text,
  avatar     text,
  constraint profiles_nickname_check
    check (nickname is null or (nickname = btrim(nickname) and char_length(nickname) between 1 and 20 and nickname !~ '[[:cntrl:]]')),
  constraint profiles_avatar_check
    check (avatar is null or avatar ~ ('^' || id::text || '/[A-Za-z0-9_-]{1,64}\.(jpg|png|webp)$'))
);
create index profiles_board_id_idx on public.profiles (board_id);

-- 封闭库的成员。只能在 SQL Editor 里用 add_to_board / remove_from_board 加、删（见下面）
create table public.board_members (
  board_id   uuid not null references public.boards (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, user_id)
);
create index board_members_user_id_idx on public.board_members (user_id);

-- 榜单（list）：库里的一份排行，在网页左上角的下拉框里选。以前只有 Ottawa / Toronto 两个地区，
-- 现在可以随便加：别的城市、奶茶、电影……名字 1–20 个字，同一个库里不能重名（不分大小写）。
-- 新用户默认有 Ottawa、Toronto 两份；封闭库只有一份，名字和库一样。
create table public.lists (
  id         uuid primary key default gen_random_uuid(),
  board_id   uuid not null references public.boards (id) on delete cascade,
  name       text not null constraint lists_name_check
               check (name = btrim(name) and char_length(name) between 1 and 20 and name !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  constraint lists_id_board_key unique (id, board_id) -- 给 restaurants 的外键用：标签和它的榜单一定在同一个库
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

-- 留言（网页上的「锐评锐评」）：留在榜单（库）下面，每人可以留很多条，每条最多 120 个字。
--   parent_id  = 回复的是哪一条（null = 不是回复）。回复和原留言一定在同一份榜单；
--                原留言删掉时，回复它的（还有回复的回复）一起删掉
--   updated_at = 最后一次改内容的时间；比 created_at 晚就是改过（网页上显示「已编辑」）
-- 只有写的人能改、能删，榜单的主人删不了；自己的榜单不能留言，但可以回复别人的留言（见下面的权限）。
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

-- ---------- 谁能看、谁能改 ----------

-- 当前登录的人自己的库
create function public.my_board()
returns uuid
language sql
stable
security definer set search_path = ''
as $$
  select board_id from public.profiles where id = auth.uid();
$$;

-- 能不能看这个库：普通的库谁都能看（包括没登录的访客）；封闭的库只有成员能看
create function public.can_view(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (
    select 1 from public.boards x
     where x.id = b
       and (not x.closed
            or exists (select 1 from public.board_members m where m.board_id = x.id and m.user_id = auth.uid())));
$$;

-- 能不能改这个库里的东西：自己的库，或者自己是成员的封闭库
create function public.can_edit(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(b = public.my_board(), false)
      or exists (select 1 from public.board_members m where m.board_id = b and m.user_id = auth.uid());
$$;

-- 图片的文件夹（名字就是库 id）能不能往里传、删：和 can_edit 一样，只是文件夹名是文字
create function public.can_edit_folder(f text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(f = public.my_board()::text, false)
      or exists (select 1 from public.board_members m where m.board_id::text = f and m.user_id = auth.uid());
$$;

-- ---------- 自动处理 ----------

-- 新用户注册时：建一个自己的库 + 一条 profile + 两份默认的榜单
-- 用户名重复或格式不对时这里会报错，整个注册会被取消
create function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  b uuid;
begin
  insert into public.boards default values returning id into b;
  insert into public.profiles (id, username, board_id)
  values (
    new.id,
    lower(split_part(new.email, '@', 1)),   -- 登录用的内部邮箱是「用户名@域名」
    b
  );
  insert into public.lists (board_id, name, created_at)
  values (b, 'Ottawa', now()), (b, 'Toronto', now() + interval '1 second');
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 网页（authenticated）写标签时，谁添加、谁排序、什么时候排的、分数都由数据库来记，网页改不了：
--   新加的一律先进待评区；改等级时自动记下排序的人和时间（用数据库的时间，
--   所以两个人同时排同一个，以后点「完成」的那个为准）。
-- 只有名字、细节、图片、等级变了才更新 updated_at（投票改分数、绑定时搬家都不算）。
-- 数据库管理员（在 SQL Editor 里运行的函数，比如绑定 / 解绑）和投票不受这些限制。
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

-- 改留言时：内容变了才记下修改时间（网页上显示「已编辑」）；绑定时搬留言不算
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

-- 点「完成」时一次保存所有刚排好的标签：items = [{ "id": "...", "level": 1–10 或 null }]
-- 在一个事务里完成，所以同一批的排序时间完全相同（页面上同一批按添加时间从左往右排）
create function public.save_ranking(items jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  n integer;
begin
  update public.restaurants r
     set level = (i ->> 'level')::smallint
    from jsonb_array_elements(items) as i
   where r.id = (i ->> 'id')::uuid
     and public.can_edit(r.board_id);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- 投票：v = 1 赞同、-1 反对、0 收回。只能给别人的榜单投（自己的、自己是成员的封闭库都不行）。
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

-- 取消绑定：自己搬到一个新库，并且带走一份解绑前的完整排行（所有榜单、标签、别人投的票；对方的库原样保留）
create function public.unbind()
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  old_board uuid;
  new_board uuid;
begin
  if me is null then
    raise exception '请先登录';
  end if;
  select board_id into old_board from public.profiles where id = me for update;
  if (select count(*) from public.profiles where board_id = old_board) < 2 then
    raise exception '你现在没有和任何人绑定';
  end if;
  insert into public.boards default values returning id into new_board;
  -- 复制品的 id 用「原来的 id + 新库的 id」算出来，这样标签能对上复制过来的榜单，投票能对上复制过来的标签
  insert into public.lists (id, board_id, name, created_at)
  select md5(l.id::text || new_board::text)::uuid, new_board, l.name, l.created_at
    from public.lists l
   where l.board_id = old_board;
  insert into public.restaurants
    (id, board_id, list_id, name, details, photos, level, created_by, created_at, ranked_by, ranked_at, updated_at)
  select md5(r.id::text || new_board::text)::uuid, new_board, md5(r.list_id::text || new_board::text)::uuid,
         r.name, r.details, r.photos, r.level, r.created_by, r.created_at, r.ranked_by, r.ranked_at, r.updated_at
    from public.restaurants r
   where r.board_id = old_board;
  insert into public.votes (restaurant_id, user_id, value, created_at)
  select md5(v.restaurant_id::text || new_board::text)::uuid, v.user_id, v.value, v.created_at
    from public.votes v
    join public.restaurants r on r.id = v.restaurant_id
   where r.board_id = old_board;
  update public.profiles set board_id = new_board where id = me;
end;
$$;

-- 绑定两个人（只能在 SQL Editor 里运行，网页调用不了）：
--   select public.bind_users('第一个用户名', '第二个用户名');
-- 第二个人搬进第一个人的库，第二个人原来库里的东西也一起搬过去，以后两人共用一份。
-- 榜单：同名的（不分大小写，比如两边都有 Ottawa）合成一份，其他的整份搬过去。
-- 留言：两人以前给对方榜单留的言（不算回复），合并以后成了「自己评自己」，删掉（回复它们的也一起删）；
-- 其他留言都搬过来。投票：合并以后成了「给自己投票」的，删掉。
create function public.bind_users(first_user text, second_user text)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  a_board uuid;
  b_board uuid;
begin
  select board_id into a_board from public.profiles where username = lower(first_user);
  select board_id into b_board from public.profiles where username = lower(second_user);
  if a_board is null then raise exception '找不到用户 %', first_user; end if;
  if b_board is null then raise exception '找不到用户 %', second_user; end if;
  if a_board = b_board then raise exception '% 和 % 已经绑定了', first_user, second_user; end if;
  delete from public.comments
   where parent_id is null
     and ((board_id = a_board and author_id in (select id from public.profiles where board_id = b_board))
       or (board_id = b_board and author_id in (select id from public.profiles where board_id = a_board)));
  update public.comments set board_id = a_board where board_id = b_board;
  update public.restaurants r
     set board_id = a_board, list_id = la.id
    from public.lists lb
    join public.lists la on la.board_id = a_board and lower(la.name) = lower(lb.name)
   where lb.board_id = b_board and r.list_id = lb.id;
  delete from public.lists lb
   using public.lists la
   where lb.board_id = b_board and la.board_id = a_board and lower(la.name) = lower(lb.name);
  update public.lists set board_id = a_board where board_id = b_board; -- 里面的标签跟着搬（外键 on update cascade）
  update public.profiles set board_id = a_board where board_id = b_board;
  delete from public.votes v
   using public.restaurants r
   where v.restaurant_id = r.id and r.board_id = a_board
     and v.user_id in (select id from public.profiles where board_id = a_board);
  delete from public.boards where id = b_board;
end;
$$;

-- 封闭榜单（只能在 SQL Editor 里运行）：
--   select public.create_board('世间万物');              -- 建一个（已经有同名的就什么都不做）
--   select public.add_to_board('世间万物', '用户名');        -- 加一个成员（加的是这个人，不是他绑定的人）
--   select public.remove_from_board('世间万物', '用户名');   -- 去掉一个成员（他写过的东西还在）
create function public.create_board(board_name text)
returns uuid
language plpgsql
security definer set search_path = ''
as $$
declare
  b uuid;
begin
  select id into b from public.boards where closed and lower(name) = lower(btrim(board_name));
  if b is null then
    insert into public.boards (closed, name) values (true, btrim(board_name)) returning id into b;
    insert into public.lists (board_id, name) values (b, btrim(board_name));
  end if;
  return b;
end;
$$;

create function public.add_to_board(board_name text, user_name text)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  b uuid;
  u uuid;
begin
  select id into b from public.boards where closed and lower(name) = lower(btrim(board_name));
  if b is null then raise exception '找不到封闭榜单 %（先运行 select public.create_board(''%'');）', board_name, board_name; end if;
  select id into u from public.profiles where username = lower(btrim(user_name));
  if u is null then raise exception '找不到用户 %', user_name; end if;
  insert into public.board_members (board_id, user_id) values (b, u) on conflict do nothing;
end;
$$;

create function public.remove_from_board(board_name text, user_name text)
returns void
language plpgsql
security definer set search_path = ''
as $$
declare
  b uuid;
  u uuid;
begin
  select id into b from public.boards where closed and lower(name) = lower(btrim(board_name));
  if b is null then raise exception '找不到封闭榜单 %', board_name; end if;
  select id into u from public.profiles where username = lower(btrim(user_name));
  if u is null then raise exception '找不到用户 %', user_name; end if;
  delete from public.board_members where board_id = b and user_id = u;
end;
$$;

-- 已经注册过的账号（比如第 1 版里注册的）补一个库、profile 和默认的榜单；用户名不合规的会跳过
do $$
declare
  u record;
  b uuid;
begin
  for u in select id, email from auth.users
           where id not in (select id from public.profiles) order by created_at loop
    begin
      insert into public.boards default values returning id into b;
      insert into public.profiles (id, username, board_id)
      values (u.id,
              lower(split_part(u.email, '@', 1)),
              b);
      insert into public.lists (board_id, name, created_at)
      values (b, 'Ottawa', now()), (b, 'Toronto', now() + interval '1 second');
    exception when others then
      raise notice '跳过 %：%', u.email, sqlerrm;
    end;
  end loop;
end;
$$;

-- ---------- 权限 ----------
-- 普通的库所有人（包括没登录的访客）都能看；封闭的库只有成员能看。
-- 登录的人只能改自己能编辑的库里的东西、自己的昵称和头像、自己写的留言。

alter table public.boards        enable row level security;
alter table public.profiles      enable row level security;
alter table public.board_members enable row level security;
alter table public.lists         enable row level security;
alter table public.restaurants   enable row level security;
alter table public.votes         enable row level security;
alter table public.comments      enable row level security;

-- 表权限（grant）：决定网页能不能碰这张表（和哪几列）；RLS 再决定能碰哪几行。
-- 有些 Supabase 项目不会自动给新表开权限，所以这里明确写出来，先全部收回再按需给。
revoke all on public.boards, public.profiles, public.board_members, public.lists,
  public.restaurants, public.votes, public.comments from anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select on public.boards, public.profiles, public.board_members, public.lists,
  public.restaurants, public.comments to anon, authenticated;
grant select on public.votes to authenticated;
-- 标签：加的时候只能填这几列（谁加的、等级、分数这些由数据库管）；改的时候只能改内容和等级
grant insert (board_id, list_id, name, details, photos) on public.restaurants to authenticated;
grant update (name, details, photos, level) on public.restaurants to authenticated;
grant delete on public.restaurants to authenticated;
-- 榜单：加的时候填「哪个库」和名字，之后只能改名字
grant insert (board_id, name) on public.lists to authenticated;
grant update (name) on public.lists to authenticated;
grant delete on public.lists to authenticated;
-- 用户只能改自己的昵称和头像这两列（用户名、在哪个库都改不了）
grant update (nickname, avatar) on public.profiles to authenticated;
-- 留言：只能填「留给哪份榜单」「回复哪一条」和内容，写的人和时间由数据库记；改的时候只能改内容
grant insert (board_id, parent_id, body) on public.comments to authenticated;
grant update (body) on public.comments to authenticated;
grant delete on public.comments to authenticated;
-- 投票只能通过 vote()，不能直接写 votes 表

-- 函数权限：Supabase 默认允许网页调用 public 里的所有函数，所以先全部收回
revoke execute on function public.details_ok(text[]), public.handle_new_user(), public.my_board(),
  public.can_view(uuid), public.can_edit(uuid), public.can_edit_folder(text),
  public.restaurants_guard(), public.comments_touch(), public.votes_sync(),
  public.save_ranking(jsonb), public.vote(uuid, integer), public.unbind(), public.bind_users(text, text),
  public.create_board(text), public.add_to_board(text, text), public.remove_from_board(text, text)
  from public, anon, authenticated;
grant execute on function public.details_ok(text[]), public.my_board(), public.can_view(uuid),
  public.can_edit(uuid), public.can_edit_folder(text) to anon, authenticated;
grant execute on function public.save_ranking(jsonb), public.vote(uuid, integer), public.unbind() to authenticated;
-- bind_users、create_board、add_to_board、remove_from_board 只给数据库管理员用，不给网页

create policy "boards: 能看的" on public.boards
  for select to anon, authenticated using (public.can_view(id));

create policy "profiles: 所有人可读" on public.profiles
  for select to anon, authenticated using (true);
create policy "profiles: 改自己的昵称和头像" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- 封闭库的成员名单：只有成员自己能看到
create policy "board_members: 成员能看" on public.board_members
  for select to anon, authenticated using (public.can_view(board_id));

create policy "lists: 能看的" on public.lists
  for select to anon, authenticated using (public.can_view(board_id));
create policy "lists: 在自己的库里加" on public.lists
  for insert to authenticated with check (board_id = (select public.my_board()));
create policy "lists: 改自己库里的" on public.lists
  for update to authenticated
  using (board_id = (select public.my_board()))
  with check (board_id = (select public.my_board()));
create policy "lists: 删自己库里的" on public.lists
  for delete to authenticated using (board_id = (select public.my_board()));

create policy "restaurants: 能看的" on public.restaurants
  for select to anon, authenticated using (public.can_view(board_id));
create policy "restaurants: 往能编辑的库里加" on public.restaurants
  for insert to authenticated with check (public.can_edit(board_id));
create policy "restaurants: 改能编辑的库里的" on public.restaurants
  for update to authenticated
  using (public.can_edit(board_id))
  with check (public.can_edit(board_id));
create policy "restaurants: 删能编辑的库里的" on public.restaurants
  for delete to authenticated using (public.can_edit(board_id));

create policy "votes: 只看自己投的" on public.votes
  for select to authenticated using (user_id = (select auth.uid()));

create policy "comments: 能看的" on public.comments
  for select to anon, authenticated using (public.can_view(board_id));
-- 留言（不是回复）不能留在自己的榜单；回复哪里都可以（包括回复别人留在自己榜单上的言）
create policy "comments: 留言和回复" on public.comments
  for insert to authenticated
  with check (author_id = (select auth.uid())
              and public.can_view(board_id)
              and (parent_id is not null or board_id is distinct from (select public.my_board())));
create policy "comments: 改自己的" on public.comments
  for update to authenticated
  using (author_id = (select auth.uid()))
  with check (author_id = (select auth.uid()));
create policy "comments: 删自己的" on public.comments
  for delete to authenticated using (author_id = (select auth.uid()));

-- ---------- 图片 ----------
-- 公开的 photos 桶：谁都能看图（链接里有随机的名字，拿不到链接就看不到）；
-- 登录的人只能往自己能编辑的库的文件夹（库 id/…）里传、删。单张最大 20 MB。

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 20971520,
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
  with check (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1]));
create policy "photos: 删能编辑的库里的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1]));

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
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "avatars: 删自己的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------- 封闭榜单「世间万物」 ----------
-- 先建好，还没有成员。要谁能进去编辑，就在 SQL Editor 里一个一个加（用户名）：
--   select public.add_to_board('世间万物', '用户名');
select public.create_board('世间万物');
