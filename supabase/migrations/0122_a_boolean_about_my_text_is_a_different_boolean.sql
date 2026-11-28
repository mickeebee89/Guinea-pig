-- 0122_a_boolean_about_my_text_is_a_different_boolean.sql
--
-- TWO FINDINGS FROM CLAUDE CODE'S READING OF THE THREE EXPLICIT anon GRANTS.
-- Both reproduced against this database before anything here was written.
--
-- ── 1. bio_is_publishable(text) IS A BANNED-WORD ORACLE ────────────────────
--
-- 0064 granted it to anon on purpose, and said of it: "It leaks no more than
-- the view already does: whether a stylist appears in a public list IS the
-- boolean." That sentence is nearly true and the gap is the whole problem.
--
-- The VIEW's boolean is about a bio that already exists. The FUNCTION's
-- boolean is about ANY TEXT THE CALLER SUPPLIES. So:
--     bio_is_publishable(<clean bio>)                  -> true
--     bio_is_publishable(<same bio> || ' ' || <word>)   -> false
-- tells the caller whether <word> is on the list. Reproduced as this database's
-- own role, booleans only: true, false, differs. The list is 35 entries in
-- public.settings, matched by substring, so an hour of requests enumerates it.
--
-- ⚠️ EVERY OTHER LAYER HELD, which is why this is the only route. Checked, not
-- assumed: bio_publish_problem direct as anon -> 42501; banned_word_hit not
-- granted even to authenticated; public.settings has RLS with two
-- is_admin()-gated policies and anon sees 0 rows. The DEFINER wrapper was the
-- only way in, and that is exactly what made it one.
--
-- ⚠️⚠️ WHY REVOKING THE GRANT IS NOT THE FIX, AND WOULD BE AN OUTAGE.
-- public_stylists calls bio_is_publishable(p.bio) in its WHERE clause. A view
-- is security_invoker = false, so it reads its TABLES as the owner -- but
-- EXECUTE on a function in the view body is checked against the CALLER. This
-- already happened once: 0060 revoked bio_publish_problem from anon, the view
-- filtered on it, and every read of public_stylists from cavybeauty.com failed
-- with permission denied. safeList() turned that into a correct-looking empty
-- state with a 200, so all six treatment landing pages said "No one is
-- offering <treatment> on Cavy yet" while a stylist qualified. 0064 exists to
-- record that. Revoking anon here reproduces it exactly.
--
-- SO THE FIX CHANGES WHAT THE FUNCTION TAKES, NOT WHO MAY CALL IT.
-- A new overload takes a provider_id and reads that shop's STORED bio. The
-- caller cannot supply arbitrary text, so there is nothing to difference, and
-- 0064's sentence becomes literally true instead of nearly true: the boolean
-- is now about a bio that exists.
--
-- ⚠️ DISTINCT ARITY, NO DEFAULT. The two overloads differ in argument type and
-- neither takes a default, so no call is ambiguous. A defaulted overlap is the
-- hazard -- the lesson from model_may_apply, where a one-line delegate was
-- twice mistaken for a fossil.
--
-- ⚠️ AND authenticated LOSES THE TEXT VERSION TOO, which goes further than the
-- finding. Signing up to Cavy is free and instant, so "members only" is not a
-- barrier to anyone who wants the word list -- closing it to anon alone would
-- move the oracle behind a form, not shut it. Zero client call sites in site/,
-- admin/ or mobile/ (Claude Code grepped all three); the bio editor calls
-- bio_publish_problem, which stays authenticated-only because a member needs
-- to be told what is wrong with her OWN bio. postgres and service_role keep
-- it, and the new overload reaches it as postgres.
--
-- ⚠️ THE VIEW IS REWRITTEN FROM ITS OWN LIVE DEFINITION, NOT RETYPED.
-- Deliberate, and against this repo's usual preference for explicit SQL. The
-- definition is forty lines of normalised SQL driving the public website, and
-- a transcription slip would change which stylists are publicly listed while
-- looking like a tidy-up -- the same class of failure 0064 documents. The
-- guard asserts the predicate occurs exactly once, and the verify block
-- compares the view's entire row set before and after.
--
-- What the overload still discloses, stated rather than left implicit: given a
-- provider id, whether that shop's bio is clean -- including for an
-- unpublished shop. That is one bit about a row the caller already named, and
-- it is the bit the public listing itself publishes.
--
-- The better endgame is a stored bio_publishable column maintained by a
-- trigger, so the view filters on a column and no public page pays for a
-- per-row function call. That is a bigger change and belongs with the next
-- piece of work on the public pages. This is the smallest change that
-- actually closes the oracle.
--
-- ── 2. unsubscribe_email's SHALLOW MERGE ───────────────────────────────────
--
--     coalesce(notification_preferences, '{}') || '{"email": {"enabled": false}}'
--
-- || is a shallow merge, so the whole `email` object is REPLACED, not updated.
-- It destroys nothing today and that was measured, not assumed: across 111
-- users, rows with more than one key under `email` = 0. It becomes live the
-- day a per-type key is added under `email`, which is what 0116 contemplated.
-- Proved here:
--     {"email":{"enabled":true,"new_availability":false},"promotions":true}
--       || {"email":{"enabled":false}}
--     -> {"email":{"enabled":false},"promotions":true}   -- new_availability gone
--
-- ⚠️ AND THE OBVIOUS ONE-LINE FIX IS ALSO WRONG. jsonb_set with create_missing
-- creates a missing LEAF, not a missing intermediate object:
--     jsonb_set('{"new_messages":true}', '{email,enabled}', 'false', true)
--     -> {"new_messages":true}                           -- a SILENT NO-OP
-- which would stop unsubscribe working for the one legacy-shaped row, the
-- mobile preferences shape with sibling top-level keys and no `email` key.
-- Both results reproduced here before choosing the form below.
--
-- Fixed now rather than when it bites, because the failure mode is a member
-- who re-enables one notification type and silently loses the others.
--
-- NOT FIXED HERE, AND IT IS NOT A GRANT. The unsubscribe token has no
-- expires_at, no used_at and no revoked_at, and email_unsubscribe_token()
-- returns the existing row, so one 256-bit bearer token is stable for the life
-- of the account and appears in every email that member has been sent. A
-- replay achieves only what the first use achieves -- the write is idempotent
-- and can only set email off, never on -- so the risk is not replay, it is
-- permanence: anyone who ever sees one of her emails can silence her Cavy mail
-- later, and she is never told. The fix is to record the event and surface it
-- in Settings, which is a UI change, not this.

