'use server'

import { revalidatePath } from 'next/cache'
import { createSupabaseServerClient, requireUser } from '@/lib/supabase-server'
import {
  allRequiredTicked, readConsentFields, reReadConsentDocument, toAcceptedConsent,
} from '@/lib/queries/consent'
import { getGateState } from '@/lib/verification'
import { getBlockedIds } from '@/lib/blocks'
import { BOOKINGS_PATH } from '@/lib/routes'
import type { Database } from '@/lib/database.types'
import { logEvent } from '@/lib/events'

/**
 * Sending an application, from the web. Audit item 83.
 *
 * ── ONE TRANSACTION, AND IT IS NOT OURS ───────────────────────────────────
 * create_session_with_consent writes the booking and its consent row together
 * or writes neither (0001/0009). Nothing here may split that: no "create the
 * booking then record consent", ever.
 *
 * ── WHAT THIS SERVER ACTION DOES NOT TRUST ────────────────────────────────
 * Everything in the form came from a browser, so:
 *   * the CONSENT is re-read by id and its hash compared with the one the page
 *     says it showed. A mismatch means the text moved under the reader, and
 *     the application is refused rather than recorded against wording she
 *     never saw. **The record is then built from that re-read row, never from
 *     the browser** — the only thing the browser decides is which boxes were
 *     ticked (item 84b);
 *   * the PRICE is not accepted from the form at all. The booking's price is
 *     snapshotted from the slot by a database trigger (0052);
 *   * the MEMBERSHIP and ID CHECK are re-checked here, and again by the
 *     database (0049). This layer exists to give a sentence instead of a
 *     row-security error;
 *   * the SLOT and TREATMENT are ids; the database decides whether they are
 *     real, belong together, and are still free.
 */

/**
 * ⚠️ EVERY REFUSAL CARRIES A CODE, AND IT IS NOT DECORATION.
 *
 * On 23 Sep a submit was reported as "refused, saying the terms weren't
 * ticked" — and that sentence could have come from three different places:
 * this action's missing-fields branch, its all-agreed branch, or the wizard's
 * own grey note when it holds no consent. They read almost identically to a
 * person, so the report could not be acted on.
 *
 * The code names the layer. `consentRelated` is what decides whether the
 * client may throw her ticks away, which it used to do on every refusal —
 * including a slot race, which has nothing to do with consent and made every
 * failure look like a consent failure.
 */
export type ApplyRefusalCode =
  | 'fields_missing'      // the form arrived incomplete
  | 'gate_membership'     // 0049's rule, checked here for a legible message
  | 'gate_idcheck'
  | 'consent_missing'     // no consent fields in the form at all
  | 'consent_unreadable'  // the document could not be re-read at submit
  | 'consent_malformed'   // the document itself is not usable as a record
  | 'consent_moved'       // the document changed under the reader
  | 'consent_unticked'    // an acknowledgement came back not agreed
  | 'blocked'             // the two have blocked each other, either direction
  | 'slot_taken'
  | 'gate_database'       // CV003: the database refused, not us
  | 'rpc_failed'

export type ApplyResult =
  | { ok: true; sessionId: string }
  | { ok: false; error: string; code: ApplyRefusalCode; refresh?: boolean }

/**
 * create_session_with_consent, with the ONE argument the generated types get
 * wrong. Audit item 84.
 *
 * -- WHY A WRAPPER AND NOT A CAST AT THE CALL SITE -------------------------
 * `p_note` is `text` and accepts NULL. Mobile has sent null since the function
 * was written, and a booking with no note stores NULL — not an empty string.
 *
 * **The generator cannot express that.** `supabase gen types` marks every
 * argument without a SQL default as required AND non-nullable; parameter
 * nullability is not something it reads out of pg_proc. So `p_note: string` is
 * the generator's limit, not the function's, and it is the only argument of
 * the sixteen affected.
 *
 * Declaring it here, once, keeps the call site below fully checked on its
 * other fifteen arguments against the live signature — which is the whole
 * point of turning the types on. Making the types happy by sending `''`
 * instead would have been a one-character change and would have silently
 * altered what is stored in every note-less booking.
 *
 * Used by exactly one call site. If a second appears, that is the moment to
 * ask whether the generator has learned to do this properly.
 */
