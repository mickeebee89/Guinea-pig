'use server'

import { revalidatePath } from 'next/cache'
import { createSupabaseServerClient, requireUser } from '@/lib/supabase-server'
import { categoryKey, getStylistSetup, publishRefusal } from '@/lib/queries/shop'
import { SUPPORT_EMAIL } from '@/lib/site'
import { logEvent } from '@/lib/events'

/**
 * Writes for the stylist's own shop.
 *
 * The provider id is resolved from the SESSION in every action here, never
 * taken from the client. RLS would refuse a forged one, but the server should
 * not be asking the question in the first place — see availability/actions.ts.
 */

const LIMITS = { name: 80, bio: 500, location: 120 } as const

type Result = { ok: true } | { ok: false; error: string }

async function ownProviderId(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, userId: string) {
  const { data } = await supabase
    .from('providers').select('id').eq('user_id', userId).maybeSingle()
  return (data as { id: string } | null)?.id ?? null
}

/* ── shop details ──────────────────────────────────────────────────────── */

/**
 * The database's sentence about why this bio would keep a shop off
 * cavybeauty.com, or null when nothing would. Audit item 183.
 *
 * ── WHY THIS EXISTS ──
 * The bio field called itself "(optional)" and named no rule. A stylist wrote
 * one, published, cleared her name and treatments, and only THEN met a
 * dashboard panel explaining that the optional field had a 40-character
 * minimum and three "does this read as a description" tests. Measured 6 Oct
 * 2026: one of three published stylists was off the public site for exactly
 * that, with a 12-character bio. The notice was a consolation rather than a
 * guide. This is the guide.
 *
 * ⚠⚠ IT RETURNS THE DATABASE'S OWN SENTENCE AND THE CLIENT SHOWS IT VERBATIM.
 * Do not rephrase it, however much tidier a client-side wording looks.
 * `public_stylists` filters on this same rule, so a second copy of the words
 * is a second copy of the rule, and it drifts the first time 0060's tests
 * change — the mirror defect item 183 exists to remove, not one to
 * reintroduce a layer down.
 *
 * ⚠️ ADVISORY ONLY — THIS MUST NEVER BLOCK A SAVE. The bio genuinely IS
 * optional for publishing: a thin-bio stylist is bookable inside Cavy today.
 * Refusing it here would quietly become "publication requires what listing
 * requires", which was considered and rejected because it trades a visibility
 * gap for a revenue gap.
 *
 * On any error it returns null. Saying nothing beats inventing a rule.
 */
export async function bioWebsiteProblem(bio: string): Promise<{ sentence: string | null }> {
  const supabase = await createSupabaseServerClient()
  await requireUser()
  const { data, error } = await supabase.rpc('bio_publish_problem', { p_bio: bio })
  if (error) return { sentence: null }
  return { sentence: typeof data === 'string' && data.trim() !== '' ? data : null }
}

export async function saveShopDetails(input: {
  name: string; bio: string; locationText: string
}): Promise<Result> {
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()

  const providerId = await ownProviderId(supabase, user.id)
  if (!providerId) return { ok: false, error: 'Only a stylist account has a shop to edit.' }

  const name = input.name.trim()
  const bio = input.bio.trim()
  const locationText = input.locationText.trim()

  if (!name) return { ok: false, error: 'Models need a name to find you by.' }
  if (!locationText) return { ok: false, error: 'Add the area you work in — it’s how models find you.' }
  if (name.length > LIMITS.name) return { ok: false, error: `Your name is too long (max ${LIMITS.name} characters).` }
  if (locationText.length > LIMITS.location) return { ok: false, error: `That area is too long (max ${LIMITS.location} characters).` }
  if (bio.length > LIMITS.bio) return { ok: false, error: `Your bio is too long (max ${LIMITS.bio} characters).` }

  // location_text only. `location` is the dead legacy column — browse still
  // READS it so nobody who filled it in years ago becomes unfindable, but
  // writing both would keep it alive forever and guarantee they disagree.
  const { error } = await supabase
    .from('providers')
    .update({ name, bio, location_text: locationText })
    .eq('id', providerId)

  if (error) {
    console.error('[shop] details save failed', error)
    return { ok: false, error: 'That didn’t save. Your shop is unchanged.' }
  }

  revalidatePath('/shop')
  revalidatePath('/dashboard')
  return { ok: true }
}

