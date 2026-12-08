-- 0127_a_new_stylist_is_news_and_nobody_was_told.sql
--
-- WHAT IS WRONG
-- 66 of 102 models have never received a single notification that was not a
-- mass broadcast. 36 of those have a postcode set — they are placeable, they
-- are simply never the subject of an event. The only thing on Cavy that
-- notifies a model is a stylist POSTING TIMES. A stylist publishing a shop
-- half a mile away is silent.
--
-- ⚠️ AND THE CODE SAYS OTHERWISE, WHICH IS WHY THIS WAS NEARLY NOT BUILT.
-- FavouriteButton.tsx carries "0116 also notifies models within ten miles of a
-- published shop", which reads as though publishing sends something. It does
-- not. 0116 widened the AUDIENCE of the availability notice to include models
-- within ten miles; the trigger is still the stylist posting times. Read
-- pg_trigger on `providers` before believing it: the only AFTER UPDATE there
-- is tg_provider_maybe_publish, which calls publish_provider_if_eligible and
-- notifies nobody. The comment is corrected in the same change as this.
--
-- WHAT THIS DOES
--   1. provider_launch_notices — one row per provider, ever.
--   2. notify_models_of_new_shop(provider) — writes 'new_shop' notifications
--      to the same ten-mile audience the availability notice uses.
--   3. A trigger that fires it the first time a shop becomes published.
--   4. 'new_shop' added to the notify_email trigger's type list.
--
-- ⚠️ (4) IS THE POINT, NOT A DETAIL. notify_email fires on a WHEN clause
-- naming fifteen types, and a type absent from that list reaches the bell
-- inside the app and nothing else. The members this is for have not opened
-- Cavy in weeks — a bell they never see is not reaching them. Checked by
-- reading pg_trigger rather than assuming a new type inherits email.
--
-- ⚠️ ONCE PER PROVIDER FOR ALL TIME, NOT ONCE PER PUBLISH. is_published goes
-- false and true again whenever a stylist edits her way out of
-- provider_shop_is_publishable and back in — a removed photo, an emptied bio.
-- Keyed on the publish event, a stylist tidying her shop on a Sunday afternoon
-- would mail every model within ten miles each time she saved. The claim being
-- made is "this shop is new here", and that is true exactly once.
--
-- ⚠️ AUDIENCE BORROWED, NOT REBUILT. availability_notice_audience already
-- answers "who should hear from this shop": ten miles or a favourite, not
-- suspended, not blocked, not the stylist herself, and only when the shop is
-- actually publishable. A second hand-rolled haversine here is a second rule
-- to keep in step with nearby_models and invitable_models, and this file would
-- be the fourth copy of that expression.
--
-- ⚠️ by_favourite IS IGNORED ON PURPOSE. Nobody can have favourited a shop
-- that has never been published, so every recipient is here by distance. The
-- audience function returns the flag and this does not read it, which is
-- deliberate rather than an oversight.

begin;

do $guard$
begin
  if exists (select 1 from pg_class where relname = 'provider_launch_notices' and relnamespace = 'public'::regnamespace) then
    raise exception '0127: provider_launch_notices already exists';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'notify_models_of_new_shop'
  ) then
    raise exception '0127: notify_models_of_new_shop already exists';
  end if;
  -- The notification type goes in a CHECK constraint elsewhere in this schema
  -- if one exists; find out rather than assume, because an unknown type would
  -- be refused at insert time and the trigger would take the publish down
  -- with it.
  if exists (
    select 1 from pg_constraint
     where conrelid = 'public.notifications'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%type%'
       and pg_get_constraintdef(oid) not ilike '%new_shop%'
  ) then
    raise exception '0127: notifications.type is constrained and does not allow new_shop';
  end if;
end
$guard$;

create table public.provider_launch_notices (
  provider_id  uuid primary key references public.providers(id) on delete cascade,
  notified_at  timestamptz not null default now()
);

alter table public.provider_launch_notices enable row level security;

-- Nobody reads this from a client. It exists so the trigger can ask "have we
-- already announced this shop", and an admin can see that it happened.
create policy provider_launch_notices_select_admin
  on public.provider_launch_notices for select
  to authenticated
  using (public.is_admin());

