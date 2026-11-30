-- 多份榜单（以前的「地区」）、投票、留言回复、封闭榜单「世间万物」。
-- 已经在用的库运行一次就行（Supabase → SQL Editor → 粘进去 → Run），不会动现有的标签、图片、留言和账号；
-- 运行两次也没关系。整份是一个事务：中间出错的话什么都不会改。
-- 先运行这份，再马上推新的网页代码（中间这一会儿，旧网页会显示空榜单、加不了东西，推完就好）。
-- 新建的库直接用 schema.sql，不用运行这份。

begin;

-- ---------- 封闭的库 ----------
-- closed = 封闭的库（比如「世间万物」）：只有 board_members 里的人能看到、能编辑；name 是它的名字
alter table public.boards add column if not exists closed boolean not null default false;
alter table public.boards add column if not exists name text;
alter table public.boards drop constraint if exists boards_name_check;
alter table public.boards add constraint boards_name_check check (
  (not closed and name is null)
  or (closed and name = btrim(name) and char_length(name) between 1 and 20 and name !~ '[[:cntrl:]]'));
create unique index if not exists boards_closed_name_key on public.boards (lower(name)) where closed;

create table if not exists public.board_members (
  board_id   uuid not null references public.boards (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, user_id)
);
create index if not exists board_members_user_id_idx on public.board_members (user_id);

-- ---------- 榜单（以前的「地区」） ----------
-- 库里的一份排行，名字 1–20 个字，同一个库里不能重名（不分大小写）
create table if not exists public.lists (
  id         uuid primary key default gen_random_uuid(),
  board_id   uuid not null references public.boards (id) on delete cascade,
  name       text not null constraint lists_name_check
               check (name = btrim(name) and char_length(name) between 1 and 20 and name !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  constraint lists_id_board_key unique (id, board_id)
);
create unique index if not exists lists_board_name_key on public.lists (board_id, lower(name));

-- ---------- 能看 / 能改 ----------
-- 能不能看这个库：普通的库谁都能看；封闭的库只有成员能看
create or replace function public.can_view(b uuid)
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
create or replace function public.can_edit(b uuid)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(b = public.my_board(), false)
      or exists (select 1 from public.board_members m where m.board_id = b and m.user_id = auth.uid());
$$;

-- 图片的文件夹（名字就是库 id）能不能往里传、删
create or replace function public.can_edit_folder(f text)
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select coalesce(f = public.my_board()::text, false)
      or exists (select 1 from public.board_members m where m.board_id::text = f and m.user_id = auth.uid());
$$;

-- ---------- 标签：地区 → 榜单；加上投票的总分 ----------
alter table public.restaurants add column if not exists list_id uuid;
alter table public.restaurants add column if not exists score integer not null default 0;

-- 网页写标签时，谁添加、谁排序、什么时候排的、分数都由数据库记；
-- 只有名字、细节、图片、等级变了才更新 updated_at（投票、绑定时搬家都不算）
create or replace function public.restaurants_guard()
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

-- 以前每个库都有 Ottawa、Toronto 两个地区：变成两份榜单，原来的餐厅放进对应的那份
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'restaurants' and column_name = 'region') then
    insert into public.lists (board_id, name, created_at)
    select b.id, x.name, b.created_at + x.k * interval '1 second'
      from public.boards b
     cross join (values ('Ottawa', 0), ('Toronto', 1)) as x(name, k)
     where not b.closed
    on conflict do nothing;
    update public.restaurants r
       set list_id = l.id
      from public.lists l
     where r.list_id is null and l.board_id = r.board_id and lower(l.name) = r.region;
    alter table public.restaurants drop column region;
  end if;
end $$;

alter table public.restaurants alter column list_id set not null;
alter table public.restaurants drop constraint if exists restaurants_list_fk;
alter table public.restaurants add constraint restaurants_list_fk foreign key (list_id, board_id)
  references public.lists (id, board_id) on delete cascade on update cascade;
create index if not exists restaurants_list_id_idx on public.restaurants (list_id);

-- ---------- 投票 ----------
-- 每人每个标签最多一票：赞同 1 或反对 -1；只能通过 vote() 投，谁投了什么只有自己看得到
create table if not exists public.votes (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  value         smallint not null check (value in (-1, 1)),
  created_at    timestamptz not null default now(),
  primary key (restaurant_id, user_id)
);
create index if not exists votes_user_id_idx on public.votes (user_id);

