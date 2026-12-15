import type { SupabaseClient } from '@supabase/supabase-js'
import { deriveIdCheck, type IdCheckState } from './idCheck'
import { isProviderFeeEnabled, isProviderFeeSettled } from '@/lib/fee'
import { withoutStartedSlots } from '@/lib/slots'

/**
 * The stylist's own shop: what it says, what it offers, and how far through
 * setup they are.
 *
 * ── WHY SETUP IS A QUERY AND NOT A FLAG ───────────────────────────────────
 * There is no `setup_complete` column and there should not be one. Every step
 * here is derived from the thing it is actually about — a name on the row, a
 * treatment row existing, a verification request's status. A flag would be a
 * second source of truth that drifts the first time someone clears their bio,
 * and "the app says I'm set up but my profile is empty" is unanswerable.
 *
 * ── GOING LIVE THE FIRST TIME IS NOT A STEP THE STYLIST TAKES ─────────────
 * A person approves the ID check, and that approval sets both `is_verified`
 * and `providers.is_published` (admin/app/verification/page.tsx); a verified
 * shop finished later publishes itself (0016). The database enforces the same
 * order — `enforce_publish_requires_verified` refuses to publish an
 * unverified provider — so the setup panel describes the FIRST publication as
 * an outcome, never as a button. Offering a control the database will refuse
 * is how you get a stylist convinced they are live when they are not.
 *
 * ── HIDING AND UN-HIDING IS ──────────────────────────────────────────────
 * Once a shop has been live, the stylist can hide it and publish it again
 * (shop/ShopVisibility.tsx, since 22 Sep 2026; mobile has the same switch on
 * its Provider Dashboard). The control offers publishing only where
 * `publishRefusal` below says the database will accept it.
 */

/**
 * Re-exported so existing callers keep importing it from here. The definition
 * moved to queries/idCheck.ts when a model needed the same three words —
 * one type, one derivation, two queries.
 */
export type { IdCheckState } from './idCheck'

/**
 * The bio length needed to appear on the PUBLIC website. Nothing else.
 *
 * ⚠️ It is NOT a publishing requirement, and an earlier version of this file
 * wrongly made it one. `public_stylists` uses this number to avoid a
 * thin-content manual action from a search crawler indexing a new domain —
 * that reason does not reach the member area, where there is no crawler. A
 * stylist below it is live and bookable; they just do not show on
 * cavybeauty.com. See migration 0016's header.
 *
 * `public-web-views.sql` is the authority. This copy exists only so the panel
 * can say "yours is 13" instead of making someone guess.
 */
/**
 * ⚠️ THE BIO BAR IS NOT IN THIS FILE ANY MORE.
 *
 * `BIO_MIN_CHARS = 40` lived here and in public_stylists until 0060, and
 * keyboard mash cleared both on six indexable treatment pages (items 93, 115).
 * The rule is now `bio_publish_problem()` in the database, which keeps the 40
 * characters and adds what mash actually fails. This file ASKS that function
 * (see the rpc in the Promise.all below) rather than holding a second copy of
 * the rule, because two copies of one rule drifting apart is this repo's most
 * repeated bug. Do not reintroduce the constant — a number here is a number
 * that can disagree with the view.
 */

/**
 * The key two category names are the SAME category by.
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 * `provider_treatments.category` is free text and does not reliably match
 * `treatment_categories.name`. mobile/src/app/(app)/edit-shop.tsx writes from a
 * hardcoded list containing "Spray Tan"; the database says "Spray tan".
 *
 * That one capital letter made the shop editor unusable for the two providers
 * holding it. The picker seeded its selection from provider_treatments, so
 * "Spray Tan" was in the set; the chips came from treatment_categories, so the
 * "Spray tan" chip tested `selected.has("Spray tan")`, saw false, and rendered
 * OFF. The stylist could not see it, could not untick it, and every save was
 * then rejected as "We don't offer Spray Tan as a category" — naming something
 * they had never touched.
 *
 * ── THE CONVENTION WAS ALREADY THERE ──────────────────────────────────────
 * public-web-views.sql:143 has always joined these two columns on
 * `lower(btrim(tc.name)) = lower(btrim(pt.category))`. The database layer never
 * assumed they agreed. This is that same rule, in the one place the web can
 * share it.
 *
 * Comparison only — never store this. Canonical CASING comes from
 * treatment_categories, so what gets written is the category's real name.
 */
export const categoryKey = (name: string): string => name.trim().toLowerCase()