begin;

do $guard$
declare
  v_def  text := pg_get_viewdef('public.public_stylists'::regclass, true);
  v_hits int;
begin
  if to_regprocedure('public.bio_is_publishable(uuid)') is not null then
    raise exception '0122: bio_is_publishable(uuid) already exists -- read it before re-applying';
  end if;

  -- Exactly once. Zero means the view has already been repointed or rewritten;
  -- more than one means the regex below would change something unexamined.
  select count(*) into v_hits
    from regexp_matches(v_def, 'bio_is_publishable\(p\.bio\)', 'g');
  if v_hits <> 1 then
    raise exception '0122: expected bio_is_publishable(p.bio) exactly once in public_stylists, found %', v_hits;
  end if;

  if not has_function_privilege('anon', 'public.bio_is_publishable(text)', 'execute') then
    raise exception '0122: anon has already lost the text overload -- the public pages may already be empty';
  end if;
end
$guard$;

-- The overload. STABLE and DEFINER, because providers is not anon-readable and
-- the whole point is that the caller supplies an id rather than prose.
create or replace function public.bio_is_publishable(p_provider_id uuid)
  returns boolean
  language sql stable security definer
  set search_path to 'public', 'pg_temp'
as $fn$
  -- coalesce, because a missing provider must be false and not null: the view
  -- filters on this, and null would drop the row quietly either way, but false
  -- says what was meant. The text overload already returns false for a null
  -- bio, so a stylist with no bio keeps behaving exactly as before.
  select coalesce(
    (select public.bio_is_publishable(p.bio)
       from public.providers p
      where p.id = p_provider_id),
    false);
$fn$;

comment on function public.bio_is_publishable(uuid) is
  'Whether this shop''s STORED bio is publishable. The text overload is a '
  'banned-word oracle when the caller may supply arbitrary text, so public '
  'surfaces use this one. See 0122 and 0064.';

grant execute on function public.bio_is_publishable(uuid) to anon, authenticated;

-- Repoint the view, from its own definition.
do $repoint$
declare
  v_before text;
  v_after  text;
  v_def    text := pg_get_viewdef('public.public_stylists'::regclass, true);
begin
  select md5(string_agg(t::text, '|' order by t::text))
    into v_before from public.public_stylists t;

  execute 'create or replace view public.public_stylists as '
          || replace(v_def, 'bio_is_publishable(p.bio)', 'bio_is_publishable(p.id)');

  select md5(string_agg(t::text, '|' order by t::text))
    into v_after from public.public_stylists t;

  -- The entire row set, not the count. A predicate that changed WHICH nine
  -- stylists appear would pass a count check.
  if v_before is distinct from v_after then
    raise exception '0122: public_stylists returns different rows after the repoint -- rolling back';
  end if;

  raise notice '0122: public_stylists repointed, row set identical (md5 %)', v_after;
