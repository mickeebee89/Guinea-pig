-- ===========================================================================
-- public-web-views.sql — the read surface for cavybeauty.com (anon, no login).
--
-- Run in the Supabase SQL editor as postgres. Creates FOUR views and touches
-- no existing table, policy, grant or function.
--
-- WHY VIEWS AND NOT `to anon` RLS POLICIES
--   RLS is row-level and has no column dimension, so a `to anon` policy on
--   providers would publish latitude/longitude/user_id and every column added
--   later. These views are column-explicit: the private columns are not
--   filtered out, they do not exist in the object. Nothing on any base table
--   changes, so the mobile app and the admin console cannot be affected, and
--   rollback is four `drop view`s.
--
-- WHY security_invoker IS LEFT OFF (the default)
--   Postgres 15+ views default to security_invoker = false, so these run as
--   their owner (postgres) and bypass RLS on the base tables. That is
--   DELIBERATE: the WHERE clause here is the security boundary, and it lets
--   the view read providers.user_id to join reviews WITHOUT publishing it.
--   The Supabase linter will flag `security_definer_view`; expected and
--   accepted. Do NOT "fix" it — security_invoker = true would make every view
--   return zero rows, because anon has no policy on any base table.
--
--   COROLLARY: Supabase's default privileges auto-grant SELECT on new views in
--   `public` to anon. Grant + definer = full exposure with no policy involved.
--   That is exactly how public_profiles leaked (see the 2026-08-07 preflight).
--   So: never create a helper view here containing lat/lng, user_id or model
--   data, and every view below carries an explicit REVOKE before its GRANT.
--
-- NO HELPER FUNCTIONS ON PURPOSE
--   An earlier draft used a slugify() helper and called has_open_availability()
--   inside the view. Both are removed. anon has no EXECUTE on either (the
--   2026-08-07 lockdown), and whether a non-invoker view's *function* calls are
--   privilege-checked against the view owner or the caller is not clearly
--   specified — unlike table access, which definitively follows the owner.
--   Betting the entire public site on that ambiguity is not worth saving a few
--   lines, so the slug expression is inlined and availability is a plain EXISTS.
--
-- SCHEMA FACTS VERIFIED LIVE 2026-08-07 (the repo is NOT authoritative):
--   * providers has NO created_at and NO updated_at  -> no last_modified column
--     here, and no <lastmod> in the sitemap.
--   * trg_recompute_provider_rating IS attached to public.reviews, so
--     providers.rating / review_count are maintained -> read them, don't
--     recompute.
--   * portfolio_items HAS moderation_status; it has NO poster_url.
-- ===========================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Categories — the six treatment types, for the /[treatment] landing pages.
-- ---------------------------------------------------------------------------
create or replace view public.public_categories
with (security_barrier = true) as
select tc.slug,
       tc.name,
       tc.icon_name,
       tc.colour_hex,
       tc.sort_order
from public.treatment_categories tc
where tc.is_active is true;