export interface StylistSetup {
  /** Null only if the signup trigger never made a providers row. */
  providerId: string | null
  /**
   * Her profile picture — read from `users.profile_pic_url`, which is
   * the column the ADMIN QUEUE compares a selfie against (item 98). Not
   * `providers.profile_pic_url`, even though that is what her shop shows:
   * the gate has to ask about the photo a reviewer will actually see.
   *
   * The two are written together (lib/queries/avatar-action.ts), so they
   * agree — but if they ever disagree, this is the one that matters here.
   *
   * The URL rather than a boolean, because /shop needs to SHOW it and the
   * gate only needs to know it is there. One field, two readers.
   */
  profilePicUrl: string | null
  name: string | null
  bio: string | null
  locationText: string | null
  /** Name and area both filled in — the minimum a model needs to pick you. */
  detailsDone: boolean
  treatmentCount: number
  /**
   * What is stopping the shop going live, in words. Empty when nothing is.
   *
   * Mirrors provider_shop_is_publishable() (0016): a name, and at least one
   * treatment. Deliberately NOT the same list as `detailsDone` — the area is a
   * quality nudge nothing gates on, and a panel that demands something which
   * is not actually blocking is its own kind of lie.
   */
  publishBlockers: string[]

  /**
   * What is stopping the shop appearing on the PUBLIC website, once it is live.
   *
   * A separate list because it is a separate consequence. Being under the bio
   * bar does not stop a model booking you — it stops you showing on
   * cavybeauty.com. Merging the two would tell a live, bookable stylist they
   * are blocked when they are only invisible to Google.
   *
   * Today this is only ever the bio: public_stylists' other two requirements
   * (a name, a category) are already in publishBlockers.
   */
  websiteBlockers: string[]
  /** Whether `public_stylists` actually returns her — read, not inferred.
   *  Item 183: this is the truth; `websiteBlockers` only explains it. */
  inPublicView: boolean
  idCheck: IdCheckState
  /** The reviewer's note. On a rejection it is the only thing that makes it fixable. */
  idCheckNote: string | null
  isVerified: boolean
  /** Paid, waived, or founding — any of the three settles the £14.99. */
  feeSettled: boolean
  /**
   * Whether Cavy charges stylists at all. False since 0102.
   *
   * ⚠️ NOT THE SAME AS `feeSettled`, which is true for everybody while this is
   * false. This is the one that decides whether the fee is MENTIONED.
   */
  feeEnabled: boolean
  /**
   * Whether a passed ID check is a condition of a shop going live.
   * `verification_required_to_publish()`, false in `settings` today.
   *
   * ⚠⚠ NOT THE SAME QUESTION AS `isVerified`, AND THE PAIR IS THE POINT.
   * `isVerified` is whether she passed; this is whether anyone is asking. While
   * this is false the panel and `publishRefusal` must stop naming the ID check
   * as a blocker — the database has already stopped treating it as one
   * (`enforce_publish_requires_verified` and `publish_provider_if_eligible`
   * both read this function), so copy that still demands it is describing a
   * gate that would not refuse her.
   *
   * ⚠️ A SAFETY FLAG, SO IT FAILS CLOSED. Unreadable means REQUIRED, which
   * is the opposite of `feeEnabled` above — see lib/verification.ts for why the
   * two directions must not be made to match.
   */
  verifyRequiredToPublish: boolean
  isFoundingProvider: boolean
  isPublished: boolean
  /**
   * providers.first_published_at is set. Auto-publish (0016:313-316) fires only
   * while it is null, so this is what makes hiding a shop stick.
   */
  everPublished: boolean
  /**
   * Open slots from now on: not taken, and not already started.
   *
   * ⚠⚠ THE REASON THIS FIELD EXISTS. Until 15 Dec 2026 the published
   * branch of StylistSetupPanel said "Models can find you and apply for your
   * open slots" to every live shop, and on that date 6 of the 11 live shops had
   * never had a slot at any point and the other 5 had let theirs lapse — so the
   * sentence was false for all eleven. Measured, not guessed: 8 of 27 stylists
   * have ever posted a slot and the last one before that day was 8 December.
   * A terminal "you're done" screen over an unbookable shop is the same defect
   * as the is_verified mirror and the blocker-list mirror, and it fails in the
   * same comfortable direction.
   *
   * ⚠️ COUNTED WITH withoutStartedSlots, NOT `date >= today`. lib/slots.ts
   * records five call sites that wrote that rule out by hand and all five were
   * wrong the same way — a slot at 10am today is not something a model can
   * still apply for at 6pm. This is the sixth reader and it borrows the rule.
   *
   * ⚠️ NO 30-DAY WINDOW, unlike the dashboard calendar it sits above. The
   * calendar is a view of the next month; this answers "is there anything at all
   * to book", and a stylist whose only slots are in February has not failed to
   * post — telling her she has would be a new false sentence replacing the old
   * one.
   *
   * ⚠️ NULL MEANS "WE COULD NOT CHECK", AND IT IS NOT A ZERO. A sentinel
   * number was the first shape of this and it was wrong: -1 reads as a count to
   * every arithmetic it meets. Null forces the panel to decide what to say when
   * the read failed, which is the whole question.
   */
  openSlotCount: number | null
}

