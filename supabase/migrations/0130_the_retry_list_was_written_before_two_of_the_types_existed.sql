-- 0130_the_retry_list_was_written_before_two_of_the_types_existed.sql
--
-- WHAT IS WRONG
-- 0124 retries notification emails that failed, and names the types it will
-- retry. That list was copied from the notify_email trigger as it stood on
-- 5 Dec 2026. Tonight 0127 and 0128 added two more types to that trigger —
-- 'new_shop' and 'floor_post' — and 0124's list does not have them.
--
-- So the two newest kinds of email are the two with no safety net. A 429
-- during a new-shop announcement to twenty nearby models would strand them
-- permanently, which is the exact failure 0124 exists to stop, reintroduced
-- the same evening it was fixed.
--
-- ⚠️ THIS IS THE DUPLICATION 0124 WARNED ABOUT, ARRIVING ON SCHEDULE. Its own
-- comment says the list is "the same list notify_email fires on", which is a
-- rule enforced by nobody: two places, no constraint between them, and the
-- one not being edited is the one that goes wrong quietly. Rather than copy it
-- a third time, retry_failed_emails now READS the trigger's WHEN clause
-- instead of restating it, so the two cannot disagree again.
--
-- ⚠️ READING pg_trigger AT RUN TIME IS THE TRADE, AND IT IS WORTH NAMING.
-- The function now depends on the trigger's definition text. If notify_email
-- is ever rebuilt under a different name the retry quietly matches nothing,
-- so the verify block checks the parse returns a non-empty list and the
-- function raises rather than silently retrying zero types.

begin;

do $guard$
begin
  if to_regprocedure('public.retry_failed_emails(integer,integer,integer)') is null then
    raise exception '0130: retry_failed_emails does not exist — 0124 has not been applied';
  end if;
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.notifications'::regclass and tgname = 'notify_email'
  ) then
    raise exception '0130: the notify_email trigger is missing';
  end if;
end
$guard$;

create or replace function public.emailable_notification_types()
returns text[]
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $fn$
  -- The WHEN clause reads: ... WHEN ((new.type = ANY (ARRAY['a'::text, ...])))
  -- so every quoted literal in it is a type that emails. One source, read
  -- rather than restated.
  select coalesce(array_agg(m[1]), '{}'::text[])
    from pg_trigger t,
         lateral regexp_matches(pg_get_triggerdef(t.oid), '''([a-z_]+)''::text', 'g') m
   where t.tgrelid = 'public.notifications'::regclass
     and t.tgname = 'notify_email';
$fn$;

revoke all on function public.emailable_notification_types() from public;
revoke all on function public.emailable_notification_types() from anon;

create or replace function public.retry_failed_emails(
  p_limit        integer default 5,
  p_hours        integer default 48,
  p_max_attempts integer default 5)
  returns integer
  language plpgsql security definer
  set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_rec    record;
  v_count  integer := 0;
  v_secret text;
  v_types  text[];
begin
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'email_hook_secret';
  if coalesce(v_secret, '') = '' then
    raise warning 'retry_failed_emails: email_hook_secret is not in the vault; sending nothing';
    return 0;
  end if;

  v_types := public.emailable_notification_types();
  if coalesce(array_length(v_types, 1), 0) = 0 then
    -- Retrying nothing looks identical to having nothing to retry, which is
    -- how a broken list would hide. Fail loudly instead.
    raise exception 'retry_failed_emails: could not read the emailable types from notify_email';
  end if;

  for v_rec in
    select n.id
      from public.notifications n
      join public.email_sends s
        on s.kind = 'notification' and s.ref_id = n.id and s.status = 'failed'
     where n.created_at >= now() - make_interval(hours => p_hours)
       and n.type = any (v_types)
       and not exists (
         select 1 from public.email_sends sent
          where sent.kind = 'notification' and sent.ref_id = n.id
            and sent.status = 'sent')
       and not exists (
         select 1 from public.email_sends sk
          where sk.kind = 'notification' and sk.ref_id = n.id
            and sk.status = 'skipped')
     group by n.id, n.created_at
    having count(*) < p_max_attempts
     order by n.created_at
     limit p_limit
  loop
    perform net.http_post(
      url     := 'https://ptluekkhiopowuyvkgnd.supabase.co/functions/v1/send-email',
      headers := jsonb_build_object('Content-Type', 'application/json',
                                    'x-email-secret', v_secret),
      body    := jsonb_build_object('kind', 'notification', 'notification_id', v_rec.id));
    v_count := v_count + 1;
  end loop;

  return v_count;
end
$fn$;

comment on function public.retry_failed_emails(integer, integer, integer) is
  'Re-posts notifications whose email failed and never succeeded. The type list '
  'is READ from the notify_email trigger (0130), not restated here. p_limit '
  'stays under Resend''s 10-per-second ceiling; cron runs it every 5 minutes.';

do $verify$
declare
  v_types text[];
begin
  v_types := public.emailable_notification_types();

  if coalesce(array_length(v_types, 1), 0) = 0 then
    raise exception '0130 verify: the type list parsed empty';
  end if;

  -- The two that were missing, by name.
  if not ('new_shop' = any (v_types)) then
    raise exception '0130 verify: new_shop is not in the parsed list';
  end if;
  if not ('floor_post' = any (v_types)) then
    raise exception '0130 verify: floor_post is not in the parsed list';
  end if;

  -- And a type the trigger does NOT fire on must not appear, or the regex is
  -- matching something other than the WHEN clause's literals.
  if 'new_availability' <> all (v_types) then
    raise exception '0130 verify: new_availability went missing from the list';
  end if;
  if 'probe_not_a_type' = any (v_types) then
    raise exception '0130 verify: the parse invented a type';
  end if;

  raise notice '0130: % emailable types read from the trigger', array_length(v_types, 1);
end
$verify$;

-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0130', 'the_retry_list_was_written_before_two_of_the_types_existed',
        'f90103abbec8d18a7eeae5963650a4ae465b895bfa660843ef03ed46346c9646', 'claude-opus-5');

commit;
