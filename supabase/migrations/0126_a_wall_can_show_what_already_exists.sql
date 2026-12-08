-- 0126_a_wall_can_show_what_already_exists.sql
--
-- WHAT IS WRONG
-- 0125 made posts last a fortnight, which stops the wall emptying. It does
-- nothing about the wall being empty RIGHT NOW: three posts have ever been
-- written and all three have expired. Meanwhile thirteen real open slots from
-- two real stylists are sitting in `availability` where only somebody who
-- opens that stylist's shop will ever see them.
--
-- WHAT THIS DOES
-- One reader, open_slots_near(miles), returning the open slots a member could
-- actually apply to, nearest first, so the Salon Floor can show the supply
-- that already exists instead of a blank page.
--
-- ⚠️ IT IS NOT A POST AND MUST NOT BECOME ONE. Nothing is written to
-- status_posts. Inventing a post that a stylist did not type, under her name,
-- is putting words in a member's mouth, and the floor's own rule is that
-- "nobody is listed here because they exist, only because they posted". The
-- surface renders this as its own block, labelled as slots, because the honest
-- version of a quiet wall is "here is what IS available", not a fake crowd.
--
-- ⚠️ THE FILTERS ARE COPIED FROM notify_models_of_availability ON PURPOSE,
-- and the duplication is the thing to watch: open, in the future, carrying at
-- least one active treatment, and not contested. A slot that fails any of
-- those is one a member cannot apply to, and showing it is worse than showing
-- nothing. If that definition ever moves, it now has to move in two places;
-- the alternative was a view both could read, which is the better shape and is
-- not what tonight's work is for.
--
-- ⚠️ `left join me on true`, NOT `cross join me`, AND THE VERIFY BLOCK IS WHY
-- THAT IS KNOWN. The first draft cross-joined the viewer's row. When auth.uid()
-- matches no user the CTE is EMPTY, a cross join against an empty set is
-- empty, and the function returned nothing at all — ten open slots, zero rows.
-- Every signed-in caller has a users row so this would have looked perfect in
-- testing and failed only for a session whose row had gone. A verify block
-- that counted the slots independently caught it before it was applied.
--
-- ⚠️ VIEWER FROM auth.uid(), NOT AN ARGUMENT. Same posture as
-- notify_models_of_availability and invite_model: a caller cannot aim this at
-- somebody else's coordinates, so it cannot be used to ask "what is near THIS
-- person". The radius is the only thing a caller chooses.

begin;

do $guard$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'open_slots_near'
  ) then
    raise exception '0126: open_slots_near already exists';
  end if;
end
$guard$;

create function public.open_slots_near(p_radius_mi double precision default null)
returns table (
  slot_id        uuid,
  provider_id    uuid,
  provider_name  text,
  provider_pic   text,
  slot_date      date,
  start_time     time,
  price_pence    integer,
  treatments     text,
  distance_mi    double precision
)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $fn$
  with me as (
    select latitude as lat, longitude as lng
      from public.users where id = auth.uid()
  )
  select
    a.id,
    p.id,
    coalesce(nullif(btrim(p.name), ''), 'A stylist'),
    p.profile_pic_url,
    a.date,
    a.start_time,
    a.price_pence,
    t.label,
    dist.d
  from public.availability a
  join public.providers p on p.id = a.provider_id
  left join public.slot_contention(p.id) c on c.availability_id = a.id
  left join me on true
  cross join lateral (
    select case
      when me.lat is null or me.lng is null
        or p.latitude is null or p.longitude is null
      then null::double precision
      else 3959 * acos(
        greatest(-1.0, least(1.0,
          cos(radians(me.lat)) * cos(radians(p.latitude)) *
          cos(radians(p.longitude) - radians(me.lng)) +
          sin(radians(me.lat)) * sin(radians(p.latitude))
        ))
      )
    end as d
  ) dist
  cross join lateral (
    select coalesce(
             string_agg(
               coalesce(nullif(btrim(pt.name), ''), nullif(btrim(pt.category), '')),
               ', ' order by pt.name),
             'An appointment') as label
      from public.provider_treatments pt
     where pt.id = any (a.active_treatments)
  ) t
  where p.is_published
    and a.is_taken is not true
    and coalesce(c.contested, false) is false
    and coalesce(array_length(a.active_treatments, 1), 0) > 0
    and ((a.date + a.start_time) at time zone 'Europe/London') > now()
    and p.user_id is distinct from auth.uid()
    and not public.is_blocked_pair(auth.uid(), p.user_id)
    and (
      p_radius_mi is null
      or (dist.d is not null and dist.d <= p_radius_mi)
    )
  order by dist.d asc nulls last, a.date, a.start_time, a.id
  limit 30;
$fn$;

-- 0120/0121 posture: nothing is callable by the open internet by default.
revoke all on function public.open_slots_near(double precision) from public;
revoke all on function public.open_slots_near(double precision) from anon;
grant execute on function public.open_slots_near(double precision) to authenticated;

do $verify$
declare
  v_open   integer;
  v_seen   integer;
  v_anon   boolean;
begin
  -- What the honest answer should be, computed independently of the function.
  select count(*) into v_open
    from public.availability a
    join public.providers p on p.id = a.provider_id
    left join public.slot_contention(p.id) c on c.availability_id = a.id
   where p.is_published
     and a.is_taken is not true
     and coalesce(c.contested, false) is false
     and coalesce(array_length(a.active_treatments, 1), 0) > 0
     and ((a.date + a.start_time) at time zone 'Europe/London') > now();

  -- Called with no session, auth.uid() is null, so the self and block filters
  -- are no-ops and every open slot should come back. That is the only reading
  -- available inside a migration, and it still exercises the real filters.
  select count(*) into v_seen from public.open_slots_near(null);

  if v_seen <> least(v_open, 30) then
    raise exception '0126 verify: % open slots exist, the function returned %', v_open, v_seen;
  end if;

  select has_function_privilege('anon', 'public.open_slots_near(double precision)', 'execute')
    into v_anon;
  if v_anon then
    raise exception '0126 verify: anon can still execute open_slots_near';
  end if;
end
$verify$;

-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0126', 'a_wall_can_show_what_already_exists',
        'cd190855ad5de08358299cb72870ce55bd2f8e8fe5063ad601c4d2a1adb1c5c4', 'claude-opus-5');

commit;
