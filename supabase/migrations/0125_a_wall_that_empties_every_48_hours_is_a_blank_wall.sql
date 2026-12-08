-- 0125_a_wall_that_empties_every_48_hours_is_a_blank_wall.sql
--
-- WHAT IS WRONG
-- The Salon Floor has had THREE posts in its life: two from one stylist on
-- 26 Nov, one from one model on 24 Oct. Right now it holds none. Meanwhile
-- 43 of 126 members have opened the page, 11 of them in the last fortnight.
-- So a third of the membership has walked up to that wall and every one of
-- them found it blank.
--
-- ⚠️ THE EXPIRY IS DOING THIS, NOT THE POSTING RATE. `expires_at` defaults to
-- now() + 48 hours. At one post a month the wall is empty essentially always;
-- it would need a post every other day from somebody just to look inhabited.
-- 48 hours also outlives nothing anyone would write on it: a model asking for
-- a cut "this week" is gone by Thursday, and a stylist's two free Thursday
-- spaces expire BEFORE Thursday. The feature is not under-used so much as
-- unreadable — read the three rows before concluding people don't want it.
--
-- WHAT THIS DOES
--   1. The default becomes 14 days.
--   2. A CHECK bounds expires_at to the window (created_at, created_at + 30d].
--
-- ⚠️ THE CHECK IS NOT TIDYING, IT IS THE HOLE THE DEFAULT CHANGE OPENS.
-- status_posts_insert_own constrains author_user_id and provider_id and says
-- NOTHING about expires_at, because until now nothing needed to: the column
-- was never written by a caller, so the default was the only value it could
-- take. The moment the composer is allowed to choose a duration, the client
-- is choosing that column, and an RLS policy cannot restrict a column. A
-- crafted insert could post something that expires in the year 3000 and sits
-- on the floor forever. The constraint is where that is refused, which is the
-- same place it is refused for a caller who never goes near the composer.
--
-- ⚠️ NOTHING LIVE MOVES. Every existing row has already expired, so this
-- changes no post anybody can currently see, and no member finds something
-- back on the wall that they had watched go. A migration that silently
-- resurrects content is a different migration and would need saying out loud.
--
-- ⚠️ THIS IS 0125 AND 0124 IS STILL UNAPPLIED. 0124 exists as a file and has
-- never run; it is waiting on Micky because its whole job is to email 13 real
-- members. Numbering past it is deliberate — the ledger records what ran, and
-- leaving a gap that later closes is better than renumbering a file whose
-- checksum is already written down.

begin;

do $guard$
begin
  if (select column_default from information_schema.columns
       where table_schema = 'public' and table_name = 'status_posts'
         and column_name = 'expires_at') is distinct from '(now() + ''48:00:00''::interval)'
  then
    raise exception '0125: expires_at default is not the 48-hour one this migration was written against';
  end if;

  if exists (
    select 1 from pg_constraint
     where conrelid = 'public.status_posts'::regclass
       and conname = 'status_posts_expiry_window'
  ) then
    raise exception '0125: status_posts_expiry_window already exists';
  end if;

  -- A row already outside the window would make the constraint unaddable, and
  -- finding that out from a failed ALTER tells you less than this does.
  if exists (
    select 1 from public.status_posts
     where expires_at <= created_at or expires_at > created_at + interval '30 days'
  ) then
    raise exception '0125: an existing row sits outside the window the constraint would impose';
  end if;
end
$guard$;

alter table public.status_posts
  alter column expires_at set default (now() + interval '14 days');

alter table public.status_posts
  add constraint status_posts_expiry_window
  check (expires_at > created_at and expires_at <= created_at + interval '30 days');

do $verify$
declare
  v_author uuid;
  v_id     uuid;
  v_days   numeric;
begin
  -- EXERCISE THE DEFAULT, don't read it back out of the catalogue: the
  -- catalogue would confirm the string this migration just wrote, which is
  -- not the same claim as "a row inserted now lives for a fortnight".
  select id into v_author from public.users order by created_at limit 1;
  if v_author is null then
    raise exception '0125 verify: no user to author the probe row';
  end if;

  insert into public.status_posts (author_user_id, provider_id, body)
  values (v_author, null, 'migration 0125 probe, deleted in the same transaction')
  returning id, extract(epoch from (expires_at - created_at)) / 86400.0
       into v_id, v_days;

  if v_days < 13.9 or v_days > 14.1 then
    raise exception '0125 verify: a new post lives % days, expected 14', round(v_days, 3);
  end if;

  -- And prove the bound actually refuses, rather than trusting that a CHECK
  -- written is a CHECK enforced.
  begin
    update public.status_posts
       set expires_at = created_at + interval '400 days'
     where id = v_id;
    raise exception '0125 verify: the window accepted a 400-day expiry';
  exception
    when check_violation then null;
  end;

  delete from public.status_posts where id = v_id;
  if exists (select 1 from public.status_posts where id = v_id) then
    raise exception '0125 verify: the probe row did not come back out';
  end if;
end
$verify$;

-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0125', 'a_wall_that_empties_every_48_hours_is_a_blank_wall',
        'c7e075c8819b3bc29f8c1eae48be0dcb341a812596e1b06c64f95009dfaf8030', 'claude-opus-5');

commit;