type CreateSessionArgs =
  Omit<Database['public']['Functions']['create_session_with_consent']['Args'], 'p_note'>
  & { p_note: string | null }

function createSessionWithConsent(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  args: CreateSessionArgs,
) {
  // The single place the generator's limit is overridden, and the only
  // assertion in this file. It widens nothing: `args` has already been checked
  // against CreateSessionArgs above, which is the true signature.
  return supabase.rpc('create_session_with_consent', args as CreateSessionArgs & { p_note: string })
}

export async function submitApplication(form: FormData): Promise<ApplyResult> {
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()

  const providerId = String(form.get('provider_id') ?? '')
  const availabilityId = String(form.get('availability_id') ?? '')
  const treatmentId = String(form.get('treatment_id') ?? '')
  const date = String(form.get('date') ?? '')
  const startTime = String(form.get('start_time') ?? '')
  const endTime = String(form.get('end_time') ?? '')
  const note = String(form.get('note') ?? '').trim().slice(0, 300)
  const photoPaths = String(form.get('photo_paths') ?? '')
    .split(',').map(s => s.trim()).filter(Boolean)

  if (!providerId || !availabilityId || !treatmentId || !date || !startTime || !endTime) {
    return { ok: false, error: 'Something was missing from your application. Start again from the slot.', code: 'fields_missing', refresh: true }
  }

  // ── ⚠️ THE GATES, REORDERED 6 Nov 2026: ID CHECK, CONSENT, MEMBERSHIP ──
  //
  // It was membership, then ID check, both here, both before the block test.
  // apply/page.tsx now shows them in the new order and THIS MUST AGREE: a
  // reordered page with an unreordered action is a hole, and the action is the
  // thing that protects it — the page decides what she is shown, this decides
  // what is accepted.
  //
  // ⚠️ NOTHING IS REMOVED OR WEAKENED. Still one getGateState call answering
  // both halves, still both tested, still re-checked by the database either way
  // (0049 / CV003, which wants both and does not care which came first). Only
  // which refusal she meets first has changed.
  //
  // ⚠️ BLOCKED NOW COMES BEFORE BOTH, which closes a disagreement that was
  // already here: apply/page.tsx has always tested blocked FIRST ("before the
  // gates, because it is not a thing she can fix by paying") while this ran the
  // gates first. Someone a stylist had blocked was told to go and pay.
  //
  // ── ⚠️⚠️ BOTH GATES ARE SWITCHED OFF, AND THIS CODE DID NOT CHANGE ───
  // `subscription_enabled` and `verification_required_to_apply` are false, so
  // `gate.verified` and `gate.subscribed` are both true and neither refusal
  // below can fire. That is the correct amount of change for a server action:
  // the flags are read in ONE place (lib/verification.ts) and every caller
  // inherits the answer, so the page and this action cannot drift apart.
  //
  // ⚠⚠ THE REFUSALS ARE NOT DELETED, AND DELETING THEM WOULD BE THE REAL
  // DANGER. This is the layer that decides what is ACCEPTED, not what is shown.
  // If a flag is switched back on, the gate has to be enforced here from that
  // moment — and the database agrees independently either way
  // (tg_session_apply_gate reads the same two functions, 0049 / CV003), so a
  // hole here would be caught as a row-security error instead of a sentence.
  // The BLOCK and CONSENT checks are untouched and gate nothing on a flag:
  // neither has one, and consent still fails closed.

  // ── Blocked, either direction ────────────────────────────────────────────
  //
  // ⚠️ ASKED, NOT INFERRED FROM AN ERROR. `sessions_insert_not_blocked` is a
  // RESTRICTIVE policy, and a RESTRICTIVE failure arrives as 42501 — the same
  // code as every other row-security refusal, including 0049's apply gate. So
  // reading "blocked" out of the error would be a guess, and would put those
  // words in front of someone whose membership had simply lapsed.
  //
  // getBlockedIds returns the pair in BOTH directions, which is the product's
  // definition of a block (CLAUDE.md: mutual block = either direction), and it
  // is the same helper the lists use.
  const { data: provUser } = await supabase
    .from('providers').select('user_id').eq('id', providerId).maybeSingle()
  const stylistUserId = (provUser as { user_id: string | null } | null)?.user_id
  if (stylistUserId) {
    const blocked = await getBlockedIds(supabase, user.id).catch(() => new Set<string>())
    if (blocked.has(stylistUserId)) {
      // ⚠️ IT MUST NOT SAY WHO BLOCKED WHOM. Telling her they blocked her hands
      // one member a fact about another's safety decision, and "you blocked
      // them" would be wrong half the time. The site already words this exactly
      // once, on the stylist profile, and this matches it deliberately.
      return {
        ok: false,
        error: 'You can’t apply to this stylist. You’ve blocked them, or they’ve blocked you — either way you can’t book with each other. You can undo a block you made in Settings.',
        code: 'blocked',
      }
    }
  }

  // ⚠️ Read once, tested twice — `verified` here, `subscribed` after the
  // consent work. hasActiveSubscription can call Stripe, so asking after the
  // block test means we do not ask it on behalf of someone who was never
  // getting through.
  const gate = await getGateState(supabase, user.id)
  if (!gate.verified) {
    return { ok: false, error: 'Your ID check isn’t done yet, so this can’t be sent.', code: 'gate_idcheck', refresh: true }
  }

  // ── The consent, BUILT FROM THE DOCUMENT ─────────────────────────
  //
  // ⚠️ THE BROWSER SENDS THREE THINGS AND NONE OF THEM IS WORDING (item 84b).
  //
  // Which document, the hash it was shown under, and which boxes were ticked.
  // The version, the text of every acknowledgement and the agreed flags are
  // all rebuilt here from the row that was just re-read and hash-checked.
  //
  // Until 23 Sep 2026 the browser posted the whole record as JSON and it was
  // stored as sent. `session_consents` is kept for six years (0006) and its
  // acknowledgements are the copy a person actually reads — the hash pins the
  // document, but nobody reads a hash. So the wording in the evidence was the
  // one part of it that had never been anywhere near the database.
  const ticks = readConsentFields(form)
  if (!ticks) {
    console.error('[apply] consent fields missing from the form')
    return { ok: false, error: 'We didn’t receive your agreement to the terms. Please tick them again.', code: 'consent_missing', refresh: true }
  }

  const reread = await reReadConsentDocument(supabase, ticks.consent_document_id, ticks.content_hash)
  if (!reread.ok && reread.reason === 'moved') {
    // Not an error on her part: the wording changed while she was reading it.
    return {
      ok: false,
      error: 'The terms were updated while you were reading them. We’ve loaded the new version — please read it and tick again.',
      code: 'consent_moved',
      refresh: true,
    }
  }
  if (!reread.ok) {
    // The document could not be read back at all. Nothing she can fix by
    // re-ticking, so it must not be worded as though it were.
    return {
      ok: false,
      error: 'We couldn’t check the terms you agreed to, so your application wasn’t sent. Nothing has been saved — please try again shortly.',
      code: 'consent_unreadable',
      refresh: true,
    }
  }
  const doc = reread.doc

  // Every tickable item in the DOCUMENT must be in her set. Asked of the
  // document, not of the array she sent, so a caller cannot satisfy it by
  // sending fewer items than the document has.
  if (!allRequiredTicked(doc, ticks.ticked_keys)) {
    // ⚠️ Logged with the KEYS, not just a count. "6 of 9 agreed" does not say
    // which, and the difference between "she missed one" and "we sent one
    // wrong" is the whole diagnosis. Keys and booleans only — the wording is
    // in the document, and this is a server log.
    console.error('[apply] not every required box is ticked', {
      required: doc.acknowledgements.filter(a => a.requires_tick).map(a => a.key),
      ticked: ticks.ticked_keys,
    })
    return {
      ok: false,
      error: 'Please tick every box before sending your application.',
      code: 'consent_unticked',
    }
  }

  const accepted = toAcceptedConsent(doc, ticks.ticked_keys)

  // A canary on the DOCUMENT now, not on the browser: this used to be the
  // guard that stopped `payload.consent_version ?? null` writing a consent
  // with no version at all. The version comes from the row, so failing here
  // means the row is not fit to be recorded against — which is our problem,
  // and is worded as such.
  if (!Number.isInteger(accepted.consent_version) || accepted.consent_version < 1) {
    console.error('[apply] the consent document has no usable version', {
      id: doc.id, version: doc.version,
    })
    return {
      ok: false,
      error: 'We couldn’t record your agreement to the terms, so your application wasn’t sent. Nothing has been saved — please try again shortly.',
      code: 'consent_malformed',
      refresh: true,
    }
  }

  // ⚠️ MEMBERSHIP LAST, matching the page. The last refusal she can meet, and
  // the only one she meets at all once everything else is done.
  if (!gate.subscribed) {
    return { ok: false, error: 'Your membership isn’t active, so this can’t be sent yet.', code: 'gate_membership', refresh: true }
  }

  // ── The booking ──────────────────────────────────────────────────────────
  // scheduled_at and duration_minutes are NOT NULL with no default, and are
  // derived here rather than trusted from the form: they must agree with the
  // date and times the slot actually holds.
  const scheduledAt = new Date(`${date}T${startTime}:00`).toISOString()
  const [sh, sm] = startTime.split(':').map(Number)
  const [eh, em] = endTime.split(':').map(Number)
  const durationMinutes = Math.max(15, (eh * 60 + em) - (sh * 60 + sm))

  const { data, error } = await createSessionWithConsent(supabase, {
    p_provider_id: providerId,
    p_availability_id: availabilityId,
    p_date: date,
    p_start_time: startTime,
    p_end_time: endTime,
    p_scheduled_at: scheduledAt,
    p_duration_minutes: durationMinutes,
    p_treatment_id: treatmentId,
    p_location_type: 'provider',
    p_note: note || null,
    p_photo_urls: photoPaths,
    p_consent_document_id: accepted.consent_document_id,
    p_consent_version: accepted.consent_version,
    // The document's OWN hash, from the row — not the one the browser sent.
    // They were just compared and are equal, and taking it from the row is
    // what keeps that true if this code is ever reordered.
    p_content_hash: accepted.content_hash,
    p_acknowledgements: accepted.acknowledgements,
    // ⚠️ FIFTEEN ARGUMENTS, MATCHING MOBILE EXACTLY. Do not add to this list
    // without reading the live signature first.
    //
    // This call originally also sent p_category_id and p_device_info, because
    // migration 0009's baseline records them as defaulted parameters. Every
    // application from the web failed with PostgREST's PGRST202 — "could not
    // find the function … in the schema cache" — which is what PostgREST says
    // when NO overload matches the named arguments it was given. It lists what
    // was SENT, not what exists, so it names no culprit; it only proves the
    // set was wrong.
    //
    // ⚠️ THE LIVE SIGNATURE WAS THEN READ, AND IT SETTLES IT (23 Sep 2026,
    // one overload, security invoker):
    //
    //   …, p_acknowledgements jsonb, p_category_id uuid DEFAULT NULL
    //
    // SIXTEEN arguments. p_category_id exists and defaults, so omitting it is
    // fine. **p_device_info DOES NOT EXIST**: migration 0010 dropped it, and
    // the column behind it, on 9 Aug 2026 — deliberately, with five reasons
    // recorded in that file.
    //
    // ⚠️ The seventeen-argument version lives in migration 0009, which is
    // marked SUPERSEDED BY 0010 on its first line and says, in its header,
    // DO NOT RUN THIS FILE — IT WAS NEVER APPLIED. This call was written from
    // that file's middle, past the header. The signature it records is the
    // function as it was BEFORE 0010, kept only so 0010's reasoning has
    // something to refer to.
    //
    // These fifteen are every argument this function takes bar one optional.
  })

  if (error) {
    console.error('[apply] create_session_with_consent failed', { code: error.code, message: error.message })
    // CV003 is 0049's apply gate, and its message is written for the member.
    if (error.code === 'CV003') return { ok: false, error: error.message, code: 'gate_database', refresh: true }
    // 23505 is the booking guard: somebody took this slot first.
    if (error.code === '23505') {
      return { ok: false, error: 'That slot has just been taken. Pick another time.', code: 'slot_taken', refresh: true }
    }
    return {
      ok: false,
      // The database's own message is not shown: it can name columns and
      // constraints. The log above has it in full.
      error: 'We couldn’t send your application. Please try again.',
      code: 'rpc_failed',
      refresh: true,
    }
  }

  const sessionId = String(data)

  // ── The stylist is told by create_session_with_consent ───────────────────
  // ⚠️ DELETED HERE 3 Oct 2026, 0077, item 144. This used to be a separate
  // best-effort insert addressed to somebody else, which only worked because
  // the notifications INSERT policy lets any signed-in account write a
  // notification to anyone. It now happens inside the RPC that makes the
  // booking, through notify_session_applied(), which authorises on the caller
  // being the model ON that booking.
  //
  // Two things improved by moving it, not just one: the hole closes, AND the
  // application can no longer succeed while the stylist is never told —
  // "separate from the booking on purpose" is what made that possible, and
  // it was the wrong trade once the telling could be made atomic.
  //
  // ⚠️ The copy did NOT change. The body is rebuilt in SQL from the session
  // row, with to_char(d, 'FMDD Mon YYYY') so it still reads "3 Oct 2026".
  // Date and time come from the ROW, because 0065's trigger fills them and
  // this function's own date arguments are dead.

  // THE event. Nothing else on this site tells us an application happened.
  await logEvent('application_submitted')

  revalidatePath(BOOKINGS_PATH)
  revalidatePath('/dashboard')
  return { ok: true, sessionId }
}

