-- 0124_a_broadcast_that_reaches_seven_of_twenty_is_not_a_broadcast.sql
--
-- WHAT BROKE, AND IT BROKE SILENTLY
-- On 2 Dec 2026 at 17:28, Dainon G posted three free slots. Twenty models
-- within ten miles were notified in the database, which is the point of 0116.
-- Seven of them got the email. THIRTEEN DID NOT:
--
--   resend 429: Too many requests. You can only make 10 requests per second.
--
-- `notify_models_of_availability` inserts one notifications row per recipient
-- in a single statement; `notify_email` fires per row; each fire is its own
-- net.http_post to send-email; each of those is its own Resend request. Twenty
-- rows in one statement is therefore twenty requests in one second, and Resend
-- allows ten.
--
-- ⚠️ NOTHING RETRIED THEM AND NOTHING EVER WOULD. run_email_reconcile (0069)
-- COUNTS failures into email_reconcile_runs; it has no send path. Checked all
-- thirteen: not one has a later 'sent' row. Those thirteen models were told
-- about a stylist's free slots by a dashboard notification nobody is watching,
-- and the email that was supposed to carry it was dropped on the floor.
--
-- ⚠️⚠️ AND IT GETS WORSE AS THE PRODUCT WORKS. The failure is a function of
-- how many models are near a stylist, so it arrives exactly when a shop starts
-- doing well. Amal Almeshal's broadcast on 4 Dec reached 2 people and was
-- fine. Taty Tint's audience, measured 27 Nov, is 21. The feature degrades the
-- moment it matters.
--
-- WHAT THIS FIXES, AND WHAT IT DOES NOT
-- This is the safety net, not the cause. The cause is more than ten
-- simultaneous sends, and the honest fix for that is a 429 backoff inside the
-- send-email edge function — which needs `npx supabase functions deploy` and a
-- Supabase login, so it is not something this migration can do. Said plainly
-- rather than left implied: AFTER THIS MIGRATION THE FIRST BURST STILL LOSES
-- ITS OVERFLOW. What changes is that the loss is now temporary.
--
-- ⚠️ RETRYING IS SAFE HERE FOR ONE REASON, AND IT WAS CHECKED BEFORE ANY OF
-- THIS WAS WRITTEN. email_sends_one_per_notification is a PARTIAL unique index
--     ON (ref_id) WHERE kind = 'notification' AND status = 'sent'
-- so many 'failed' rows may exist for a notification but only ever one 'sent'.
-- A retry that succeeds can therefore record itself. Had that index covered
-- every status, the retry's own log insert would have been refused, send-email
-- swallows a 23505 by design, the row would have stayed 'failed' — and this
-- function would have re-sent the same email every five minutes, for ever.
-- That is the shape of the bug this would have been instead of fixed.
--
-- ⚠️ send-email ALREADY REFUSES TO SEND TWICE. It looks for a 'sent' row for
-- the notification before doing any work and returns {skipped:'already sent'}.
-- So the cap below is about not wasting requests, not about safety; the
-- double-send guard lives where it should, next to the send.
--
-- ⚠️ A CAP ON ATTEMPTS, because a hard bounce fails identically to a rate
-- limit from here. Five tries and this stops. Without that, one dead mailbox
-- would be retried every five minutes until the window closed, and would eat
-- the budget that a recoverable failure needed.

begin;

do $guard$
begin
  if to_regprocedure('public.retry_failed_emails(integer,integer,integer)') is not null then
    raise exception '0124: retry_failed_emails already exists';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname='public' and indexname='email_sends_one_per_notification'
                    and indexdef like '%status = ''sent''%') then
    raise exception '0124: the one-per-notification index is not partial on sent — retrying would loop';
  end if;
  if not exists (select 1 from cron.job where jobname = 'email-reconcile') then
    raise exception '0124: the reconcile job is missing — 0069 is the thing this extends';
  end if;
