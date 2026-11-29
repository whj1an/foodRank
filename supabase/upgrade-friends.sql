-- 朋友功能：昵称、头像、留言（网页上的「锐评锐评」）。
-- 已经在用的库运行一次就行（Supabase → SQL Editor → 粘进去 → Run），不会动现有的餐厅、图片和账号；运行两次也没关系。
-- 先运行这份，再推新的网页代码。新建的库直接用 schema.sql，不用运行这份。

-- ---------- 昵称和头像 ----------
-- nickname = 昵称（网页上显示的名字，最多 20 个字；没填就显示用户名。登录还是用用户名）
-- avatar   = 头像在 avatars 桶里的路径（用户 id/随机名.jpg）
alter table public.profiles add column if not exists nickname text;
alter table public.profiles add column if not exists avatar text;
alter table public.profiles drop constraint if exists profiles_nickname_check;
alter table public.profiles add constraint profiles_nickname_check
  check (nickname is null or (nickname = btrim(nickname) and char_length(nickname) between 1 and 20 and nickname !~ '[[:cntrl:]]'));
alter table public.profiles drop constraint if exists profiles_avatar_check;
alter table public.profiles add constraint profiles_avatar_check
  check (avatar is null or avatar ~ ('^' || id::text || '/[A-Za-z0-9_-]{1,64}\.(jpg|png|webp)$'));

-- 用户只能改自己的昵称和头像这两列（用户名、在哪个库都改不了）
grant update (nickname, avatar) on public.profiles to authenticated;
drop policy if exists "profiles: 改自己的昵称和头像" on public.profiles;
create policy "profiles: 改自己的昵称和头像" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- 头像放在公开的 avatars 桶里：谁都能看；每个人只能往自己的文件夹（用户 id/…）里传、删
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "avatars: 看自己的" on storage.objects;
create policy "avatars: 看自己的" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "avatars: 传自己的" on storage.objects;
create policy "avatars: 传自己的" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "avatars: 删自己的" on storage.objects;
create policy "avatars: 删自己的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------- 留言 ----------
-- 留在别人的榜单（库）下面。每个人在每份榜单最多留一条，最多 120 个字；
-- 只有写的人能改、能删，榜单的主人删不了；自己（和绑定的人）的榜单不能留。
create table if not exists public.comments (
  id         uuid primary key default gen_random_uuid(),
  board_id   uuid not null references public.boards (id) on delete cascade,
  author_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body       text not null check (char_length(body) <= 120 and body ~ '\S'), -- 至少有一个不是空白的字
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (board_id, author_id)
);
create index if not exists comments_author_id_idx on public.comments (author_id);

-- 改留言时记下修改时间
create or replace function public.comments_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists comments_touch on public.comments;
create trigger comments_touch before update on public.comments
  for each row execute function public.comments_touch();
revoke execute on function public.comments_touch() from public, anon, authenticated;

alter table public.comments enable row level security;
revoke all on public.comments from anon, authenticated;
grant select on public.comments to anon, authenticated;
-- 只能填「留给哪份榜单」和内容，写的人和时间由数据库记；改的时候只能改内容
grant insert (board_id, body) on public.comments to authenticated;
grant update (body) on public.comments to authenticated;
grant delete on public.comments to authenticated;

drop policy if exists "comments: 所有人可读" on public.comments;
create policy "comments: 所有人可读" on public.comments
  for select to anon, authenticated using (true);
drop policy if exists "comments: 给别人的榜单留言" on public.comments;
create policy "comments: 给别人的榜单留言" on public.comments
  for insert to authenticated
  with check (author_id = (select auth.uid()) and board_id <> (select public.my_board()));
drop policy if exists "comments: 改自己的留言" on public.comments;
create policy "comments: 改自己的留言" on public.comments
  for update to authenticated
  using (author_id = (select auth.uid()))
  with check (author_id = (select auth.uid()) and board_id <> (select public.my_board()));
drop policy if exists "comments: 删自己的留言" on public.comments;
create policy "comments: 删自己的留言" on public.comments
  for delete to authenticated using (author_id = (select auth.uid()));

-- ---------- 绑定 ----------
-- 绑定时顺便处理留言：两人互相留过的言，合并以后成了「自己评自己」，删掉；
-- 第二个人的榜单收到的留言搬过来（同一个人在两边都留过的，只留第一个人榜单上的那条）。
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
   where (board_id = a_board and author_id in (select id from public.profiles where board_id = b_board))
      or (board_id = b_board and author_id in (select id from public.profiles where board_id = a_board));
  update public.comments set board_id = a_board
   where board_id = b_board
     and author_id not in (select author_id from public.comments where board_id = a_board);
  update public.restaurants set board_id = a_board where board_id = b_board;
  update public.profiles set board_id = a_board where board_id = b_board;
  delete from public.boards where id = b_board; -- 没搬过来的留言跟着一起删掉
end;
$$;
revoke execute on function public.bind_users(text, text) from public, anon, authenticated;
