-- 0123_the_console_cannot_see_the_one_feature_being_used.sql
--
-- WHAT IS WRONG
-- Two real stylists have sent ten invites since 23 November. It is the only
-- provider-initiated feature on Cavy and the only one being used by anybody
-- who is not Micky — and the admin console cannot see a single one of them.
--
-- ⚠️ AND NOT BECAUSE NOBODY BUILT THE SCREEN. `invites` has three RLS
-- policies: a stylist reads her own sent invites, a model reads invites sent
-- to her, a model declines her own. There is no admin SELECT policy at all, so
-- the console reads zero rows and would do even with a page pointed at it.
-- Read from pg_policies, not assumed from the absence of a feature.
--
-- ⚠️ THE ACTIVITY FEED IS THE PLACE IT MATTERS, because the question Micky
-- actually asks of this console is "is the platform being used". It answers
-- that from five types — sign-ups, slots, bookings, photos, favourites — and
-- invites were the one kind of event that happened this week. Ten invites, and
-- the feed showed a quiet week.
--
-- WHAT THIS DOES
--   1. An admin SELECT policy on `invites`.
--   2. 'invite' added to the activity keys, so the sidebar dot counts them.
--
-- ⚠️ THE CHECK CONSTRAINT IS THE AUTHORITY, AND IT IS WHY THIS IS A MIGRATION
-- RATHER THAN A CODE CHANGE. admin_activity_seen_key_known names the eleven
-- keys that may exist, and admin/lib/activity.ts carries the same list with a
-- comment saying the database decides. Adding a key to the console alone would
-- have the watermark INSERT refused by the constraint — which, as that comment
-- says, would look exactly like the feature working.
--
-- ⚠️ A NEW KEY SEEDS AT now() FOR EVERY ADMIN, so the ten existing invites do
-- NOT light the dot. That is the same behaviour every other key has had since
-- 0104 and it is deliberate: a console that opened on a dot for ten things
-- from last week sends you looking for news in history. The Activity FEED
-- shows them immediately, because it reads a 7-day window rather than a
-- watermark. The dot means "since you looked"; the feed means "what happened".
--
-- ⚠️ WHAT THIS DELIBERATELY DOES NOT ADD: a policy letting an admin read
-- invite MESSAGE text is not separate from the above -- `select` is the whole
-- row, so the 445-character note a stylist wrote is now admin-readable. That is
-- intended and it is the same posture as `messages_select_admin`, which has
-- existed since the console did: moderation needs to be able to read what one
-- member sent another. Said out loud here because a privacy posture that
-- arrives as a side effect of a feed is one nobody decided.

begin;

do $guard$
begin
  if exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'invites'
       and policyname = 'invites_select_admin'
  ) then
    raise exception '0123: invites_select_admin already exists';
  end if;

  -- If an admin can already read invites some other way, this migration is
  -- describing a database it is not being applied to.
  if (select count(*) from pg_policies
       where schemaname = 'public' and tablename = 'invites' and cmd = 'SELECT') <> 2 then
    raise exception '0123: expected exactly 2 SELECT policies on invites, found %',
      (select count(*) from pg_policies
        where schemaname='public' and tablename='invites' and cmd='SELECT');
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.admin_activity_seen'::regclass
       and conname = 'admin_activity_seen_key_known'
  ) then
    raise exception '0123: admin_activity_seen_key_known is missing — 0104 is the authority on keys';
  end if;
end
$guard$;

-- 1. The console can read invites.
create policy invites_select_admin
  on public.invites
  for select
  to authenticated
  using (public.is_admin());

-- 2. 'invite' becomes a twelfth activity key.
alter table public.admin_activity_seen
  drop constraint admin_activity_seen_key_known;

alter table public.admin_activity_seen
  add constraint admin_activity_seen_key_known
  check (key = any (array[
    'users', 'providers', 'verification', 'moderation', 'reports', 'messages',
    'signup', 'slot', 'booking', 'photo', 'favourite', 'invite'
  ]));

create or replace function public.admin_activity_counts()
  returns table(key text, new_count integer, muted boolean)
  language plpgsql security definer
  set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_admin uuid := auth.uid();