/* ── treatments ────────────────────────────────────────────────────────── */

/** A treatment that could not be removed, and the booking holding it. */
export interface BlockedTreatment {
  category: string
  /** Which booking, in the app's own voice. Never just "a booking". */
  detail: string
}

export type TreatmentsResult =
  | { ok: true; added: number; removed: number; blocked: BlockedTreatment[] }
  | { ok: false; error: string }

/**
 * Turn a refused removal into something the stylist can act on.
 *
 * Migration 0013 raises 23503 when a pending or accepted session still uses the
 * treatment. It deliberately does NOT carry the user-facing wording — the
 * message it raises is for logs. This looks up which booking is holding it so
 * the stylist is told what is refused AND what happens next, rather than half
 * of that.
 *
 * The lookup mirrors 0013's predicate. If the two ever drift, the delete is
 * still correctly refused and only the wording gets vaguer — which is why the
 * fallback below is a complete sentence rather than a placeholder.
 */
async function describeBlocker(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  treatmentId: string,
  category: string,
): Promise<BlockedTreatment> {
  const vague = `You can remove ${category} once the booking using it is done or cancelled.`

  // Mirrors 0015's predicate, date filter included. Without the date the
  // message would name a booking from three weeks ago as the reason, while the
  // guard was actually holding on a different one next Tuesday.
  const { data } = await supabase
    .from('sessions')
    .select('date, start_time, status')
    .eq('treatment_id', treatmentId)
    .in('status', ['pending', 'accepted'])
    .gte('date', new Date().toISOString().slice(0, 10))
    .order('date').order('start_time')
    .limit(1)
    .maybeSingle()

  const s = data as { date: string; start_time: string | null; status: string } | null
  if (!s) return { category, detail: vague }

  const when = new Date(s.date + 'T00:00:00').toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long',
  })
  const at = s.start_time ? ` at ${s.start_time.slice(0, 5)}` : ''
  const kind = s.status === 'pending' ? 'an application for' : 'a booking on'

  return {
    category,
    detail:
      `There’s ${kind} ${when}${at} using ${category}. ` +
      `It’ll come off your list on its own once that day has passed — ` +
      `you don’t need to do anything.`,
  }
}

/**
 * Set which treatments this shop offers.
 *
 * ── A DIFF, NOT A REPLACE. THIS IS THE WHOLE POINT. ───────────────────────
 * mobile/src/app/(app)/edit-shop.tsx:115 deletes every provider_treatments row
 * and re-inserts the selection, which mints new uuids each save. Those uuids
 * are not private to this table: `availability.active_treatments` is a uuid[]
 * of them and `sessions.treatment_id` points at one. So on mobile, re-saving
 * Edit Shop silently detaches every slot's treatment list and leaves existing
 * bookings pointing at rows that no longer exist — the stylist changed nothing
 * and their week emptied out.
 *
 * Here, a category that is still selected keeps its row and therefore its id.
 * Only genuine additions are inserted and only genuine removals are deleted.
 *
 * Removals go one at a time so a refusal can name the treatment. A row that a
 * booking still references may be undeletable, and "couldn't save" would leave
 * the stylist retrying forever without knowing which chip is the problem.
 *
 * A genuine removal still leaves that id sitting in any slot that referenced
 * it. Stripping it is NOT done here on purpose — three writers can delete these
 * rows (this action, mobile Edit Shop, an admin) and a rule copied into three
 * clients is one client away from being wrong again. It belongs to the data:
 * supabase/migrations/0012 does it in an `after delete` trigger. Until that is
 * applied, removals here leave dangling ids the same way mobile does — just far
 * fewer of them. `node scripts/migration-status.mjs` reports it PENDING.
 */
