-- 0128_posting_to_an_empty_room_is_why_nobody_posts_twice.sql
--
-- WHAT IS WRONG
-- Two members have ever written to the Salon Floor. Neither got a reply, and
-- neither posted again. Nothing on Cavy tells anybody that a post exists:
-- the wall is a place you have to remember to visit, and 83 of 126 members
-- have never visited it once.
--
-- WHAT THIS DOES
-- A floor post reaches people within ten miles of its author, by notification
-- and by email, at most one a day per recipient.
--
-- ⚠️ THE CAP IS PER RECIPIENT PER DAY, NOT PER POST. availability_notices
-- caps per (provider, model, day), which is right for a stylist posting her
-- own times and wrong here: the floor is one wall, so ten posts in an evening
-- from ten different people would be ten separate claims under that shape and
-- ten emails to the same person. One a day, whoever posted, is the honest
-- reading of "something is happening near you".
--
-- ⚠️ APPROVED ONLY, AND THAT MEANS TWO TRIGGER PATHS. screen_status_post can
-- hold a post at 'pending' for a phone number or a banned word (0072), where
-- only its author can see it. Notifying on insert alone would mail the
-- neighbourhood about a post nobody but the author can read, and notifying on
-- update alone would miss every post that passed screening first time. Both
-- paths exist and both funnel into one function, which is also where the cap
-- lives so the two cannot double up.
--
-- ⚠️ IT IS NOT LIMITED TO MODELS. Every other notice on Cavy goes to models
-- because every other notice is about a stylist's times. The floor is one
-- wall by design — a stylist posting "two spaces Thursday" wants models, and
-- a model posting "after a cut this week" wants stylists — so the audience
-- here is both roles, minus the author.

begin;

do $guard$
begin
  if exists (select 1 from pg_class where relname = 'floor_post_notices' and relnamespace = 'public'::regnamespace) then
    raise exception '0128: floor_post_notices already exists';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'notify_neighbours_of_floor_post'
  ) then
    raise exception '0128: notify_neighbours_of_floor_post already exists';
  end if;
end
$guard$;

create table public.floor_post_notices (
  recipient_user_id uuid not null references public.users(id) on delete cascade,
  notified_on       date not null default current_date,
  constraint floor_post_notices_one_per_day primary key (recipient_user_id, notified_on)
);

alter table public.floor_post_notices enable row level security;

create policy floor_post_notices_select_admin
  on public.floor_post_notices for select
  to authenticated
  using (public.is_admin());