/**
 * One photo, uploaded the moment it is chosen.
 *
 * ⚠️ THIS IS WHAT MAKES A REFRESH SURVIVABLE. Holding files in browser memory
 * until the end means a reload at step 6 loses them, and a model who has
 * photographed her own hair three times does not do it a fourth. Uploading on
 * pick puts them in her photo library (model_photos), where the wizard reads
 * them back — the same library mobile uses, so a photo added on either shows
 * up on both.
 */
export async function uploadApplicationPhoto(form: FormData): Promise<
  { ok: true; id: string; path: string; url: string } | { ok: false; error: string }
> {
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()

  const file = form.get('photo')
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: 'That photo didn’t come through. Try again.' }
  }
  if (file.size > 8 * 1024 * 1024) {
    return { ok: false, error: 'That photo is too large. Try a smaller one.' }
  }
  if (!file.type.startsWith('image/')) {
    return { ok: false, error: 'That doesn’t look like a photo.' }
  }

  // The path starts with the user's own id, which is what the bucket policy
  // requires — and it comes from requireUser(), never from the client.
  const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`
  const { data: up, error: upErr } = await supabase.storage
    .from('model-photos')
    .upload(path, file, { contentType: file.type })
  if (upErr || !up) {
    console.error('[apply] photo upload failed', upErr)
    return { ok: false, error: 'That didn’t upload. Check your connection and try again.' }
  }

  const { data: row, error: rowErr } = await supabase
    .from('model_photos')
    .insert({ user_id: user.id, photo_url: up.path })
    .select('id')
    .maybeSingle()
  if (rowErr || !row) {
    console.error('[apply] model_photos insert failed', rowErr)
    return { ok: false, error: 'The photo uploaded but we couldn’t save it to your library.' }
  }

  const { data: signed } = await supabase.storage
    .from('model-photos').createSignedUrl(up.path, 60 * 30)

  return {
    ok: true,
    id: (row as { id: string }).id,
    path: up.path,
    url: signed?.signedUrl ?? '',
  }
}