create function public.notify_models_of_new_shop(p_provider_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_name  text;
  v_count integer;
begin
  select coalesce(nullif(btrim(p.name), ''), 'A stylist')
    into v_name
    from public.providers p
   where p.id = p_provider_id;

  if v_name is null then
    return 0;
  end if;

  -- Claim first. If this provider has been announced before, the insert
  -- writes nothing and the CTE below has nothing to join against, so no
  -- notification goes out and the function is a no-op on a second call.
  with claimed as (
    insert into public.provider_launch_notices (provider_id)
    values (p_provider_id)
    on conflict (provider_id) do nothing
    returning provider_id
  ),
  aud as (
    select a.model_user_id
      from claimed
      cross join lateral public.availability_notice_audience(p_provider_id) a
  )
  insert into public.notifications (user_id, type, title, body, data)
  select aud.model_user_id,
         'new_shop',
         -- Same shape as 0118's title: our words first, then the name, so a
         -- crafted shop name cannot make the line read as a message from us.
         'New stylist near you: ' || v_name,
         v_name || ' has just opened a shop on Cavy. Have a look at what they do and follow them to hear when they post times.',
         jsonb_build_object('provider_id', p_provider_id, 'reason', 'nearby')
    from aud;

  get diagnostics v_count = row_count;
  return v_count;
end
$fn$;

revoke all on function public.notify_models_of_new_shop(uuid) from public;
revoke all on function public.notify_models_of_new_shop(uuid) from anon;
revoke all on function public.notify_models_of_new_shop(uuid) from authenticated;

create function public.tg_provider_announce_shop()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
begin
  perform public.notify_models_of_new_shop(new.id);
  return null;
end
$fn$;

-- ⚠️ AFTER, AND WHEN(...) RATHER THAN AN IF INSIDE. A BEFORE trigger that
-- wrote notifications would send them for a publish that a later BEFORE
-- trigger still refuses — enforce_publish_requires_verified and
-- enforce_publish_requires_complete_profile both sit on this table and both
-- can raise.
create trigger trg_provider_announce_shop
  after update on public.providers
  for each row
  when (new.is_published is true and old.is_published is distinct from true)
  execute function public.tg_provider_announce_shop();

-- ⚠️ DROP AND RECREATE, BECAUSE A TRIGGER'S WHEN CLAUSE CANNOT BE ALTERED.
-- The list below is the existing fifteen types read from pg_trigger today,
-- plus 'new_shop'. Any type dropped here stops emailing silently, which is
-- the failure this schema has already recorded for send-paths twice.
drop trigger notify_email on public.notifications;

create trigger notify_email
  after insert on public.notifications
  for each row
  when (new.type = any (array[
    'session_applied', 'session_accepted', 'session_declined', 'session_cancelled',
    'verification', 'payment_failed', 'admin_warning', 'admin_suspension',
    'session_expired', 'session_not_held', 'stylist_invite', 'admin_message',
    'admin_broadcast', 'shop_favourited', 'new_availability', 'new_shop'
  ]))
  execute function public.tg_notify_email();

do $verify$
declare
  v_provider uuid;
  v_expected integer;
  v_written  integer;
  v_second   integer;
begin
  select p.id into v_provider
    from public.providers p
   where p.is_published
     and exists (select 1 from public.availability_notice_audience(p.id))
   order by p.first_published_at nulls last
   limit 1;

  if v_provider is null then
    raise exception '0127 verify: no published shop with an audience to probe';
  end if;

  select count(*) into v_expected from public.availability_notice_audience(v_provider);

  -- ⚠️ THE PROBE RUNS INSIDE A SUBTRANSACTION AND IS ROLLED BACK, AND THAT IS
  -- NOT TIDINESS. Inserting into `notifications` fires notify_push for every
  -- type and notify_email for the listed ones, both of which reach pg_net.
  -- Writing real rows for real members and deleting them afterwards would
  -- have queued the sends before the delete ran: an existing shop announced
  -- as new to everyone within ten miles of it. Raising at the end of the
  -- block discards the inserts AND the queue rows with them. PL/pgSQL
  -- variables survive the rollback, which is how the counts get out.
  begin
    v_written := public.notify_models_of_new_shop(v_provider);
    v_second  := public.notify_models_of_new_shop(v_provider);
    raise exception 'probe rollback';
  exception
    when others then
      if sqlerrm <> 'probe rollback' then
        raise;
      end if;
  end;

  if v_written <> v_expected then
    raise exception '0127 verify: audience is %, the function wrote %', v_expected, v_written;
  end if;

  if v_second <> 0 then
    raise exception '0127 verify: a second call wrote % more, the once-ever claim is false', v_second;
  end if;

  if exists (select 1 from public.notifications where type = 'new_shop')
     or exists (select 1 from public.provider_launch_notices) then
    raise exception '0127 verify: the probe left rows behind';
  end if;

  -- And the email list actually carries the new type.
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.notifications'::regclass
       and tgname = 'notify_email'
       and pg_get_triggerdef(oid) like '%new_shop%'
  ) then
    raise exception '0127 verify: new_shop is not in the notify_email trigger';
  end if;
end
$verify$;

-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0127', 'a_new_stylist_is_news_and_nobody_was_told',
        '09999be9ccd770e9a52f58d655c80f1878b8e2338a441e98bc32a19759b9a967', 'claude-opus-5');

commit;
