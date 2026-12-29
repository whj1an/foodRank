-- 锐评 · 升级到 2.2：开放邀请码注册 + 上传限额（数据库第 5 版）
--
-- 已经在用的库运行这份：在 Supabase SQL Editor 里整份运行一次（要先运行过 upgrade-groups.sql）。
-- 全部成功才会生效，中间出错就什么都不变。运行之前先导出一份备份（网站的「设置 → 导出备份」）。
-- 现有的账号、组、标签、图片都不动。运行完旧版网页还能用，但请尽快把新版网页（2.2）传上去。
--
-- 会做这些：
--   1. 新账号要有邀请码才能注册，由数据库检查，绕过网页也不行。邀请码在 invite.html 里生成，只有网站主人能用
--   2. 每个人的图片最多 200 MB，全站最多 900 MB，单张最多 8 MB，头像每人最多留 5 张
--   3. 一个组最多 1000 个标签、50 份榜单；一个人 24 小时内最多 200 条留言
--   4. 组里的图片文件没删完，不能解散这个组
--
-- 运行完以后，在 SQL Editor 里还可以这样用：
--   select public.new_invite(5, 7);      → 不用网页也能生成邀请码：5 个人用，7 天内有效
--   select public.allow_username('lily'); → 不用邀请码：一天之内可以在后台 Add user 加 lily 这个账号
--   update public.profiles set photo_mb = 400 where username = 'whj'; → 单独给某个人多一点图片空间
--   select * from public.photo_usage();  → 全站和每个人用了多少图片空间
begin;

-- ★ 运行之前看一眼：网站主人的用户名。只有这个账号能在 invite.html 里生成邀请码
select set_config('ruiping.owner', 'whj', true);

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'boards' and column_name = 'leader_id') then
    raise exception '请先运行 supabase/upgrade-groups.sql';
  end if;
  if to_regclass('public.signup_invites') is not null then
    raise exception '这份升级已经运行过了，不用再运行';
  end if;
  if not exists (select 1 from public.profiles where username = current_setting('ruiping.owner')) then
    raise exception '找不到用户 %，请改一下这份文件上面填的用户名', current_setting('ruiping.owner');
  end if;
  -- 下面的函数要能数到所有人的图片；看不全的话限额会失灵，所以先确认
  if not (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) then
    raise exception '请在 Supabase 的 SQL Editor 里用默认的 postgres 角色运行';
  end if;
  if (select count(*) from information_schema.columns
       where table_schema = 'storage' and table_name = 'objects' and column_name in ('owner_id', 'metadata')) < 2 then
    raise exception 'storage.objects 里没有 owner_id 或 metadata，这份升级用不了';
  end if;
end;
$$;

-- ---------- 邀请码 ----------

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

-- 网站主人：只有 TA 能在 invite.html 里生成邀请码。网页碰不到这张表，要换人、加人就在 SQL Editor 里改：
--   insert into public.site_owners select id from public.profiles where username = '用户名';
create table public.site_owners (
  user_id uuid primary key references public.profiles (id) on delete cascade
);
alter table public.site_owners enable row level security;
revoke all on public.site_owners from anon, authenticated;
insert into public.site_owners select id from public.profiles where username = current_setting('ruiping.owner');

-- 下面四个是 invite.html 用的
create function public.owner_only()
returns void
language plpgsql
stable
security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.site_owners where user_id = auth.uid()) then
    raise exception '只有网站主人能用这个页面';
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
create or replace function public.handle_new_user()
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

-- 网页会先把图缩小，一般一张几百 KB；不超过 8 MB 的动图原样上传
update storage.buckets set file_size_limit = 8388608 where id = 'photos';

drop policy if exists "photos: 传到能编辑的库里" on storage.objects;
create policy "photos: 传到能编辑的库里" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'photos' and public.can_edit_folder((storage.foldername(name))[1])
              and (select public.can_upload_photo()));
-- 组已经没了、文件还在的：传的人自己可以删
create policy "photos: 看自己传的、组没了的" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and owner_id = (select auth.uid())::text
         and not public.is_board_folder((storage.foldername(name))[1]));
create policy "photos: 删自己传的、组没了的" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and owner_id = (select auth.uid())::text
         and not public.is_board_folder((storage.foldername(name))[1]));

drop policy if exists "avatars: 传自己的" on storage.objects;
create policy "avatars: 传自己的" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
              and (select public.can_upload_avatar()));

commit;