export interface ShopEditorData {
  providerId: string
  name: string
  bio: string
  locationText: string
  /**
   * The stylist's own postcode, from `users` — not from `providers`, which
   * holds only the coordinate derived from it. One home for the postcode, so
   * a member with both roles cannot end up with two of them (0054).
   */
  postcode: string | null
  /** treatment_categories.name values this stylist currently offers. */
  selected: string[]
  /** Every active category, in the app's own order. */
  allCategories: string[]
}

/* ── setup state ───────────────────────────────────────────────────────── */

/**
 * How many models have signed up. A number, and nothing else.
 *
 * ⚠⚠ THIS IS THE REMNANT OF THE DEMAND PANEL, AND DELIBERATELY ALL THAT IS
 * LEFT OF IT. The panel was removed on 24 Nov 2026 because /models (0113)
 * supersedes it — a real list of people a stylist can invite is strictly more
 * than a count of them. But `invitable_models` is gated on a PUBLISHED shop,
 * so /models shows an unpublished stylist nothing, and 12 of 19 provider rows
 * are in that state. Removing the panel outright would have left exactly the
 * group least committed to the platform with no answer to "is anyone here?",
 * which is the question that made the panel exist: seven stylists signed up,
 * saw an empty screen, and did not come back.
 *
 * ⚠️ IT CALLS model_demand_summary AND USES ONE FIELD OF IT. `users` is
 * behind RLS and a stylist cannot count models directly; that SECURITY
 * DEFINER function (0112) exists precisely to answer this without returning a
 * person. The areas, distances and the suppression threshold all still work
 * and are all discarded here — the setup panel needs one number, and asking
 * for less than the function returns is cheaper than a second function.
 *
 * ⚠️ NULL IS "we could not ask", AND THE CALLER MUST RENDER NOTHING FOR IT.
 * Never 0. Failing into "0 models have signed up" would deliver the exact
 * false impression this line exists to correct, with full confidence, to the
 * people most likely to leave over it. Same rule dormant mobile states at
 * provider-dashboard.tsx:621.
 */
export async function getSignedUpModelCount(
  supabase: SupabaseClient,
): Promise<number | null> {
  const { data, error } = await supabase.rpc('model_demand_summary', {
    p_lat: null,
    p_lng: null,
  })
  if (error) {
    console.warn('[shop] model_demand_summary →', error.message)
    return null
  }
  // `returns table (...)`, so PostgREST hands back an array of one row.
  const row = (Array.isArray(data) ? data[0] : data) as { models_total?: number } | undefined
  const n = Number(row?.models_total ?? 0)
  return Number.isFinite(n) && n > 0 ? n : null
}