export async function saveTreatments(categories: string[]): Promise<TreatmentsResult> {
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()

  const providerId = await ownProviderId(supabase, user.id)
  if (!providerId) return { ok: false, error: 'Only a stylist account has a shop to edit.' }

  const wanted = [...new Set(categories.map(c => c.trim()).filter(Boolean))]
  if (wanted.length === 0) {
    return { ok: false, error: 'Pick at least one treatment. Models need to know what you offer.' }
  }

  // Validate against the real category list rather than trusting the form. A
  // free-typed category would end up in browse's filter list and in the public
  // views, where nothing else would ever produce it.
  const { data: catRows, error: catErr } = await supabase
    .from('treatment_categories').select('name').eq('is_active', true)
  if (catErr) {
    console.error('[shop] category list failed', catErr)
    return { ok: false, error: 'We couldn’t check the treatment list just now. Nothing has changed.' }
  }
  // Case-insensitive, and the CANONICAL spelling is what gets written. See
  // categoryKey: provider_treatments.category is free text that does not
  // reliably match treatment_categories.name, and comparing exactly is what
  // made a "Spray Tan" row unremovable behind a "Spray tan" chip.
  const canonical = new Map(
    ((catRows ?? []) as { name: string }[]).map(c => [categoryKey(c.name), c.name]),
  )
  const unknown = wanted.filter(c => !canonical.has(categoryKey(c)))
  if (unknown.length > 0) {
    return { ok: false, error: `We don’t offer ${unknown[0]} as a category. Reload the page and try again.` }
  }
  const wantedCanonical = [...new Set(wanted.map(c => canonical.get(categoryKey(c))!))]

  const { data: existingRows, error: readErr } = await supabase
    .from('provider_treatments').select('id, category').eq('provider_id', providerId)
  if (readErr) {
    console.error('[shop] treatments read failed', readErr)
    return { ok: false, error: 'We couldn’t read your current treatments. Nothing has changed.' }
  }
  const existing = (existingRows ?? []) as { id: string; category: string | null }[]

  // The diff runs on the case-insensitive key too, or a provider holding
  // "Spray Tan" who ticks "Spray tan" would get a second row inserted beside
  // the first rather than keeping the one they have — the duplicate-row failure
  // this action was written to avoid, arriving through the back door.
  const have = new Set(
    existing.map(r => r.category).filter((c): c is string => !!c).map(categoryKey),
  )
  const wantedKeys = new Set(wantedCanonical.map(categoryKey))
  const toAdd = wantedCanonical.filter(c => !have.has(categoryKey(c)))
  const toRemove = existing.filter(r => !r.category || !wantedKeys.has(categoryKey(r.category)))

  if (toAdd.length > 0) {
    // name and category both carry the label, matching what mobile writes and
    // what browse/dashboard read back (`name ?? category`).
    const { error } = await supabase.from('provider_treatments').insert(
      toAdd.map(cat => ({ provider_id: providerId, name: cat, category: cat })),
    )
    if (error) {
      console.error('[shop] treatments insert failed', error)
      return { ok: false, error: 'We couldn’t add those treatments. Nothing has changed.' }
    }
  }

  const blocked: BlockedTreatment[] = []
  let removed = 0
  for (const row of toRemove) {
    const { error } = await supabase
      .from('provider_treatments').delete().eq('id', row.id).eq('provider_id', providerId)
    if (!error) { removed++; continue }

    console.error('[shop] treatment delete failed', row.id, error)
    const category = row.category ?? 'That treatment'
    blocked.push(
      // 23503 is 0013 refusing because a live booking holds it — expected, and
      // explainable. Anything else is a genuine fault and must not be dressed
      // up as one: saying "a booking is using it" when the real cause was a
      // permission error sends the stylist to wait for something that will
      // never happen.
      error.code === '23503'
        ? await describeBlocker(supabase, row.id, category)
        : { category, detail: `We couldn’t remove ${category} just now. Try again in a moment.` },
    )
  }

  revalidatePath('/shop')
  revalidatePath('/dashboard')
  revalidatePath('/availability')
  return { ok: true, added: toAdd.length, removed, blocked }
}

