-- 0129_a_stylist_cannot_tell_whether_anyone_looked.sql
--
-- WHAT IS WRONG
-- Ten shops are published. Their owners have no way of knowing whether a
-- single person has ever opened one. Vercel knows — /stylist/[id] took 11
-- pageviews from 6 visitors in three days — but that number lives in an
-- analytics dashboard the stylist cannot see, aggregated across every shop,
-- and it is the one number that would bring her back.
--
-- WHAT THIS DOES
--   1. shop_view_days(provider_id, day, views) — a counter, by day.
--   2. record_shop_view(provider) — increment, callable by anyone.
--   3. RLS so a stylist reads her own and an admin reads all.
--
-- ⚠️ A COUNTER, NOT A LOG. No viewer id, no timestamp finer than the day, no
-- row per visit. "Who looked at my shop" is a different product with a
-- different consent conversation behind it, and a schema that records it is
-- one leaked policy away from answering it. A count per day cannot be turned
-- into a list of people however it is queried.
--
-- ⚠️ THE OWNER'S OWN VISITS DO NOT COUNT. A stylist checking her shop six
-- times while she edits it would otherwise invent her own audience, and the
-- first thing this number has to be is true.
--
-- ⚠️ CALLABLE BY anon ON PURPOSE, AND THAT IS THE RISK WORTH NAMING. Shop
-- pages are reachable without a session, so a signed-out visit has to count or
-- the number undercounts exactly the people a stylist most wants to hear
-- about. That means the function can be called in a loop by anybody, and a
-- stylist could inflate her own figure. She is the only person it would
-- mislead, there is no ranking or payment attached to it, and the alternative
-- — counting only signed-in views — makes it quietly wrong for everyone. Said
-- out loud rather than discovered later.

begin;

do $guard$
begin
  if exists (select 1 from pg_class where relname = 'shop_view_days' and relnamespace = 'public'::regnamespace) then
    raise exception '0129: shop_view_days already exists';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'record_shop_view'
  ) then
    raise exception '0129: record_shop_view already exists';
  end if;
end
$guard$;

create table public.shop_view_days (
  provider_id uuid not null references public.providers(id) on delete cascade,
  day         date not null default current_date,
  views       integer not null default 0,
  primary key (provider_id, day)
);

alter table public.shop_view_days enable row level security;

create policy shop_view_days_select_own
  on public.shop_view_days for select
  to authenticated
  using (
    exists (
      select 1 from public.providers p
       where p.id = shop_view_days.provider_id
         and p.user_id = auth.uid()
    )
    or public.is_admin()
  );

create function public.record_shop_view(p_provider_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
begin
  -- Her own visits are not an audience.
  if exists (
    select 1 from public.providers p
     where p.id = p_provider_id and p.user_id = auth.uid()
  ) then
    return;
  end if;

  -- And a shop nobody can see cannot have been seen.
  if not exists (
    select 1 from public.providers p
     where p.id = p_provider_id and p.is_published
  ) then
    return;
  end if;

  insert into public.shop_view_days (provider_id, day, views)
  values (p_provider_id, current_date, 1)
  on conflict (provider_id, day)
  do update set views = public.shop_view_days.views + 1;
end
$fn$;

revoke all on function public.record_shop_view(uuid) from public;
grant execute on function public.record_shop_view(uuid) to anon;
grant execute on function public.record_shop_view(uuid) to authenticated;

do $verify$
declare
  v_provider uuid;
  v_owner    uuid;
  v_before   integer;
  v_after    integer;
  v_unpub    uuid;
begin
  select p.id, p.user_id into v_provider, v_owner
    from public.providers p where p.is_published limit 1;
  if v_provider is null then
    raise exception '0129 verify: no published shop to probe';
  end if;

  begin
    select coalesce(views, 0) into v_before
      from public.shop_view_days
     where provider_id = v_provider and day = current_date;
    v_before := coalesce(v_before, 0);

    perform public.record_shop_view(v_provider);
    perform public.record_shop_view(v_provider);

    select views into v_after
      from public.shop_view_days
     where provider_id = v_provider and day = current_date;

    if coalesce(v_after, 0) <> v_before + 2 then
      raise exception '0129 verify: two views moved the count from % to %',
        v_before, coalesce(v_after, 0);
    end if;

    -- An unpublished shop records nothing.
    select p.id into v_unpub from public.providers p where not p.is_published limit 1;
    if v_unpub is not null then
      perform public.record_shop_view(v_unpub);
      if exists (select 1 from public.shop_view_days where provider_id = v_unpub) then
        raise exception '0129 verify: an unpublished shop recorded a view';
      end if;
    end if;

    raise exception 'probe rollback';
  exception
    when others then
      if sqlerrm <> 'probe rollback' then
        raise;
      end if;
  end;

  if exists (select 1 from public.shop_view_days) then
    raise exception '0129 verify: the probe left counts behind';
  end if;
end
$verify$;

-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0129', 'a_stylist_cannot_tell_whether_anyone_looked',
        '81a102c22027714ef1c9ad26b24224057500172260322b8cc01d4167216e73e5', 'claude-opus-5');

commit;