create function public.notify_neighbours_of_floor_post(p_post_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_author  uuid;
  v_name    text;
  v_body    text;
  v_count   integer;
begin
  select sp.author_user_id,
         coalesce(nullif(btrim(u.first_name), ''), 'Someone'),
         sp.body
    into v_author, v_name, v_body
    from public.status_posts sp
    join public.users u on u.id = sp.author_user_id
   where sp.id = p_post_id
     and sp.moderation_status = 'approved'
     and sp.expires_at > now();

  if v_author is null then
    return 0;
  end if;

  with aud as materialized (
    select u.id as recipient
      from public.users u
      join public.users a on a.id = v_author
     where u.id <> v_author
       and u.latitude is not null and u.longitude is not null
       and a.latitude is not null and a.longitude is not null
       -- Ten miles, the same clamped great-circle expression the rest of this
       -- schema uses. Fourth copy; see 0126's note.
       and 3959 * acos(greatest(-1.0, least(1.0,
             cos(radians(a.latitude)) * cos(radians(u.latitude)) *
             cos(radians(u.longitude) - radians(a.longitude)) +
             sin(radians(a.latitude)) * sin(radians(u.latitude))
           ))) <= 10
       and not public.is_suspended(u.id)
       and not public.is_blocked_pair(v_author, u.id)
  ),
  claimed as (
    insert into public.floor_post_notices (recipient_user_id)
    select recipient from aud
    on conflict on constraint floor_post_notices_one_per_day do nothing
    returning recipient_user_id
  )
  insert into public.notifications (user_id, type, title, body, data)
  select c.recipient_user_id,
         'floor_post',
         -- Our words first, then theirs, same rule as 0118.
         'On the Salon Floor near you: ' || v_name,
         left(v_body, 160),
         jsonb_build_object('post_id', p_post_id, 'reason', 'nearby')
    from claimed c;

  get diagnostics v_count = row_count;

  delete from public.floor_post_notices where notified_on < current_date - 30;

  return v_count;
end
$fn$;

revoke all on function public.notify_neighbours_of_floor_post(uuid) from public;
revoke all on function public.notify_neighbours_of_floor_post(uuid) from anon;
revoke all on function public.notify_neighbours_of_floor_post(uuid) from authenticated;

create function public.tg_floor_post_announce()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
begin
  perform public.notify_neighbours_of_floor_post(new.id);
  return null;
end
$fn$;

create trigger trg_floor_post_announce_insert
  after insert on public.status_posts
  for each row
  when (new.moderation_status = 'approved')
  execute function public.tg_floor_post_announce();

create trigger trg_floor_post_announce_approved
  after update on public.status_posts
  for each row
  when (new.moderation_status = 'approved' and old.moderation_status is distinct from 'approved')
  execute function public.tg_floor_post_announce();

drop trigger notify_email on public.notifications;

create trigger notify_email
  after insert on public.notifications
  for each row
  when (new.type = any (array[
    'session_applied', 'session_accepted', 'session_declined', 'session_cancelled',
    'verification', 'payment_failed', 'admin_warning', 'admin_suspension',
    'session_expired', 'session_not_held', 'stylist_invite', 'admin_message',
    'admin_broadcast', 'shop_favourited', 'new_availability', 'new_shop',
    'floor_post'
  ]))
  execute function public.tg_notify_email();

do $verify$
declare
  v_author    uuid;
  v_post      uuid;
  v_expected  integer;
  v_first     integer;
  v_second    integer;
begin
  -- An author with neighbours, so the probe proves delivery rather than
  -- proving an empty set stays empty.
  select u.id into v_author
    from public.users u
   where u.latitude is not null
     and exists (
       select 1 from public.users o
        where o.id <> u.id and o.latitude is not null
          and 3959 * acos(greatest(-1.0, least(1.0,
                cos(radians(u.latitude)) * cos(radians(o.latitude)) *
                cos(radians(o.longitude) - radians(u.longitude)) +
                sin(radians(u.latitude)) * sin(radians(o.latitude))
              ))) <= 10
     )
   limit 1;

  if v_author is null then
    raise exception '0128 verify: no author with a neighbour within ten miles';
  end if;

  select count(*) into v_expected
    from public.users o, public.users a
   where a.id = v_author and o.id <> v_author
     and o.latitude is not null and a.latitude is not null
     and 3959 * acos(greatest(-1.0, least(1.0,
           cos(radians(a.latitude)) * cos(radians(o.latitude)) *
           cos(radians(o.longitude) - radians(a.longitude)) +
           sin(radians(a.latitude)) * sin(radians(o.latitude))
         ))) <= 10
     and not public.is_suspended(o.id)
     and not public.is_blocked_pair(v_author, o.id);

  -- ⚠️ ROLLED BACK, for the reason 0127 gives: notifications reach pg_net on
  -- insert, and this probe writes real ones to real members about a post that
  -- does not exist outside this transaction.
  begin
    insert into public.status_posts (author_user_id, provider_id, body)
    values (v_author, null, 'migration 0128 probe, rolled back')
    returning id into v_post;

    -- The insert trigger has already run if the screen approved it. Count
    -- what landed rather than calling the function a second time.
    select count(*) into v_first
      from public.notifications
     where type = 'floor_post' and (data->>'post_id')::uuid = v_post;

    -- And a second post the same day must add nobody.
    insert into public.status_posts (author_user_id, provider_id, body)
    values (v_author, null, 'migration 0128 second probe, rolled back');

    select count(*) into v_second
      from public.notifications where type = 'floor_post';

    raise exception 'probe rollback';
  exception
    when others then
      if sqlerrm <> 'probe rollback' then
        raise;
      end if;
  end;

  if v_first <> v_expected then
    raise exception '0128 verify: % neighbours, % notified', v_expected, v_first;
  end if;

  if v_second <> v_first then
    raise exception '0128 verify: a second post the same day notified % more', v_second - v_first;
  end if;

  if exists (select 1 from public.notifications where type = 'floor_post')
     or exists (select 1 from public.floor_post_notices)
     or exists (select 1 from public.status_posts where body like 'migration 0128%') then
    raise exception '0128 verify: the probe left rows behind';
  end if;
end
$verify$;

-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0128', 'posting_to_an_empty_room_is_why_nobody_posts_twice',
        '7e2ff67d31785c4b385d33e2d66100005725f5799fb4e210b09a06deda6a12af', 'claude-opus-5');

commit;