/* ── publish / hide ────────────────────────────────────────────────────── */

export type VisibilityResult = { ok: true; published: boolean } | { ok: false; error: string }

/**
 * Publish or hide the stylist's own shop.
 *
 * ── THE SAME WRITE AS MOBILE ──────────────────────────────────────────────
 * Mobile's Provider Dashboard toggle writes the table directly as the signed-in
 * owner: `providers.update({ is_published }).eq('id', …)`
 * (provider-dashboard.tsx:772-775). This is that write, made with the stylist's
 * own session client, so RLS and every trigger apply exactly as they do there:
 * "providers can update own row", the RESTRICTIVE providers_not_suspended, and
 * the two publish guards. It opens nothing new: anyone signed in can already
 * send this update straight to PostgREST with the public key. The fee is
 * checked here by publishRefusal, the same as mobile checks it in the app,
 * because nothing in the database checks it (audit item 56).
 *
 * ── first_published_at ─ NO LONGER WRITTEN HERE, AND WHY IT STILL MATTERS ──
 * ⚠️ 0088 REVOKED THIS CLIENT'S PRIVILEGE ON first_published_at and moved the
 * stamp into `tg_provider_stamp_first_published`, a BEFORE UPDATE trigger that
 * fills it ONLY when the caller does not name it. Naming it here now returns
 * 42501. The reasoning below is unchanged and is why that trigger exists — it
 * describes a rule this file used to enforce and the database now does.
 * Auto-publish, `trg_provider_maybe_publish` (0016:313-316), fires AFTER UPDATE
 * `when (new.is_published is not true and new.first_published_at is null)`.
 * With the date set, hiding sticks. With it null, hiding a publishable,
 * verified shop is undone by the same statement's trigger. So a hide writes
 * `first_published_at` in the same UPDATE when it is null. The WHEN clause
 * reads the new row, so the trigger never fires. The value is now(), meaning
 * "live no later than this", the same stamp 0016:211-214 gave every shop that
 * was live when it shipped. A publish stamps it too, as the admin approval does
 * (0039:605-606), so a later hide sticks either way. Mobile does NEITHER, so
 * its toggle has the gap this closes (audit item 66).
 *
 * The row is read back afterwards, not taken from RETURNING. RETURNING shows the
 * statement's own row, before any AFTER trigger changes it.
 */