end
$repoint$;

-- Now the oracle can be closed, because nothing public needs the text form.
revoke execute on function public.bio_is_publishable(text)
  from public, anon, authenticated;

-- The nested merge.
create or replace function public.unsubscribe_email(p_token text)
  returns boolean
  language plpgsql security definer
  set search_path to 'public', 'pg_temp'
as $fn$
declare v_user uuid;
begin
  if p_token is null or length(p_token) < 20 then return false; end if;
  select user_id into v_user from public.email_unsubscribe_tokens where token = p_token;
  if v_user is null then return false; end if;

  update public.users
     set notification_preferences =
           -- ⚠️ MERGE INTO `email`, DO NOT REPLACE IT. The outer || adds or
           -- replaces the `email` key; the inner || preserves every other key
           -- already under it. jsonb_set is NOT the fix here: create_missing
           -- creates a missing leaf, not a missing intermediate object, so it
           -- is a silent no-op on the legacy shape that has no `email` key.
           coalesce(notification_preferences, '{}'::jsonb)
           || jsonb_build_object('email',
                coalesce(notification_preferences -> 'email', '{}'::jsonb)
                || '{"enabled": false}'::jsonb)
   where id = v_user;
  return true;
end $fn$;

do $verify$
declare
  v_nested  jsonb;
  v_legacy  jsonb;
  v_clean   boolean;
begin
  -- 1. The oracle is closed to everyone who can reach the API.
  if has_function_privilege('anon', 'public.bio_is_publishable(text)', 'execute')
     or has_function_privilege('authenticated', 'public.bio_is_publishable(text)', 'execute') then
    raise exception '0122 verify: the text overload is still reachable';
  end if;

  -- 2. And the public pages can still be rendered. This is the half that
  -- caused the 0060 outage, so it is asserted for both roles the site uses.
  if not has_function_privilege('anon', 'public.bio_is_publishable(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.bio_is_publishable(uuid)', 'execute') then
    raise exception '0122 verify: the public listing cannot evaluate its own filter';
  end if;

  -- 3. The overload agrees with the text form on every real shop. If these
  -- disagree the view silently lists a different set of stylists.
  if exists (
    select 1 from public.providers p
     where public.bio_is_publishable(p.id)
           is distinct from public.bio_is_publishable(p.bio)
  ) then
    raise exception '0122 verify: the two overloads disagree on a real shop';
  end if;

  -- 4. A shop that does not exist is false, not null.
  if public.bio_is_publishable('00000000-0000-0000-0000-000000000000'::uuid) is not false then
    raise exception '0122 verify: a missing provider is not false';
  end if;

  -- 5. The view is not empty. An empty public listing is the failure this
  -- migration is most likely to cause and the one that looks like success.
  if (select count(*) from public.public_stylists) = 0 then
    raise exception '0122 verify: public_stylists is empty';
  end if;

  -- 6. The merge preserves siblings in the nested shape, and creates the
  -- object in the legacy shape. Both arms, because fixing one broke the other.
  v_nested := '{"email":{"enabled":true,"new_availability":false},"promotions":true}'::jsonb;
  v_nested := v_nested || jsonb_build_object('email',
                coalesce(v_nested -> 'email', '{}'::jsonb) || '{"enabled": false}'::jsonb);
  if (v_nested #>> '{email,new_availability}') is distinct from 'false'
     or (v_nested #>> '{email,enabled}') is distinct from 'false'
     or (v_nested ->> 'promotions') is distinct from 'true' then
    raise exception '0122 verify: the nested merge lost a sibling key: %', v_nested;
  end if;

  v_legacy := '{"new_messages":true}'::jsonb;
  v_legacy := v_legacy || jsonb_build_object('email',
                coalesce(v_legacy -> 'email', '{}'::jsonb) || '{"enabled": false}'::jsonb);
  if (v_legacy #>> '{email,enabled}') is distinct from 'false'
     or (v_legacy ->> 'new_messages') is distinct from 'true' then
    raise exception '0122 verify: the legacy shape did not get an email object: %', v_legacy;
  end if;

  -- 7. And the live function carries that form, not the shallow one.
  if (select pg_get_functiondef(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'unsubscribe_email')
     like '%|| ''{"email": {"enabled": false}}''::jsonb%' then
    raise exception '0122 verify: unsubscribe_email still does the shallow merge';
  end if;

  raise notice '0122: oracle closed, public listing intact, unsubscribe merges instead of replacing';
end
$verify$;
-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0122', 'a_boolean_about_my_text_is_a_different_boolean',
        '0112a48f6b36cfa6e528abecf0367d9ff3ab5f9b0c9b4d38c476be2723a94d70', 'claude-opus-5');

commit;