-- 投票变了，标签的总分跟着加减
create or replace function public.votes_sync()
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
drop trigger if exists votes_sync on public.votes;
create trigger votes_sync after insert or update or delete on public.votes
  for each row execute function public.votes_sync();

-- 投票：v = 1 赞同、-1 反对、0 收回。只能给别人的榜单投。返回这个标签现在的总分
create or replace function public.vote(rid uuid, v integer)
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

-- ---------- 留言：每人可以留很多条，可以回复 ----------
-- parent_id = 回复的是哪一条；原留言删掉时，回复它的一起删掉
alter table public.comments drop constraint if exists comments_board_id_author_id_key;
alter table public.comments add column if not exists parent_id uuid;
alter table public.comments drop constraint if exists comments_parent_fk;
alter table public.comments drop constraint if exists comments_id_board_key;
alter table public.comments add constraint comments_id_board_key unique (id, board_id);
alter table public.comments add constraint comments_parent_fk foreign key (parent_id, board_id)
  references public.comments (id, board_id) on delete cascade;
create index if not exists comments_board_id_idx on public.comments (board_id);
create index if not exists comments_parent_id_idx on public.comments (parent_id);

-- 改留言时：内容变了才记下修改时间（网页上显示「已编辑」）
create or replace function public.comments_touch()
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

-- ---------- 注册、排序、绑定、解绑 ----------
-- 新用户注册时：建一个自己的库 + 一条 profile + 两份默认的榜单
create or replace function public.handle_new_user()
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
    lower(split_part(new.email, '@', 1)),
    b
  );
  insert into public.lists (board_id, name, created_at)
  values (b, 'Ottawa', now()), (b, 'Toronto', now() + interval '1 second');
  return new;
end;
$$;

-- 点「完成」时一次保存所有刚排好的标签（自己的库，或者自己是成员的封闭库）
create or replace function public.save_ranking(items jsonb)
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

-- 取消绑定：自己搬到一个新库，带走一份解绑前的完整排行（所有榜单、标签、别人投的票）
create or replace function public.unbind()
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

-- 绑定两个人（只能在 SQL Editor 里运行）：select public.bind_users('第一个用户名', '第二个用户名');
-- 同名的榜单合成一份；互相留过的言（不算回复）删掉；合并后成了「给自己投票」的票删掉
create or replace function public.bind_users(first_user text, second_user text)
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
  update public.lists set board_id = a_board where board_id = b_board;
  update public.profiles set board_id = a_board where board_id = b_board;
  delete from public.votes v
   using public.restaurants r
   where v.restaurant_id = r.id and r.board_id = a_board
     and v.user_id in (select id from public.profiles where board_id = a_board);
  delete from public.boards where id = b_board;
end;
$$;

-- ---------- 封闭榜单（只能在 SQL Editor 里运行） ----------
--   select public.create_board('世间万物');              -- 建一个（已经有同名的就什么都不做）
--   select public.add_to_board('世间万物', '用户名');        -- 加一个成员（只加这个人，不加他绑定的人）
--   select public.remove_from_board('世间万物', '用户名');   -- 去掉一个成员（他写过的东西还在）
create or replace function public.create_board(board_name text)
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

create or replace function public.add_to_board(board_name text, user_name text)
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

create or replace function public.remove_from_board(board_name text, user_name text)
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

-- ---------- 权限 ----------
alter table public.board_members enable row level security;
alter table public.lists         enable row level security;
alter table public.votes         enable row level security;

revoke all on public.boards, public.profiles, public.board_members, public.lists,
  public.restaurants, public.votes, public.comments from anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select on public.boards, public.profiles, public.board_members, public.lists,
  public.restaurants, public.comments to anon, authenticated;
grant select on public.votes to authenticated;
-- 标签：加的时候只能填这几列；改的时候只能改内容和等级
grant insert (board_id, list_id, name, details, photos) on public.restaurants to authenticated;
grant update (name, details, photos, level) on public.restaurants to authenticated;
grant delete on public.restaurants to authenticated;
-- 榜单：加的时候填「哪个库」和名字，之后只能改名字
grant insert (board_id, name) on public.lists to authenticated;
grant update (name) on public.lists to authenticated;
grant delete on public.lists to authenticated;
grant update (nickname, avatar) on public.profiles to authenticated;
-- 留言：只能填「留给哪份榜单」「回复哪一条」和内容；改的时候只能改内容
grant insert (board_id, parent_id, body) on public.comments to authenticated;
grant update (body) on public.comments to authenticated;
grant delete on public.comments to authenticated;

