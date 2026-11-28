-- 每家餐厅的图片上限：3 张 → 7 张。
-- 已经在用的库运行一次就行（Supabase → SQL Editor → 粘进去 → Run），不会动现有的餐厅和图片。
-- 先运行这份，再推新的网页代码。新建的库直接用 schema.sql，不用运行这份。

-- 找到原来「最多 3 张」的那条规则，删掉（不管它叫什么名字）
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.restaurants'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%jsonb_array_length(photos)%'
  loop
    execute format('alter table public.restaurants drop constraint %I', c);
  end loop;
end $$;

-- 换成「最多 7 张」
alter table public.restaurants add constraint restaurants_photos_check
  check (jsonb_typeof(photos) = 'array' and jsonb_array_length(photos) <= 7);