-- ---------------------------------------------------------------------------
-- 2. Stylists — the directory and the profile page.
--
-- EXCLUDED ON PURPOSE, never add these: latitude, longitude, postcode,
-- user_id, is_published, shop_handle.
--   * lat/lng — publishing a lone worker's coordinates is a safety exposure.
--   * postcode — users.postcode, added by 0054. It is finer than the
--     coordinate, not coarser: a postcode is roughly fifteen households, and
--     it was kept only so the member can read back and correct what she
--     typed. It is not on providers at all, so nothing here can reach it by
--     accident — this line exists so that stays true on purpose. The same
--     applies to public_profiles, which selects explicit columns from users
--     and must never gain this one.
--   * user_id — an auth.users id; joins reviews internally, never leaves here.
--   * shop_handle — client-generated as "first-lastinitial", not unique, not
--     editable, and a real first name. Not fit to be a URL key (see `slug`).
-- ---------------------------------------------------------------------------
-- ⚠⚠ RUNNING THIS FILE AS-IS WILL FAIL ON THIS VIEW, ONCE.
--
-- `create or replace view` CANNOT DROP A COLUMN. `p.level` was removed on
-- 24 Sep 2026 (item 105), so replacing this view in place raises
-- "cannot drop columns from view". The view must be dropped first:
--
--     drop view if exists public.public_stylists;
--
-- No other view depends on it — checked — so no cascade is needed, and the
-- REVOKE/GRANT further down re-applies the grants that the drop removes.
--
-- The same note already exists a few lines below for status_text, which will
-- need exactly this when status_posts supersedes it.
--
-- Order does not matter relative to the site deploy: nothing in site/ selects
-- `level` from this view, and the anon reads degrade to an empty list rather
-- than throwing (lib/stylists.ts), so the sub-second window while the view is
-- absent costs nothing.
-- FILE-OWNS: public_stylists 0122
-- ANON-CALLS: public.bio_is_publishable(uuid) via p.id
--   Two overloads exist and only this one is reachable by anon (0122). The
--   text overload is a banned-word oracle and is revoked from everybody but
--   postgres. check-anon-view-grants.mjs reads this line AND checks the body
--   still calls it that way, so changing one without the other fails.
--
-- THIS FILE IS THE LIVING DEFINITION, and the direction matters. 0034 created
-- the view (drop + create, to remove status_text) and every change since has
-- been made HERE and pasted in by hand: 0063 removed banner_url and refuses to
-- run until this file has been re-run, and 0064 swapped the bio predicate to
-- bio_is_publishable. Going back to 0034's text would restore banner_url and
-- the predicate anon cannot execute -- which is item 131, reinstated.
--
-- ⚠️ 0122 BROKE THAT CONVENTION, AND THIS NOTE IS THE REPAIR. 0122 repointed
-- the bio predicate in the DATABASE, from bio_is_publishable(p.bio) to
-- bio_is_publishable(p.id), by rewriting the view from its own live definition
-- rather than from this file -- so for a few hours this "living definition"
-- described a view that no longer existed. It has now been brought forward by
-- hand, which is what the convention asks for.
--
-- ⚠️ THE MARKER MOVED 0034 -> 0122, AND IT HAD TO. check-handrun-drift
-- compares a FILE-OWNS marker against every migration that defines the same
-- object, and until 0122 no migration defined this view at all -- 0064 changed
-- only the FUNCTION, and the view change was pasted in here by hand, which is
-- why the marker could sit at 0034 and still be honest. 0122 is the first
-- migration to define public_stylists since 0034, so the moment it applied,
-- the check went red with exactly the right complaint: "a marker pointing at
-- an older migration is WORSE than no marker, because it reads as checked."
--
-- The 28 Nov hand-run sweep looked for two hazards -- a FUNCTION a later
-- migration redefined, and a GRANT a later migration revoked -- and reported
-- nearby-models-any.sql as the only file with either. That was true when it
-- ran. It would not have caught this one, because a view is neither; the
-- repo's own check does cover views and is what caught it here. Worth knowing
-- which of the two found it: the tooling, not the reading.
create or replace view public.public_stylists
with (security_barrier = true) as
select
  p.id,

  -- URL key: readable name + 8 hex of the id. Collision-proof with no unique
  -- index and no app change. If a stylist renames their shop the slug changes,
  -- so the page resolves on short_id and 301s to the canonical slug.
  coalesce(
    nullif(btrim(regexp_replace(lower(btrim(coalesce(p.name, ''))), '[^a-z0-9]+', '-', 'g'), '-'), ''),
    'stylist'
  ) || '-' || left(replace(p.id::text, '-', ''), 8)                     as slug,
  left(replace(p.id::text, '-', ''), 8)                                 as short_id,

  p.name,
  p.bio,
  p.region,

  -- location_text is what edit-shop.tsx and seed.mjs actually write, and what
  -- browse + admin read. providers.location is legacy — nothing has written it
  -- since edit-shop shipped, yet provider/[id].tsx still reads it, which is why
  -- the mobile shop page shows a blank location. Prefer the live column, fall
  -- back to the legacy one, expose ONE column. No migration needed.
  nullif(btrim(coalesce(nullif(btrim(p.location_text), ''), p.location, '')), '')  as location,

  -- Normalised for /[treatment]/[city] matching. Free text means "Manchester,
  -- UK" becomes manchester-uk, so the site matches with LIKE, not equality.
  nullif(btrim(regexp_replace(
    lower(btrim(coalesce(nullif(btrim(p.location_text), ''), p.location, ''))),
    '[^a-z0-9]+', '-', 'g'), '-'), '')                                  as location_slug,

  p.profile_pic_url,

  -- ⚠️⚠️ users.is_verified, NOT providers.is_verified. CHANGED 6 Oct 2026, item 176.
  --
  -- `providers.is_verified` defaults to false and NOTHING HAS EVER WRITTEN IT.
  -- `admin_decide_verification` writes `users.is_verified`;
  -- `guard_users_protected_columns` protects that one; it is true for exactly
  -- the accounts that were approved. So the badge this view published was
  -- false for every stylist who ever passed an ID check. **The verified badge
  -- had never worked** — measured: 3 providers, 3 approved, 0 badges.
  --
  -- ⚠️ A SCALAR SUBQUERY, NOT A JOIN, AND THE REASON IS CARDINALITY. A LEFT
  -- JOIN on users would be correct today because users.id is a primary key, so
  -- it cannot duplicate or drop a row — but that safety is a property of the
  -- key rather than of the query. A correlated scalar subquery CANNOT change
  -- the row count at all, by construction. The risk being avoided is a badge
  -- fix that quietly removes stylists from the directory, and this form makes
  -- that impossible instead of merely unlikely.
  --
  -- It is also the pattern this view already uses twice: `has_open_slots` is a
  -- correlated EXISTS, and the seed-email exclusion in the WHERE is a
  -- correlated NOT EXISTS on this very table. So the view already reaches
  -- `users`; this is the same relationship, not a new one.
  --
  -- ⚠️ And it avoids an alias collision: the seed exclusion below already
  -- binds `u`. A LEFT JOIN aliased `u` would be shadowed inside that subquery
  -- — legal, and the kind of legal that is read wrong later.
  --
  -- ⚠️ `create or replace view` CANNOT drop, rename, reorder or retype an
  -- output column — it is only the EXPRESSION that changes here. The column
  -- stays `is_verified`, boolean, at ordinal 10, so the column set is
  -- unchanged, this view does NOT need the drop-first dance `p.level` and
  -- `banner_url` both needed (items 105, 0063), and the anon/authenticated
  -- SELECT grants survive untouched. Said here because that constraint is one
  -- people rediscover by hitting it.
  coalesce((select vu.is_verified
              from public.users vu
             where vu.id = p.user_id), false)                          as is_verified,
  -- `p.level` stood here until 24 Sep 2026 (item 105). It was published to
  -- anon even though no public page ever rendered it, and what it held was
  -- NULL for every stylist the signup trigger created and 'beginner' only for
  -- rows made by mobile's fallback insert. Removed from every surface; the
  -- column itself goes in a later migration, behind the deploy.

  -- Ephemeral stylist status. Kept as-is this phase; status_posts supersedes it
  -- later, which is the one change that will need a drop/create + re-grant.
  case when p.status_expires_at is null or p.status_expires_at > now()
       then nullif(btrim(coalesce(p.status_text, '')), '') end          as status_text,

  cats.categories,
  cats.category_slugs,

  -- Maintained by trg_recompute_provider_rating on public.reviews.
  -- NULL (not 0) when there are no reviews — the site must emit AggregateRating
  -- only when review_count >= 1, because ratingValue: 0 invalidates the page's
  -- rich result entirely.
  nullif(p.rating, 0)                                                   as rating,
  coalesce(p.review_count, 0)                                           as review_count,

  -- Coarse conversion signal only. The slot LIST is deliberately not published.
  -- Plain EXISTS rather than has_open_availability() — see the header note.
  -- Coarser than the RPC (a booked slot still counts as availability), which is
  -- acceptable for a boolean "worth enquiring" hint.
  exists (
    select 1 from public.availability a
    where a.provider_id = p.id and a.date >= current_date
  )                                                                     as has_open_slots