revoke execute on function public.details_ok(text[]), public.handle_new_user(), public.my_board(),
  public.can_view(uuid), public.can_edit(uuid), public.can_edit_folder(text),
  public.restaurants_guard(), public.comments_touch(), public.votes_sync(),
  public.save_ranking(jsonb), public.vote(uuid, integer), public.unbind(), public.bind_users(text, text),
  public.create_board(text), public.add_to_board(text, text), public.remove_from_board(text, text)
  from public, anon, authenticated;
grant execute on function public.details_ok(text[]), public.my_board(), public.can_view(uuid),
  public.can_edit(uuid), public.can_edit_folder(text) to anon, authenticated;
grant execute on function public.save_ranking(jsonb), public.vote(uuid, integer), public.unbind() to authenticated;

drop policy if exists "boards: 所有人可读" on public.boards;
drop policy if exists "boards: 能看的" on public.boards;
create policy "boards: 能看的" on public.boards
  for select to anon, authenticated using (public.can_view(id));

drop policy if exists "board_members: 成员能看" on public.board_members;
create policy "board_members: 成员能看" on public.board_members
  for select to anon, authenticated using (public.can_view(board_id));

drop policy if exists "lists: 能看的" on public.lists;
create policy "lists: 能看的" on public.lists
  for select to anon, authenticated using (public.can_view(board_id));
drop policy if exists "lists: 在自己的库里加" on public.lists;
create policy "lists: 在自己的库里加" on public.lists
  for insert to authenticated with check (board_id = (select public.my_board()));
drop policy if exists "lists: 改自己库里的" on public.lists;
create policy "lists: 改自己库里的" on public.lists
  for update to authenticated
  using (board_id = (select public.my_board()))
  with check (board_id = (select public.my_board()));
drop policy if exists "lists: 删自己库里的" on public.lists;
create policy "lists: 删自己库里的" on public.lists
  for delete to authenticated using (board_id = (select public.my_board()));

drop policy if exists "restaurants: 所有人可读" on public.restaurants;
drop policy if exists "restaurants: 往自己的库里加" on public.restaurants;
drop policy if exists "restaurants: 改自己库里的" on public.restaurants;
drop policy if exists "restaurants: 删自己库里的" on public.restaurants;
drop policy if exists "restaurants: 能看的" on public.restaurants;
drop policy if exists "restaurants: 往能编辑的库里加" on public.restaurants;
drop policy if exists "restaurants: 改能编辑的库里的" on public.restaurants;
drop policy if exists "restaurants: 删能编辑的库里的" on public.restaurants;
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

drop policy if exists "votes: 只看自己投的" on public.votes;
create policy "votes: 只看自己投的" on public.votes
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "comments: 所有人可读" on public.comments;
drop policy if exists "comments: 给别人的榜单留言" on public.comments;
drop policy if exists "comments: 改自己的留言" on public.comments;
drop policy if exists "comments: 删自己的留言" on public.comments;
drop policy if exists "comments: 能看的" on public.comments;
drop policy if exists "comments: 留言和回复" on public.comments;
drop policy if exists "comments: 改自己的" on public.comments;
drop policy if exists "comments: 删自己的" on public.comments;
create policy "comments: 能看的" on public.comments
  for select to anon, authenticated using (public.can_view(board_id));
-- 留言（不是回复）不能留在自己的榜单；回复哪里都可以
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

-- 图片：封闭库的成员也能往封闭库的文件夹里传、删
drop policy if exists "photos: 看自己库里的" on storage.objects;
drop policy if exists "photos: 传到自己库里" on storage.objects;
drop policy if exists "photos: 删自己库里的" on storage.objects;
drop policy if exists "photos: 看能编辑的库里的" on storage.objects;
drop policy if exists "photos: 传到能编辑的库里" on storage.objects;
drop policy if exists "photos: 删能编辑的库里的" on storage.objects;
create policy "photos: 看能编辑的库里的" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1]));
create policy "photos: 传到能编辑的库里" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1]));
create policy "photos: 删能编辑的库里的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1]));

-- ---------- 封闭榜单「世间万物」 ----------
-- 先建好，还没有成员。要谁能进去编辑，就一个一个加（用户名）：
--   select public.add_to_board('世间万物', '用户名');
select public.create_board('世间万物');

commit;
