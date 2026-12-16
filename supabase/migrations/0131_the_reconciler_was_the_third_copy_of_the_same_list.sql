-- 0131_the_reconciler_was_the_third_copy_of_the_same_list.sql
--
-- WHAT IS WRONG
-- 0127 and 0128 added 'new_shop' and 'floor_post' to the notify_email trigger.
-- 0130 noticed that 0124's retry list had not been updated and fixed that by
-- reading the trigger instead of restating it. It stopped one copy short:
-- run_email_reconcile (0116) holds the SAME list, hardcoded, and it is also
-- missing both types.
--
-- WHAT THAT COSTS, CONCRETELY
-- The reconciler is the thing that notices a send that never happened. A type
-- it does not count is a type whose failures are invisible — item 135's exact
-- shape. Both of the types missing from it are the only two that have fired
-- in the last week: the first real new_shop went to two models on 15 Dec and
-- the reconciler would have reported "0 emailable" for it.
--
-- WHY THIS IS A FUNCTION CALL AND NOT TWO MORE STRINGS
-- The list has now been written out three times and gone stale twice, both
-- times within hours of the trigger changing. 0130 already built the one
-- reader — emailable_notification_types() — so this is the second caller of
-- it rather than a fourth copy. After this there is one place that decides
-- which types are emailable, and it is the trigger itself.
--
-- HOW THIS WAS MISSED FOR FOUR DAYS
-- check-email-type-coverage said all of this out loud on every push since
-- 0127. Nobody read it, because `npm run checks` runs eslint first with &&,
-- and eslint had been failing since 12 Dec on an unrelated line in
-- dashboard/page.tsx. One red gate hid another. The lint fault is fixed in
-- the same commit as this migration.
--
-- ⚠️ SAME TRADE AS 0130, INHERITED DELIBERATELY. This now depends on the
-- trigger's definition text parsing to a non-empty list. If notify_email is
-- rebuilt under another name the reconciler counts nothing and reports a
-- cheerful zero, so it raises instead — the guard below refuses to apply
-- without the reader, and the function refuses to run on an empty parse.

begin;

do $guard$
begin
  if to_regprocedure('public.emailable_notification_types()') is null then
    raise exception '0131: emailable_notification_types() does not exist — 0130 has not been applied';
  end if;
  if to_regprocedure('public.run_email_reconcile(integer)') is null then
    raise exception '0131: run_email_reconcile does not exist — 0116 has not been applied';
  end if;
  if array_length(public.emailable_notification_types(), 1) is null then
    raise exception '0131: the trigger parse is empty, so this would reconcile nothing';
  end if;
end
$guard$;

create or replace function public.run_email_reconcile(p_hours integer default 24)
returns public.email_reconcile_runs
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_row public.email_reconcile_runs;
  v_since timestamptz := now() - make_interval(hours => p_hours);
  v_types text[] := public.emailable_notification_types();
begin
  -- ⚠️ REFUSES RATHER THAN REPORTING ZERO. An empty list here would produce a
  -- run row saying nothing was emailable and nothing was missed, which is the
  -- most reassuring possible way to be broken.
  if array_length(v_types, 1) is null then
    raise exception 'run_email_reconcile: the notify_email trigger parsed to no types, so there is nothing to reconcile against';
  end if;

  with emailable as (
    select n.id
    from public.notifications n
    where n.created_at >= v_since
      and n.type = any (v_types)
  ),
  attempts as (
    select e.id,
           max(case when s.status = 'sent'    then 1 else 0 end) as sent,
           max(case when s.status = 'failed'  then 1 else 0 end) as failed,
           max(case when s.status = 'skipped' then 1 else 0 end) as skipped,
           count(s.id)                                           as tries
    from emailable e
    left join public.email_sends s on s.kind = 'notification' and s.ref_id = e.id
    group by e.id
  )
  insert into public.email_reconcile_runs (window_hours, emailable, sent, failed, skipped, no_attempt)
  select p_hours,
         count(*),
         coalesce(sum(sent), 0),
         coalesce(sum(case when sent = 0 and failed = 1 then 1 else 0 end), 0),
         coalesce(sum(case when sent = 0 and failed = 0 and skipped = 1 then 1 else 0 end), 0),
         coalesce(sum(case when tries = 0 then 1 else 0 end), 0)
  from attempts
  returning * into v_row;

  delete from public.email_sends where created_at < now() - interval '90 days';
  return v_row;
end
$function$;

do $verify$
declare
  v_def   text;
  v_types text[];
  v_run   public.email_reconcile_runs;
  v_expect bigint;
begin
  v_def := pg_get_functiondef('public.run_email_reconcile(integer)'::regprocedure);

  -- The hardcoded list is gone, not merely extended.
  if v_def like '%''shop_favourited''%' then
    raise exception '0131 verify: the hardcoded type list is still in the function body';
  end if;
  if v_def not like '%emailable_notification_types%' then
    raise exception '0131 verify: the function does not read the trigger';
  end if;

  v_types := public.emailable_notification_types();
  if not ('new_shop' = any (v_types)) or not ('floor_post' = any (v_types)) then
    raise exception '0131 verify: the two types this migration exists for are not in the parsed list';
  end if;

  -- ⚠️ EXERCISED, NOT DESCRIBED, AND ROLLED BACK. run_email_reconcile INSERTS
  -- a run row and DELETES old email_sends, so calling it for real to prove it
  -- works would leave a fake run on the admin dashboard. The subtransaction
  -- below runs it against live data, checks the count, and throws the work
  -- away; v_run and v_expect are plpgsql variables and survive the rollback.
  begin
    select count(*) into v_expect
      from public.notifications n
     where n.created_at >= now() - make_interval(hours => 24)
       and n.type = any (v_types);

    v_run := public.run_email_reconcile(24);

    if v_run.emailable <> v_expect then
      raise exception '0131 verify: reconciler counted % emailable, the types say %',
        v_run.emailable, v_expect;
    end if;

    raise exception 'probe rollback';
  exception
    when others then
      if sqlerrm <> 'probe rollback' then raise; end if;
  end;

  raise notice '0131: reconciler now reads % types from the trigger and counted % notifications in the last 24h',
    array_length(v_types, 1), v_expect;
end
$verify$;

-- MIGRATION FOOTER
insert into public.schema_migrations (version, name, checksum, applied_by)
values ('0131', 'the_reconciler_was_the_third_copy_of_the_same_list',
        'df805ecd22d226b1676e527170b21b6c7dfc86022c297527c83a486f96b0d314', 'claude-opus-5');

commit;