export async function getStylistSetup(
  supabase: SupabaseClient,
  userId: string,
): Promise<StylistSetup> {
  const { data: provRow } = await supabase
    .from('providers')
    // location as well as location_text: a stylist who has not re-saved since
    // the two columns split has their area only in the dead one, and telling
    // them to fill in something they already filled in is worse than reading a
    // column we would rather retire. Same rule as lib/queries/browse.ts.
    .select('id, name, bio, location_text, location, is_published, first_published_at')
    .eq('user_id', userId)
    .maybeSingle()

  const prov = provRow as {
    id: string; name: string | null; bio: string | null
    location_text: string | null; location: string | null
    is_published: boolean | null; first_published_at: string | null
  } | null

  const empty: StylistSetup = {
    providerId: null, profilePicUrl: null, name: null, bio: null, locationText: null,
    detailsDone: false, treatmentCount: 0, publishBlockers: [], websiteBlockers: [],
    inPublicView: false,
    idCheck: 'none', idCheckNote: null,
    isVerified: false, feeSettled: false, feeEnabled: false,
    // ⚠️ TRUE in the empty shape, unlike the other two. This is the
    // fail-closed default for a safety flag, and the empty setup is returned
    // for a member with no provider row — who has no shop to publish either
    // way, so nothing reads it. Set to match the flag's direction rather than
    // to match its neighbours.
    verifyRequiredToPublish: true, isFoundingProvider: false,
    isPublished: false, everPublished: false,
    // Zero, not null: a member with no provider row genuinely has no slots —
    // this is a known count, not a failed read. No branch that reads it is
    // reachable for her anyway.
    openSlotCount: 0,
  }
  if (!prov) return empty

  // ⚠️ THE verification_payments READ IS GONE, not forgotten: `feeSettled`
  // now comes from provider_fee_settled (0102), which reads that table itself
  // under the same RLS. A second read here would have been the third copy of
  // the rule that 0102 exists to collapse.
  const [treatRes, userRes, feeSettled, feeEnabled, reqRes, bioRes, viewRes,
         verifyPubRes, availRes] = await Promise.all([
    // Rows, not a head count: publishing needs a treatment WITH a category
    // (provider_shop_is_publishable, 0016 / item 52), so both counts matter.
    supabase.from('provider_treatments').select('category').eq('provider_id', prov.id),
    supabase.from('users')
      .select('is_verified, is_founding_provider, provider_fee_waived, profile_pic_url')
      .eq('id', userId).maybeSingle(),
    isProviderFeeSettled(supabase, userId),
    // ⚠️ POSITION FOR POSITION WITH THE DESTRUCTURING ABOVE — see the note on
    // the view read below, and audit item 128, for what happens when it slips.
    isProviderFeeEnabled(supabase),
    // Latest first: a rejected request is deleted before a fresh one is filed,
    // but ordering costs nothing and stops a stale row deciding the state.
    supabase.from('verification_requests')
      .select('status, notes, created_at').eq('user_id', userId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    // ⚠️ THE INVARIANT IS THAT THE DESTRUCTURING MATCHES THIS ARRAY, POSITION
    // FOR POSITION. This used to read "LAST, BECAUSE THE DESTRUCTURING NAMES
    // IT LAST", which was true until 6 Oct 2026 and is not any more — the view
    // read below now follows it. Being last was never the rule; alignment was.
    // It sat second from 25 Sep to 29 Sep and every binding after treatRes was
    // off by one — see the header note on bioProblem below. Audit item 128.
    //
    // The same function public_stylists filters on, not a copy of its rule: it
    // returns the sentence she reads, so the view and the page explaining the
    // view cannot disagree. '' rather than null because a non-defaulted SQL
    // argument types as required and non-nullable, and '' is the same case to
    // the function.
    supabase.rpc('bio_publish_problem', { p_bio: prov.bio ?? '' }),
    // ⚠⚠ THE VIEW ITSELF, WHICH DECIDES. Added 6 Oct 2026, item 183.
    //
    // Everything else here MIRRORS the listing rule; this READS it. The
    // mirror was correct only while it and the rule agreed, and it failed
    // toward reassurance — a stylist excluded for any reason the dashboard
    // does not model was told she was fine. Same shape as
    // providers.is_verified: a second copy of a rule that drifts, and drifts
    // in the comfortable direction.
    //
    // Reading public_stylists bypasses RLS (it is security_invoker = false),
    // which is harmless here because the only row asked for is her own
    // provider id and the only column taken is its existence.
    supabase.from('public_stylists').select('id').eq('id', prov.id).maybeSingle(),
    // ⚠️ NO LONGER LAST — `availRes` follows it, and the destructuring above
    // names it second from last. Same correction as the view read on 6 Oct:
    // being last was never the rule, alignment was. Audit item 128.
    supabase.rpc('verification_required_to_publish'),
    // ⚠️ LAST, AND THE DESTRUCTURING ABOVE NAMES IT LAST.
    //
    // Everything from today forward, unbounded: the started-slot filter below
    // needs start_time, and the "is there anything at all to book" question
    // has no upper date. `date` is indexed and a stylist's own rows are few.
    supabase.from('availability')
      .select('date, start_time, is_taken').eq('provider_id', prov.id)
      .gte('date', new Date().toISOString().slice(0, 10)),
  ])

  // ⚠️ FAILS CLOSED, and not through the `feeEnabled` helper's habit of
  // swallowing. An unreadable SAFETY flag means the gate is on: `!== false`
  // keeps a null — and an error — on the required side, mirroring the SQL's
  // `coalesce(..., true)`.
  if (verifyPubRes.error) {
    console.warn('[shop] verification_required_to_publish failed, treating as REQUIRED:',
      verifyPubRes.error.message)
  }
  const verifyRequiredToPublish =
    verifyPubRes.error ? true : verifyPubRes.data !== false

  const u = (userRes.data ?? {}) as {
    is_verified?: boolean; is_founding_provider?: boolean; provider_fee_waived?: boolean
    profile_pic_url?: string | null
  }
  const req = reqRes.data as { status: string; notes: string | null } | null

  const locationText = prov.location_text ?? prov.location
  // ⚠️ NULL ON A READ ERROR, AND NOT A ZERO. `availRes.data` is null when the
  // read failed, and `?? []` would then count 0 and tell a stylist with a full
  // diary that nothing is bookable — replacing an over-claim with an
  // under-claim is not a fix. The panel keeps the neutral wording for null; see
  // its own note.
  const openSlotCount = availRes.error
    ? null
    : withoutStartedSlots(
        (availRes.data ?? []) as { date: string; start_time: string; is_taken: boolean | null }[],
        a => ({ date: a.date, startTime: a.start_time }),
      ).filter(a => !a.is_taken).length

  const treatRows = (treatRes.data ?? []) as { category: string | null }[]
  const treatmentCount = treatRows.length
  const categorisedCount = treatRows.filter(r => r.category !== null).length

  // Going live: a name and a categorised treatment. Nothing else, matching
  // 0016. (Until 22 Sep this counted any treatment row, so one with a null
  // category read as enough when the database would refuse it.)
  const publishBlockers: string[] = []
  if (!prov.name?.trim()) publishBlockers.push('a name for your shop')
  if (categorisedCount === 0) publishBlockers.push('at least one treatment')

  // Showing on cavybeauty.com: the bio bar, and only once they are otherwise
  // live — telling someone about the public website while their shop still has
  // no name is answering a question they have not reached yet.
  const websiteBlockers: string[] = []
  // The database's own sentence, not a second opinion about it. On an error it
  // stays silent rather than guessing: telling a stylist she is missing from
  // cavybeauty.com when we could not check is worse than saying nothing, and
  // the view is what actually decides.
  // ⚠️ THE CAST BELOW IS WHAT HID ITEM 128. With the rpc misplaced, bioRes
  // held the verification_requests row, and `as string | null` silenced the
  // exact type error that would have said so. It is still needed — a PostgREST
  // scalar rpc is loosely typed — so the guard is the ORDER, which now matches
  // the destructuring, and the runtime check on the next line.
  const bioRaw = bioRes.error ? null : bioRes.data
  const bioProblem = typeof bioRaw === 'string' && bioRaw.trim() !== '' ? bioRaw : null

  // ⚠⚠ THE VIEW DECIDES, THE SENTENCE EXPLAINS. Item 183.
  //
  // `inPublicView` is whether public_stylists returns her. It is not derived
  // from the blockers below and must never be: the blockers are a model of the
  // rule, and a model that disagrees with the rule disagrees in the
  // reassuring direction.
  //
  // On a read error it stays FALSE. Telling a stylist she is on the public
  // site when the check failed is the exact over-claim this change removes;
  // "we could not confirm" is the safe side of that, and the sentence below
  // is still shown if we have one.
  const inPublicView = !viewRes.error && viewRes.data !== null

  if (!inPublicView && publishBlockers.length === 0 && bioProblem) {
    websiteBlockers.push(bioProblem)
  }

  // One definition of this rule, shared with the model-facing path — see
  // queries/idCheck.ts. It used to live here, which meant a model needing the
  // same three words would have had a second copy of it.
  const { state: idCheck, note: idCheckNote } = deriveIdCheck(u.is_verified, req)

  return {
    providerId: prov.id,
    profilePicUrl: u.profile_pic_url ?? null,
    name: prov.name,
    bio: prov.bio,
    locationText,
    detailsDone: !!prov.name?.trim() && !!locationText?.trim(),
    treatmentCount,
    publishBlockers,
    websiteBlockers,
    inPublicView,
    idCheck,
    idCheckNote,
    isVerified: !!u.is_verified,
    feeSettled,
    feeEnabled,
    verifyRequiredToPublish,
    isFoundingProvider: !!u.is_founding_provider,
    isPublished: !!prov.is_published,
    everPublished: prov.first_published_at !== null,
    openSlotCount,
  }
}

/**
 * Why this shop cannot be published right now, in words a stylist can act on,
 * or null when it can. The one rule behind the web's publish control, used by
 * both the screen and the server action.
 *
 * The same three checks, in the same order, as mobile's Provider Dashboard
 * toggle (provider-dashboard.tsx:739-766): verified, fee settled, a treatment.
 * The first and third are also enforced by the database
 * (enforce_publish_requires_verified; enforce_publish_requires_complete_profile,
 * 0016:227-265), which stays the authority. The fee is enforced by neither the
 * database nor the console (audit item 56), so on both clients this check is
 * the only one.
 */
export function publishRefusal(setup: StylistSetup): string | null {
  if (!setup.providerId) return 'Only a stylist account has a shop to publish.'
  // ⚠⚠ ASKED ONLY WHILE ANYONE IS ASKING. `verification_required_to_publish`
  // is false, so the ID check refuses nobody — and the database agrees:
  // `enforce_publish_requires_verified` reads the same function and lets an
  // unverified shop through. Leaving this unconditional would have made the
  // WEB the only thing still refusing, with a sentence naming a gate that
  // would have accepted her.
  //
  // ⚠️ NOT DELETED. The two sentences below are exactly what should be said
  // the moment the flag comes back, including the pending case, which is the
  // one that reads as reassurance rather than as a refusal.
  if (setup.verifyRequiredToPublish && !setup.isVerified) {
    return setup.idCheck === 'pending'
      ? 'Your ID check hasn’t been approved yet. Your shop goes live by itself as soon as it is.'
      : 'Your shop can go live once your ID check has passed.'
  }
  // ⚠️ UNREACHABLE WHILE THE FEE IS OFF, AND KEPT ANYWAY. feeSettled comes
  // from provider_fee_settled, which short-circuits to true when
  // provider_fee_enabled is false — so this branch cannot fire today. It stays
  // because deleting it would silently remove the publish gate if the fee is
  // ever switched back on, and the price is no longer written into the string
  // for the same reason: it lives in settings.verification_price_pence.
  if (!setup.feeSettled) return 'The one-off stylist fee needs settling first. You can do it on the ID check page.'
  if (setup.publishBlockers.length > 0) {
    return `Your shop still needs ${setup.publishBlockers.join(' and ')} before models can see it.`
  }
  return null
}

/* ── the editor ────────────────────────────────────────────────────────── */

/** Everything /shop needs to render its two forms. Null for a non-stylist. */
export async function getShopEditorData(
  supabase: SupabaseClient,
  userId: string,
): Promise<ShopEditorData | null> {
  const { data: provRow } = await supabase
    .from('providers')
    .select('id, name, bio, location_text, location')
    .eq('user_id', userId)
    .maybeSingle()

  const prov = provRow as {
    id: string; name: string | null; bio: string | null
    location_text: string | null; location: string | null
  } | null
  if (!prov) return null

  const [mineRes, allRes, meRes] = await Promise.all([
    supabase.from('provider_treatments').select('category').eq('provider_id', prov.id),
    supabase.from('treatment_categories')
      .select('name, sort_order').eq('is_active', true).order('sort_order'),
    supabase.from('users').select('postcode').eq('id', userId).maybeSingle(),
  ])

  const allCategories = ((allRes.data ?? []) as { name: string }[]).map(c => c.name)

  // Map what this provider has onto the CANONICAL names, case-insensitively.
  // Returning the stored spelling instead is what made the "Spray tan" chip
  // unlightable for a provider holding "Spray Tan" — see categoryKey.
  //
  // A stored category matching no active category is dropped rather than
  // returned: there is no chip that could represent it, so including it would
  // put a value in the form that the user cannot see or remove, which is the
  // exact bug this is fixing.
  const canonical = new Map(allCategories.map(n => [categoryKey(n), n]))
  const selected = [...new Set(
    ((mineRes.data ?? []) as { category: string | null }[])
      .map(t => (t.category ? canonical.get(categoryKey(t.category)) : null))
      .filter((c): c is string => !!c),
  )]

  return {
    providerId: prov.id,
    name: prov.name ?? '',
    bio: prov.bio ?? '',
    locationText: prov.location_text ?? prov.location ?? '',
    postcode: (meRes.data as { postcode: string | null } | null)?.postcode ?? null,
    selected,
    allCategories,
  }
}
