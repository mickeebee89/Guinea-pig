-- 0121_a_uuid_is_not_an_authorisation_control.sql
--
-- THE DEFECT
-- publish_provider_if_eligible(uuid) is SECURITY DEFINER, updates
-- public.providers, and contains no auth.uid(), no ownership test and no
-- is_admin(). All five of its conditions are about the TARGET shop:
--   not already published, never published before, publishable,
--   verified-if-required, owner not suspended.
-- EXECUTE was never revoked from PUBLIC, so an unauthenticated caller holding
-- a provider id could publish another member's shop -- putting her name,
-- region, photo and treatments onto the public website without her pressing
-- publish. Found by Claude Code reading the body rather than the marker.
--
-- ⚠️ WHAT IT WOULD FLIP TODAY IS NOTHING, AND THAT IS AN ACCIDENT.
-- Its WHERE clause run as a read-only SELECT returns zero rows. Per shop:
--   3 unpublished shops are blocked ONLY by first_published_at is not null
--     -- they have been published before (one of them by yesterday's test)
--   9 are blocked ONLY by having no name or no categorised treatment
-- Not one is blocked by anything resembling authorisation. The moment any of
-- those nine stylists types a shop name and adds one categorised treatment,
-- her shop becomes publishable by any caller holding its id.
--
-- The mitigation that exists is that an unpublished provider's id is not
-- exposed to anon -- public_stylists filters on is_published, and a uuid is
-- not enumerable. That keeps the practical severity low. It is not a control:
-- one shared URL, screenshot or log line turns it into an available write.
--
-- WHY authenticated GOES TOO, FOR THIS ONE ONLY
-- Its only three callers are tg_provider_maybe_publish,
-- tg_treatment_maybe_publish and tg_user_verified_maybe_publish -- all
-- SECURITY DEFINER and all owned by postgres, so they reach it as postgres
-- whatever the session role is. There are no client call sites. Closing it to
-- every member role breaks nothing and leaves the automatic publish path
-- exactly as it was.
--
-- ⚠️ EVERY OTHER FUNCTION HERE KEEPS authenticated, DELIBERATELY.
-- provider_shop_is_publishable is reached by _provider_shops_state, which is
-- invoker-rights. That helper is itself already closed to anon and
-- authenticated, so today it can only run inside a DEFINER caller as postgres
-- -- which means revoking authenticated would probably be safe. Probably is
-- not good enough on the publish path, which is the core stylist flow, and
-- the gain would be disclosure-to-members on a function that tells you
-- whether a shop has a name. Same reasoning for the three copy builders.
-- anon is the finding; authenticated is not.
--
-- WHAT THE REST OF THE 38 TURNED OUT TO BE
--   27 are trigger functions. A direct call raises 0A000, "trigger functions
--      can only be called as triggers", BEFORE any body runs, so the EXECUTE
--      grant is unusable and PostgREST cannot expose them. Reproduced against
--      this database on prevent_mutation() rather than read from the docs.
--      Left alone: revoking a grant that cannot be used is noise in the ledger.
--    3 are pure functions over the caller's own arguments -- booking_when,
--      looks_like_a_phone_number, cancellation_notice. cancellation_notice
--      reads no tables at all. Closed to anon for tidiness, not for risk.
--    8 are closed here.
--
-- NOT A CLAIM THAT THE PATTERN IS SWEPT. 0120 closed four, this closes eight,
-- and the three functions with an EXPLICIT anon grant have not been examined
-- by anyone. Those are the likelier home for something that must stay open.
-- No logged-out page needed any of these 38: the public shop pages are served
-- by the public_stylists and public_categories views, which carry their own
-- anon=r grants and are not functions.
--
-- CHECKED BEFORE REVOKING ANYTHING: no RLS policy and no view references any
-- function below. That mattered -- a policy that cannot execute a function
-- raises permission denied for the whole query instead of returning no rows,
-- so revoking from anon would have broken the logged-out pages rather than
-- narrowing them.

begin;

do $guard$
begin
  if not has_function_privilege('anon',
       'public.publish_provider_if_eligible(uuid)', 'execute') then
    raise exception '0121: publish_provider_if_eligible is already closed -- read the ACL before re-applying';
  end if;
  -- If a policy has started calling one of these since this was written, the
  -- revoke below would break a logged-out page. Refuse rather than find out.
  if exists (
    select 1 from pg_policies
     where schemaname = 'public'
       and (coalesce(qual,'') || coalesce(with_check,'')) ~
           '(publish_provider_if_eligible|provider_shop_is_publishable|subscription_enabled|verification_required_to_apply|verification_required_to_publish|notify_models_of_availability|admin_mark_model_photo_seen|create_session_with_consent|booking_when|looks_like_a_phone_number|cancellation_notice)'
  ) then
    raise exception '0121: an RLS policy now calls one of these -- revoking would raise permission denied inside the policy';
  end if;
end
$guard$;

-- The defect. Closed to every member role; only DEFINER triggers call it.
revoke execute on function public.publish_provider_if_eligible(uuid)
  from public, anon, authenticated;

-- The oracle for it: tells any caller whether a named shop has a name and a
-- categorised treatment, which is the main condition above.
revoke execute on function public.provider_shop_is_publishable(uuid)
  from public, anon;

-- Configuration disclosure. An unauthenticated caller could read that the
-- membership gate is off and that the ID check is required for neither
-- applying nor publishing. Commercial and safety settings.
revoke execute on function public.subscription_enabled()            from public, anon;
revoke execute on function public.verification_required_to_apply()  from public, anon;
revoke execute on function public.verification_required_to_publish() from public, anon;

-- Writers that currently refuse anon by a check inside them. 0120's reasoning:
-- an endpoint that is harmless because of a line in its body is one edit away
-- from being harmful.
revoke execute on function public.admin_mark_model_photo_seen(uuid)   from public, anon;
revoke execute on function public.notify_models_of_availability(uuid[]) from public, anon;

-- Invoker-rights, so anon is refused by RLS rather than by anything in it.
-- The only one of the group whose safety lives outside the function.
revoke execute on function public.create_session_with_consent(
  uuid, uuid, date, time without time zone, time without time zone,
  timestamp with time zone, integer, uuid, text, text, text[], uuid,
  integer, text, jsonb, uuid) from public, anon;

-- Pure over the caller's own arguments. Tidiness.
revoke execute on function public.booking_when(date, time without time zone) from public, anon;
revoke execute on function public.looks_like_a_phone_number(text)            from public, anon;
revoke execute on function public.cancellation_notice(
  text, text, date, text, time without time zone, text) from public, anon;

do $verify$
declare
  v_rec record;
  v_sig text;
begin
  -- 1. Nothing revoked above is reachable without a session.
  for v_rec in
    select unnest(array[
      'public.publish_provider_if_eligible(uuid)',
      'public.provider_shop_is_publishable(uuid)',
      'public.subscription_enabled()',
      'public.verification_required_to_apply()',
      'public.verification_required_to_publish()',
      'public.admin_mark_model_photo_seen(uuid)',
      'public.notify_models_of_availability(uuid[])',
      'public.booking_when(date,time without time zone)'
    ]) as sig
  loop
    if has_function_privilege('anon', v_rec.sig, 'execute') then
      raise exception '0121 verify: anon can still execute %', v_rec.sig;
    end if;
  end loop;

  -- 2. THE PUBLISH PATH STILL WORKS. This is the half that can break a real
  -- stylist. The three triggers must still reach the function they call, and
  -- they do it as postgres because they are DEFINER -- asserted, not assumed,
  -- because if one of them were ever changed to invoker-rights the revoke
  -- above would silently stop shops publishing.
  for v_rec in
    select p.proname, p.prosecdef
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('tg_provider_maybe_publish','tg_treatment_maybe_publish',
                         'tg_user_verified_maybe_publish')
  loop
    if not v_rec.prosecdef then
      raise exception '0121 verify: % is invoker-rights, so publishing is now broken', v_rec.proname;
    end if;
  end loop;
  if not has_function_privilege('postgres', 'public.publish_provider_if_eligible(uuid)', 'execute') then
    raise exception '0121 verify: postgres lost execute on the publish function';
  end if;

  -- 3. The members who legitimately call these still can.
  for v_rec in
    select unnest(array[
      'public.provider_shop_is_publishable(uuid)',
      'public.subscription_enabled()',
      'public.verification_required_to_apply()',
      'public.verification_required_to_publish()',
      'public.admin_mark_model_photo_seen(uuid)',
      'public.notify_models_of_availability(uuid[])'
    ]) as sig
  loop
    if not has_function_privilege('authenticated', v_rec.sig, 'execute') then
      raise exception '0121 verify: authenticated LOST execute on %', v_rec.sig;
    end if;
  end loop;

  -- 4. And the one that must NOT keep it.
  if has_function_privilege('authenticated', 'public.publish_provider_if_eligible(uuid)', 'execute') then
    raise exception '0121 verify: publish_provider_if_eligible is still open to authenticated';
  end if;

  -- 5. The gate flags still answer, called here as the migration's own role.
  -- A revoke that hit the owner would show up as a failure to read a setting.
  if public.subscription_enabled() is null
     or public.verification_required_to_apply() is null
     or public.verification_required_to_publish() is null then
    raise exception '0121 verify: a gate flag no longer returns a value';
  end if;

  raise notice '0121: eight closed to anon, publish path intact, gates still readable';
end
$verify$;
-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0121', 'a_uuid_is_not_an_authorisation_control',
        '5df99374bdb4a7c1ab7acb205dc852a892e8d694554c2f22b2ae065e9ffd5bfc', 'claude-opus-5');

commit;