export async function setShopPublished(publish: boolean): Promise<VisibilityResult> {
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()

  // The suspension is read alongside the setup, not after a failed write: a
  // suspended owner's UPDATE is filtered to zero rows by the RESTRICTIVE
  // providers_not_suspended, with no error, so the write alone cannot say why
  // (item 66, nahitih259 on 22 Sep). One extra request, made in parallel, and
  // only by this action. my_suspension() returns the caller's own ACTIVE
  // suspension and nothing about anyone else (suspension-enforcement.sql:73-88).
  const [setup, suspension] = await Promise.all([
    getStylistSetup(supabase, user.id),
    supabase.rpc('my_suspension'),
  ])
  const providerId = setup.providerId
  if (!providerId) return { ok: false, error: 'Only a stylist account has a shop to publish.' }
  if (setup.isPublished === publish) return { ok: true, published: publish }

  // An RPC error is not treated as "not suspended" OR as suspended: the write
  // below goes ahead, and the database still decides.
  const active = (suspension.data as { banned: boolean; suspended_until: string | null }[] | null)?.[0]
  if (active) {
    const until = active.suspended_until
      ? new Date(active.suspended_until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
      : null
    return {
      ok: false,
      error: active.banned || !until
        ? `Your account has been banned, so your shop can’t be changed. If you think this is a mistake, email ${SUPPORT_EMAIL}.`
        : `Your account is suspended until ${until}, so your shop can’t be changed until then. If you think this is a mistake, email ${SUPPORT_EMAIL}.`,
    }
  }

  if (publish) {
    const refusal = publishRefusal(setup)
    if (refusal) return { ok: false, error: refusal }
  }

  const { data, error } = await supabase
    .from('providers')
    .update({ is_published: publish })
    .eq('id', providerId)
    .select('id')
    .maybeSingle()

  if (error) {
    console.error('[shop] visibility change failed', { code: error.code, message: error.message })
    // 23514 is 0016's complete-profile guard. The verified guard raises with no
    // code of its own, so it is matched on its message. Either means the
    // checks above went stale between the read and the write.
    if (error.code === '23514') {
      return { ok: false, error: 'Your shop still needs a name and at least one treatment before models can see it.' }
    }
    // ⚠️ UNREACHABLE WHILE verification_required_to_publish IS FALSE, AND
    // KEPT ANYWAY — same reasoning as publishRefusal's matching branch.
    // `enforce_publish_requires_verified` reads that flag, so it cannot raise
    // this today. It is an error-mapping arm, not copy anybody is shown: it
    // only ever renders if the database refuses, which means the flag is on.
    if (/not verified/i.test(error.message)) {
      return { ok: false, error: 'Your shop can go live once your ID check has passed.' }
    }
    return { ok: false, error: 'That didn’t work. Your shop is unchanged. Try again in a moment.' }
  }

  // No row back and no error is RLS filtering the update out. Of the policies
  // above, only a suspension does that to an owner, and that was checked
  // above; reaching here means something else did it, so this stays general.
  if (!data) {
    return { ok: false, error: `Your shop couldn’t be changed from this account. Email ${SUPPORT_EMAIL} and we’ll look into it.` }
  }

  const { data: after } = await supabase
    .from('providers').select('is_published').eq('id', providerId).maybeSingle()
  const nowPublished = !!(after as { is_published: boolean | null } | null)?.is_published

  // Which way it went, nothing about whose shop it is. Unpublishing is as
  // worth knowing as publishing: a shop going dark is the quietest way to
  // lose supply, and 12 Dec 2026 is the day that stopped being hypothetical.
  await logEvent('shop_visibility', { published: nowPublished })

  revalidatePath('/shop')
  revalidatePath('/dashboard')
  revalidatePath('/browse')
  revalidatePath(`/stylist/${providerId}`)
  // The public pages are ISR (900s and 3600s). Revalidate them so the change
  // shows on the next request rather than up to an hour later, whichever way
  // it went: a publish needs it as much as a hide.
  //
  // ⚠️ THE ROUTE GROUP IS PART OF THE PATTERN. Next tags a page by its route
  // FILE path, group included (next/dist/server/lib/implicit-tags.js), so the
  // six treatment pages carry `_N_T_/(public)/[treatment]/page`. Until 22 Sep
  // this said '/[treatment]', which matches no tag: nothing was purged and the
  // pages waited out their 900s (item 66). '/' needs no group — it matches the
  // home page's pathname tag.
  revalidatePath('/')
  revalidatePath('/(public)/[treatment]', 'page')

  if (nowPublished !== publish) {
    console.error('[shop] visibility did not stick', { wanted: publish, got: nowPublished })
    return { ok: false, error: `That didn’t stick, and your shop is still ${nowPublished ? 'live' : 'hidden'}. Email ${SUPPORT_EMAIL} and we’ll look into it.` }
  }
  return { ok: true, published: nowPublished }
}