begin
  if not public.is_admin() then
    raise exception 'admin_activity_counts: not an admin' using errcode = '42501';
  end if;
  if v_admin is null then
    raise exception 'admin_activity_counts: no auth.uid(), so it could not be attributed'
      using errcode = '42501';
  end if;

  insert into public.admin_activity_seen (admin_user_id, key)
  select v_admin, k
  from unnest(array[
    'users', 'providers', 'verification', 'moderation', 'reports', 'messages',
    'signup', 'slot', 'booking', 'photo', 'favourite', 'invite'
  ]) as k
  on conflict (admin_user_id, key) do nothing;

  return query
  with seen as (
    select s.key, s.last_seen_at, s.muted
    from public.admin_activity_seen s
    where s.admin_user_id = v_admin
  )
  select sn.key,
         (case sn.key
            when 'verification' then
              (select count(*) from public.verification_requests vr where vr.status = 'pending')
            when 'moderation' then
              (select count(*) from public.users u
                where u.profile_pic_url is not null and u.profile_pic_reviewed_at is null)
            when 'users' then
              (select count(*) from public.users u where u.created_at > sn.last_seen_at)
            when 'signup' then
              (select count(*) from public.users u where u.created_at > sn.last_seen_at)
            when 'providers' then
              (select count(*) from public.providers p
                where p.first_published_at is not null and p.first_published_at > sn.last_seen_at)
            when 'reports' then
              (select count(*) from public.reports r where r.created_at > sn.last_seen_at)
            when 'messages' then
              (select count(*) from public.messages m where m.created_at > sn.last_seen_at)
            when 'slot' then
              (select count(*) from public.availability a where a.created_at > sn.last_seen_at)
            when 'booking' then
              (select count(*) from public.sessions se where se.created_at > sn.last_seen_at)
            when 'photo' then
              (select count(*) from public.model_photos mp where mp.created_at > sn.last_seen_at)
            when 'favourite' then
              (select count(*) from public.favourites f where f.created_at > sn.last_seen_at)
            -- 0123. A stylist inviting a model is an event, and until now the
            -- only one of these twelve that nothing counted.
            when 'invite' then
              (select count(*) from public.invites i where i.created_at > sn.last_seen_at)
            else 0
          end)::integer as new_count,
         sn.muted
  from seen sn
  order by sn.key;
end
$fn$;

do $verify$
declare
  v_keys  int;
  v_rows  int;
begin
  -- 1. The constraint now admits 'invite' and still refuses nonsense.
  begin
    insert into public.admin_activity_seen (admin_user_id, key)
    values ('00000000-0000-0000-0000-000000000000', 'not_a_key');
    raise exception '0123 verify: the constraint accepted an unknown key';
  exception
    when check_violation then null;
    when foreign_key_violation then null;  -- refused earlier, which is also fine
  end;

  -- 2. The function and the constraint name the same twelve. A key the
  -- function seeds but the constraint refuses is the exact failure 0104's
  -- comment warns about: a watermark for a key nothing counts.
  select count(*) into v_keys
    from unnest(array['users','providers','verification','moderation','reports',
                      'messages','signup','slot','booking','photo','favourite','invite']) k
   where pg_get_constraintdef(
           (select oid from pg_constraint
             where conrelid='public.admin_activity_seen'::regclass
               and conname='admin_activity_seen_key_known')) like '%''' || k || '''%';
  if v_keys <> 12 then
    raise exception '0123 verify: the constraint names % of the 12 keys', v_keys;
  end if;

  if (select pg_get_functiondef(p.oid) from pg_proc p
       join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='admin_activity_counts')
     not like '%when ''invite'' then%' then
    raise exception '0123 verify: admin_activity_counts does not count invites';
  end if;

  -- 3. The admin policy exists and the member policies are untouched.
  if not exists (select 1 from pg_policies
                  where schemaname='public' and tablename='invites'
                    and policyname='invites_select_admin') then
    raise exception '0123 verify: the admin policy was not created';
  end if;
  select count(*) into v_rows from pg_policies
   where schemaname='public' and tablename='invites' and cmd='SELECT';
  if v_rows <> 3 then
    raise exception '0123 verify: expected 3 SELECT policies on invites, found %', v_rows;
  end if;

  -- 4. The ten invites are readable as postgres. Proving the policy works for
  -- a real admin needs that admin's session; what this can assert is that the
  -- rows exist to be read and the count is the one the console should show.
  select count(*) into v_rows from public.invites;
  raise notice '0123: % invites now visible to the console', v_rows;
end
$verify$;
-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0123', 'the_console_cannot_see_the_one_feature_being_used',
        '8d93707a813dcdb78e162627d447f11f29e3ae9b593d7c80b90b4abb842cd03e', 'claude-opus-5');

commit;