end
$guard$;

create or replace function public.retry_failed_emails(
  p_limit        integer default 5,
  p_hours        integer default 48,
  p_max_attempts integer default 5)
  returns integer
  language plpgsql security definer
  set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_rec   record;
  v_count integer := 0;
  v_secret text;
begin
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'email_hook_secret';
  if coalesce(v_secret, '') = '' then
    raise warning 'retry_failed_emails: email_hook_secret is not in the vault; sending nothing';
    return 0;
  end if;

  for v_rec in
    select n.id
      from public.notifications n
      join public.email_sends s
        on s.kind = 'notification' and s.ref_id = n.id and s.status = 'failed'
     where n.created_at >= now() - make_interval(hours => p_hours)
       -- The same list notify_email fires on. A type absent from that trigger
       -- never had an email to lose, so retrying it would invent one.
       and n.type in ('session_applied', 'session_accepted', 'session_declined',
                      'session_cancelled', 'verification', 'payment_failed',
                      'admin_warning', 'admin_suspension', 'session_expired',
                      'session_not_held', 'stylist_invite', 'admin_message',
                      'admin_broadcast', 'shop_favourited', 'new_availability')
       and not exists (
         select 1 from public.email_sends sent
          where sent.kind = 'notification' and sent.ref_id = n.id
            and sent.status = 'sent')
       -- A 'skipped' row means the member turned email off or has no address.
       -- That is an answer, not a failure, and retrying it would be ignoring
       -- a preference the member set.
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
  'Re-posts notifications whose email failed and never succeeded. p_limit stays '
  'under Resend''s 10-per-second ceiling; the cron job runs it every 5 minutes. '
  'See 0124 — the first burst still loses its overflow until send-email backs '
  'off on 429 itself.';

-- ⚠️ FIVE AT A TIME, EVERY FIVE MINUTES. Five is half of Resend's per-second
-- allowance, so a retry run cannot itself be the thing that trips the limit —
-- which would be a retry loop that causes the failure it exists to repair.
-- Thirteen stranded emails clear in roughly fifteen minutes.
select cron.schedule('email-retry', '*/5 * * * *',
                     'select public.retry_failed_emails();');

do $verify$
declare
  v_due  integer;
  v_sched text;
begin
  if to_regprocedure('public.retry_failed_emails(integer,integer,integer)') is null then
    raise exception '0124 verify: the function was not created';
  end if;

  select schedule into v_sched from cron.job where jobname = 'email-retry';
  if v_sched is distinct from '*/5 * * * *' then
    raise exception '0124 verify: the retry job is not scheduled (%)', coalesce(v_sched, 'missing');
  end if;

  -- The thirteen stranded sends from 2 Dec must be visible to it. This counts
  -- what the function's own WHERE clause selects, without sending anything:
  -- a verify block that fired thirteen real emails to real members would be a
  -- migration with side effects on people.
  select count(*) into v_due from (
    select n.id
      from public.notifications n
      join public.email_sends s
        on s.kind='notification' and s.ref_id=n.id and s.status='failed'
     where n.created_at >= now() - interval '48 hours'
       and not exists (select 1 from public.email_sends x
                        where x.kind='notification' and x.ref_id=n.id and x.status='sent')
       and not exists (select 1 from public.email_sends k
                        where k.kind='notification' and k.ref_id=n.id and k.status='skipped')
     group by n.id having count(*) < 5) q;

  raise notice '0124: % stranded email(s) are now queued for retry', v_due;

  -- Not an assertion that it is 13: by the time anyone re-runs this the window
  -- has moved. Zero is a legitimate answer and must not fail the migration.
end
$verify$;
-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0124', 'a_broadcast_that_reaches_seven_of_twenty_is_not_a_broadcast',
        '65ca1be384fd27463875f2438407f42854a632e2b01356859f1364a46a9a96c7', 'claude-opus-5');

commit;