from public.providers p
cross join lateral (
  select
    coalesce(array_agg(distinct pt.category order by pt.category)
             filter (where pt.category is not null), array[]::text[])   as categories,
    coalesce(array_agg(distinct tc.slug order by tc.slug)
             filter (where tc.slug is not null), array[]::text[])       as category_slugs
  from public.provider_treatments pt
  left join public.treatment_categories tc
         on lower(btrim(tc.name)) = lower(btrim(pt.category))
        and tc.is_active is true
  where pt.provider_id = p.id
) cats
where p.is_published is true

  -- CONTENT BAR. A brand-new domain publishing dozens of near-empty profiles is
  -- the thin/doorway pattern that earns a site-wide manual action. A shopfront
  -- reaches the open web only once it is actually a shopfront.
  and coalesce(btrim(p.name), '') <> ''
  -- ⚠️ WAS `length(btrim(coalesce(p.bio,''))) >= 40` UNTIL 0060 (items 93, 115).
  -- Keyboard mash cleared that, because mash is long, and a published shop with
  -- a gibberish bio sat on all six indexable treatment pages. The 40 characters
  -- are KEPT INSIDE this function and the word tests are additive.
  --
  -- ⚠️ bio_is_publishable, NOT bio_publish_problem. 0060 revoked the latter
  -- from anon because its return value names WHICH rule failed — and this view
  -- is read with the anon key, so from 0060 until 0064 every public read of it
  -- died on "permission denied for function bio_publish_problem" and all six
  -- treatment pages showed an empty state while a stylist qualified.
  --
  -- security_invoker = false (see the header) covers the TABLES this view
  -- reads. It does not cover EXECUTE on a function called in the body, which is
  -- still checked against the caller. 0064's wrapper is SECURITY DEFINER, so
  -- the inner call runs as its owner and anon never needs the sentence.
  --
  -- The sentence form is still what the dashboard's websiteBlockers reads, and
  -- the wrapper is `bio_publish_problem(x) is null` and nothing else — so the
  -- view and the page that explains the view cannot drift apart.
  --
  -- ⚠️⚠️ p.id, NOT p.bio, SINCE 0122 — AND THIS LINE IS WHY THIS FILE HAD TO
  -- CHANGE RATHER THAN JUST THE DATABASE. The text overload is a BANNED-WORD
  -- ORACLE: the caller supplies arbitrary text, so
  --     bio_is_publishable(<clean bio>)                 -> true
  --     bio_is_publishable(<same bio> || ' ' || <word>)  -> false
  -- tells any caller whether <word> is on the list, one word at a time. 0064
  -- granted the text form to anon on purpose and recorded that it "leaks no
  -- more than the view already does" -- which is nearly true and the gap is
  -- the whole problem: the VIEW's boolean is about a bio that exists, the
  -- FUNCTION's is about anything you care to type. 0122 added an overload
  -- taking a provider_id and reading that shop's STORED bio, repointed this
  -- view at it, and revoked the text form from public, anon AND authenticated
  -- (signing up is free, so members-only would have moved the oracle behind a
  -- form rather than shutting it).
  --
  -- ⚠️ SO RE-RUNNING AN OLDER COPY OF THIS FILE IS ITEM 131 AGAIN, by a new
  -- route. `bio_is_publishable(p.bio)` is now a privilege anon does not hold,
  -- so the view would die on "permission denied" on every public read and all
  -- six treatment pages would show an empty state while stylists qualified --
  -- exactly what 0064 was written to stop.
  and public.bio_is_publishable(p.id)
  and cardinality(cats.categories) >= 1

  -- Seed data is still live (launch blocker #75). Seeded accounts use the
  -- reserved .invalid TLD, which no real user can ever hold, so this is
  -- self-removing once teardown runs. Belt and braces alongside the site's
  -- PUBLIC_SITE_MODE flag.
  and not exists (
    select 1 from public.users u
    where u.id = p.user_id and u.email like '%@seed.guineapig.invalid'
  );


-- ---------------------------------------------------------------------------
-- 3. Portfolio — WRITTEN BUT NOT GRANTED.
--
-- The blocker is consent, not code: these are photographs of models' faces, and
-- consent belongs to the model depicted, not the stylist who uploaded them.
-- The project has a consent subsystem (consent_documents + session_consents)
-- but portfolio_items has no session_id, so the image cannot yet be linked back
-- to the consenting session. Written now purely so enabling it later is a
-- GRANT, not a rewrite.
--
-- poster_url does not exist on portfolio_items. The placeholder keeps the
-- column position stable: `create or replace view` can swap a null::text
-- placeholder for a real text column, but cannot drop, reorder or retype.
-- ---------------------------------------------------------------------------
create or replace view public.public_stylist_portfolio
with (security_barrier = true) as
select pi.id,
       pi.provider_id,
       pi.media_url,
       pi.media_type,
       null::text          as poster_url,
       pc.name             as category_name,
       pi.created_at
from public.portfolio_items pi
join public.providers p on p.id = pi.provider_id
left join public.portfolio_categories pc on pc.id = pi.category_id
where p.is_published is true
  and pi.media_url is not null
  and pi.moderation_status = 'approved';


-- ---------------------------------------------------------------------------
-- 4. Reviews — WRITTEN BUT NOT GRANTED.
--
-- Reviewer identity is absent by construction: no reviewer_id, no name, no
-- avatar, no session_id. Reviewers are models, and model data is not published.
-- Joining on providers.user_id also guarantees reviews written ABOUT models can
-- never appear here, whatever the reviewee_id happens to be.
--
-- Ungranted because `comment` is free text authored by a model inside a
-- logged-in app; republishing it to the open web needs a consent document
-- version that says so.
-- ---------------------------------------------------------------------------
create or replace view public.public_stylist_reviews
with (security_barrier = true) as
select rv.id,
       p.id              as provider_id,
       rv.overall_rating as rating,
       rv.comment,
       rv.tags,
       rv.created_at
from public.reviews rv
join public.providers p on p.user_id = rv.reviewee_id
where p.is_published is true
  and rv.overall_rating is not null;


-- ---------------------------------------------------------------------------
-- 5. Grants. This block IS the entire public data contract.
--
-- The REVOKE first is not ceremonial: Supabase's default privileges will have
-- already granted SELECT to anon on each view the moment it was created.
-- ---------------------------------------------------------------------------
revoke all on public.public_categories        from public, anon, authenticated;
revoke all on public.public_stylists          from public, anon, authenticated;
revoke all on public.public_stylist_portfolio from public, anon, authenticated;
revoke all on public.public_stylist_reviews   from public, anon, authenticated;

grant select on public.public_categories to anon, authenticated;
grant select on public.public_stylists   to anon, authenticated;

-- Gated on the §8 consent work. Uncomment ONLY when a public-display consent
-- document version exists and acceptance can be joined through:
-- grant select on public.public_stylist_portfolio to anon, authenticated;
-- grant select on public.public_stylist_reviews   to anon, authenticated;

-- KILL SWITCH — takes the whole public data surface offline in one statement,
-- instantly, with no deploy:
--   revoke select on public.public_stylists from anon;


-- ---------------------------------------------------------------------------
-- 6. Indexes the views depend on.
-- ---------------------------------------------------------------------------
create index if not exists provider_treatments_provider_id_idx
  on public.provider_treatments (provider_id);
create index if not exists portfolio_items_provider_id_idx
  on public.portfolio_items (provider_id);
create index if not exists availability_provider_date_idx
  on public.availability (provider_id, date);
create index if not exists reviews_reviewee_id_idx
  on public.reviews (reviewee_id);

commit;

-- ---------------------------------------------------------------------------
-- 7. MANDATORY. PostgREST caches the schema; without this the new endpoints
--    404 until the next restart.
-- ---------------------------------------------------------------------------
notify pgrst, 'reload schema';


-- ===========================================================================
-- POST-RUN CHECK — the views must be owned by postgres, or they return nothing.
--
--   select relname, relowner::regrole, relkind
--   from pg_class where relname like 'public\_%' and relkind = 'v';
--
-- ROLLBACK
--   begin;
--   revoke all on public.public_categories, public.public_stylists,
--                 public.public_stylist_portfolio, public.public_stylist_reviews
--          from anon, authenticated;
--   drop view if exists public.public_stylist_reviews;
--   drop view if exists public.public_stylist_portfolio;
--   drop view if exists public.public_stylists;
--   drop view if exists public.public_categories;
--   commit;
--   notify pgrst, 'reload schema';
-- ===========================================================================
