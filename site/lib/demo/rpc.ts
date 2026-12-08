/**
 * DEMO MODE — the three database functions the web site calls. Audit item 69.
 * Enough to keep the buttons from erroring; not a copy of the real rules.
 */
import type { DemoStore, DemoUser, Row } from './engine'

export function demoRpc(name: string, args: Row, store: DemoStore, user: DemoUser | null): unknown {
  switch (name) {
    // Nobody is suspended in the demo.
    case 'my_suspension':
      return []

    // Every demo stylist has a real bio, so nothing is held back. Returning
    // null here is the "nothing wrong" answer, not a stub that skips the check.
    case 'bio_publish_problem':
      return null

    /**
     * ⚠️ TRUE, BECAUSE THE FEE IS SWITCHED OFF — and this mock has to agree
     * with the real function about WHY, not just about the answer.
     *
     * `provider_fee_settled` short-circuits to true whenever
     * `provider_fee_enabled` is false, which is the default since 0102. There
     * is no settings table in demo mode, so the flag cannot be read; returning
     * true reproduces the live default rather than inventing a payment.
     *
     * ⚠️ IF THE FEE IS EVER TURNED BACK ON, THIS STOPS MATCHING. A demo stylist
     * would walk past a fee wall the real product shows her. Add the flag to
     * the fixtures at that point rather than leaving this `true` behind —
     * see supabase/FEE-REINSTATEMENT.md.
     */
    case 'provider_fee_settled':
      return true

    /**
     * ⚠️ FALSE, AND IT MUST AGREE WITH THE `provider_fee_settled` STUB ABOVE.
     * That one returns true BECAUSE this is false — settled-by-absence, not
     * settled-by-payment. A demo that said the fee was on while claiming every
     * stylist had settled it would describe a product that does not exist.
     * Both change together if the fee is ever reinstated.
     */
    case 'provider_fee_enabled':
      return false

    /**
     * ── ⚠️⚠️ THE OTHER THREE GATES, AND demoRpc's DEFAULT THROWS ──────
     * `getGateFlags` (lib/verification.ts) calls two of these on the dashboard,
     * /profile, /settings, /subscribe and the apply flow, and
     * `getStylistSetup` calls the third on /shop and the dashboard. Without
     * these cases every one of those screens throws in demo mode — not the
     * panel, the page. Same class as `slot_contention`, and found the same way:
     * by asking what the demo does with a newly added RPC.
     *
     * ⚠️ FALSE BECAUSE THAT IS WHAT THE LIVE PRODUCT SAYS, not because false
     * is convenient. All three keys read 'false' in `settings` as of
     * 18 Nov 2026, so a walkthrough shows what a real member sees: no
     * membership wall, no ID step, a shop that publishes itself.
     *
     * ⚠⚠ AND THE FAIL DIRECTIONS DO NOT APPLY HERE. In the real code an
     * unreadable verification flag means REQUIRED — it fails closed. These
     * return a value rather than an error, so that arm is never taken. A stub
     * that threw would be a stub that silently switched the gates ON for every
     * demo, which is the opposite of what a walkthrough should show.
     *
     * ⚠️ IF ANY FLAG IS SWITCHED BACK ON, THESE STOP MATCHING, exactly as the
     * `provider_fee_settled` note above warns. A demo model would walk past a
     * wall the real product shows her. Change them together with the flag.
     */
    case 'subscription_enabled':
      return false

    case 'verification_required_to_apply':
      return false

    case 'verification_required_to_publish':
      return false

    /**
     * Model demand, as counts. Shaped exactly like the real function: one row,
     * with `areas` as a jsonb array.
     *
     * ⚠️ THE FIGURES ARE INVENTED AND MUST STAY PLAUSIBLE-BUT-MODEST. The
     * demo feeds promo screenshots, and a number here is a claim about how
     * busy the platform is in a way a made-up stylist's name is not. These
     * sit near the real ones (85 / 56 / 15 on 22 Nov 2026) rather than above
     * them — inflating them would advertise a marketplace that does not
     * exist.
     *
     * ⚠️ EVERY BUCKET IS 3 OR MORE, because the real function suppresses
     * anything smaller. A demo showing '1 model in CT1' would be showing a
     * screen the product cannot produce.
     */
    case 'model_demand_summary':
      return [{
        models_total: 85,
        models_placed: 56,
        models_in_named_areas: 15,
        areas: [
          { area: 'SE', count: 7, distanceMi: 4.2 },
          { area: 'E',  count: 4, distanceMi: 11.4 },
          { area: 'W',  count: 4, distanceMi: 12.1 },
        ],
      }]

    /**
     * Who the demo stylist could invite (0113).
     *
     * ⚠️ THE REAL FUNCTION RETURNS NOTHING WITHOUT A PUBLISHED SHOP, and
     * this mock cannot reproduce that — it has no idea what the demo
     * stylist's shop looks like. So demo mode shows the POPULATED case and
     * the unpublished one has to be read on a real account. Said out loud
     * because a demo that only ever shows the happy path is how a gate goes
     * untested: check-demo-rpc-coverage proves a mock EXISTS, never that it
     * behaves like the function.
     *
     * ⚠️ MODEST, INVENTED PEOPLE. These feed screenshots, and a demo list
     * of thirty would imply a platform that does not exist — the same rule
     * the promo brief set for counts.
     */
    case 'invitable_models':
      return [
        {
          id: 'd0000000-0000-4000-8000-000000000022',
          first_name: 'Leah', last_initial: 'B', profile_pic_url: null,
          distance_mi: 2.4,
          hair_colour: 'Dark brown', hair_type: 'Wavy', hair_length: 'Shoulder',
          hair_condition: 'Healthy', skin_tone: 'Medium', skin_type: 'Combination',
          eye_colour: 'Brown', eye_shape: 'Almond', nail_condition: 'Short and strong',
          bio: 'Happy to be a model for colour work — weekday evenings suit me best.',
        },
        {
          id: 'd0000000-0000-4000-8000-000000000023',
          first_name: 'Jess', last_initial: 'W', profile_pic_url: null,
          distance_mi: 6.1,
          hair_colour: 'Blonde', hair_type: 'Straight', hair_length: 'Long',
          hair_condition: null, skin_tone: 'Fair', skin_type: null,
          eye_colour: 'Blue', eye_shape: null, nail_condition: null,
          bio: null,
        },
      ]

    /**
     * ⚠️ A NO-OP THAT RETURNS, RATHER THAN A THROW. The Salon Floor page calls
     * this on every load to clear its nav dot, so an unknown-function throw
     * would take the whole page down in demo mode — not the dot, the page.
     *
     * There is nothing to write: demo fixtures have no users table to move a
     * watermark in, and `hasNewFloorPosts` reads `salon_floor_seen_at` through
     * the fixtures rather than through this. Returning null is the honest
     * shape of a function whose real return type is void.
     */
    case 'mark_salon_floor_seen':
      return null

    /**
     * ⚠️ FALSE, SO DEMO MODE SHOWS THE MEMBER VIEW.
     *
     * The demo personas are a model and a stylist; neither is an admin, and
     * there is no admin fixture. `/stylist/[id]` now asks this to decide
     * whether to show the availability section on an UNPUBLISHED shop and
     * which banner to render, so false is both true of the fixtures and the
     * view worth being able to screenshot.
     *
     * ⚠️ CONSEQUENCE, STATED RATHER THAN DISCOVERED: the admin view of a shop
     * cannot be demoed. Seeing it needs a real admin session against the real
     * database. Adding an `as=admin` persona would mean fixtures for the
     * admins table and a decision about what else that persona can reach,
     * which is its own change.
     */
    case 'is_admin':
      return false

    /**
     * ⚠⚠ WITHOUT THIS, EVERY STYLIST PAGE AND THE APPLY WIZARD THROW IN DEMO
     * MODE. 0090 added slot_contention and item 186's shared loader calls it on
     * both surfaces; demoRpc's default throws on an unknown name, deliberately,
     * so a missing mock is loud. Same class as transition_session below — found
     * the same way, by asking what the demo does with a newly added RPC rather
     * than by watching it break on camera.
     *
     * ⚠⚠ IT KEYS ON (provider_id, date, start_time), NOT availability_id, AND
     * THAT IS NOT A STYLISTIC CHOICE. `sessions_active_slot_uniq` collides on
     * that triple, two availability rows may share a start_time with different
     * end_times, and 0090's header explains at length why keying on
     * availability_id reintroduces item 192. **A demo that used the easier key
     * would disagree with the database about which slots are free** — which is
     * the one thing a walkthrough must not do.
     *
     * The statuses are 0090's list too. If a third occupying status is ever
     * added, the migration's guard catches the database side and nothing catches
     * this — so it is named here as the second place to change.
     */
    case 'slot_contention': {
      const providerId = args.p_provider_id as string
      const key = (r: Row) => `${r.date as string}T${r.start_time as string}`
      const occupied = new Set(
        store.tables.sessions
          .filter(r => r.provider_id === providerId
            && (r.status === 'pending' || r.status === 'accepted'))
          .map(key),
      )
      return store.tables.availability
        .filter(r => r.provider_id === providerId)
        .map(r => ({ availability_id: r.id as string, contested: occupied.has(key(r)) }))
    }

    /**
     * ⚠️ WITHOUT THIS, ACCEPT AND DECLINE BREAK ON CAMERA. Since 0078 the web
     * calls transition_session instead of updating sessions directly, and
     * demoRpc's default THROWS on an unknown name — so a recorded walkthrough
     * would end on an error at the moment the stylist accepts. Same class as
     * the wizard fault below.
     *
     * It absorbs the no-op the way the real function does, because the
     * recording clicks once and a stray second click should not look different.
     *
     * It writes NO notification, matching cancel_booking above and
     * report_not_held below: demo RPCs do not notify, and fixtures seed the
     * notifications a walkthrough needs. Not a second implementation of the
     * rule — nothing here is authoritative about anything.
     */
    /**
     * ⚠️ THE SALON FLOOR INVITE IS REACHABLE IN A WALKTHROUGH, and demoRpc's
     * default THROWS — so without this a recording ends on an error the moment
     * the stylist invites a model from the wall.
     *
     * Writes NO notification, matching every other case here: demo RPCs do not
     * notify, and fixtures seed what a walkthrough needs.
     */
    case 'invite_model':
      return null

    case 'transition_session': {
      const s = store.tables.sessions.find(r => r.id === args.p_session_id)
      if (!s) return { ok: false, changed: false, reason: 'not_found_or_not_yours' }
      const to = args.p_to as string
      if (s.status === to) return { ok: true, changed: false, status: s.status }
      s.status = to
      return { ok: true, changed: true, status: to }
    }

    case 'cancel_booking': {
      const s = store.tables.sessions.find(r => r.id === args.p_session_id)
      if (!s) throw new Error('cancel_booking: booking not found')
      Object.assign(s, { status: 'cancelled', cancelled_by: user?.id ?? null, cancelled_at: new Date().toISOString(),
        cancellation_reason: (args.p_reason as string | null) ?? null })
      return { ok: true, session_id: s.id, notified: false }
    }

    /**
     * ⚠️ WITHOUT THIS THE WIZARD ENDS ON AN ERROR. It reached the default
     * below and threw "not available in demo mode", so the last frame of a
     * recorded walkthrough was a failure — the same class of fault as the
     * missing consent document (item 129).
     *
     * It writes the booking the way the real function does, in the sense that
     * matters for a demo: a pending session against the chosen slot, with the
     * slot marked taken so the availability screens agree with it afterwards.
     * It does NOT write a consent row, because nothing in demo mode reads one;
     * the wizard's own consent step is what the video is there to show.
     *
     * The real function is one transaction in the database (0010), and this is
     * a stand-in for a recording. It is not a second implementation of the
     * rule — nothing here is authoritative about anything.
     */
    case 'create_session_with_consent': {
      const slot = store.tables.availability.find(a => a.id === args.p_availability_id)
      if (slot) slot.is_taken = true
      const id = 'd0000000-0000-4000-8000-' + String(9000 + store.tables.sessions.length).padStart(12, '0')
      store.tables.sessions.push({
        id,
        provider_id: args.p_provider_id,
        model_user_id: user?.id ?? null,
        model_id: user?.id ?? null,
        availability_id: args.p_availability_id,
        treatment_id: args.p_treatment_id ?? null,
        date: args.p_date,
        start_time: args.p_start_time,
        end_time: args.p_end_time,
        scheduled_at: args.p_scheduled_at,
        duration_minutes: args.p_duration_minutes,
        location_type: args.p_location_type ?? 'provider',
        note: (args.p_note as string | null) ?? null,
        photo_urls: (args.p_photo_urls as string[] | null) ?? [],
        status: 'pending',
        created_at: new Date().toISOString(),
        cancelled_by: null, cancelled_at: null, cancellation_reason: null,
        price_pence: (slot?.price_pence as number | null) ?? null,
      })
      return id
    }

    /**
     * ⚠️ WITHOUT THIS THE DEMO THROWS WHEN SOMEBODY PRESSES "It didn't happen".
     * The control renders on any accepted booking whose time has passed, and
     * the demo has one, so the button is reachable in every walkthrough.
     *
     * It stamps the CALLER'S OWN column, as the real function does — that is
     * the part worth mirroring, because a demo that let the caller choose
     * which party said so would misrepresent the one rule this feature is
     * built around. It writes no notification: nothing in demo mode reads one.
     */
    case 'report_not_held': {
      const sess = store.tables.sessions.find(s => s.id === args.p_session_id)
      if (!sess) return null
      const isModel = sess.model_user_id === user?.id
      const now = new Date().toISOString()
      if (isModel) sess.not_held_model_at = sess.not_held_model_at ?? now
      else sess.not_held_provider_at = sess.not_held_provider_at ?? now
      sess.status = 'not_held'
      return null
    }

    case 'cancel_sessions_for_block':
      return { ok: true, cancelled: 0 }

    /**
     * ⚠⚠ THREE MOCKS FOUND BY BUILDING THE CHECKER, NOT BY HITTING THEM.
     * check-demo-rpc-coverage.mjs compared every `.rpc()` the site makes
     * against this switch and named these on its first run — which is the whole
     * argument for the checker: all three were already unmocked before
     * slot_contention, and nobody had met them because they sit on paths a
     * walkthrough does not take.
     *
     * demoRpc's default THROWS, so each was a real failure waiting on a
     * particular click.
     */

    /**
     * Returns nothing and notifies nobody, which is the house rule stated
     * above for cancel_booking and report_not_held: demo RPCs do not notify,
     * and fixtures seed whatever notifications a walkthrough needs.
     *
     * ⚠️ ITS ABSENCE WAS NOT A VISIBLE BREAK, and the distinction is worth
     * keeping: the caller wraps it in try/catch and only console.warns, so
     * saving a day in demo mode logged a warning rather than failing. Mocked
     * anyway — a warning on every save is noise that hides the next real one.
     *
     * ⚠️ BOTH NAMES, BECAUSE BOTH EXIST (0116). `notify_models_of_availability`
     * is what site/ calls now; `notify_favourites_of_availability` survives in
     * the database as a delegate for the dormant mobile caller, and is kept
     * here so a walkthrough of an older build does not throw on the default.
     */
    case 'notify_models_of_availability':
    case 'notify_favourites_of_availability':
      return null

    /**
     * The real one (0054) writes postcode and coordinate to `users` AND mirrors
     * the coordinate onto `providers`, in one transaction. The demo does both
     * for the same reason: a stylist who sets a postcode and then sees her own
     * shop unplaced would be watching the demo disagree with itself.
     */
    case 'set_my_postcode': {
      if (!user) throw new Error('set_my_postcode: not signed in')
      const u = store.tables.users.find(r => r.id === user.id)
      if (u) {
        u.postcode = args.p_postcode ?? null
        u.latitude = args.p_lat ?? null
        u.longitude = args.p_lng ?? null
        // ⚠️ MIRRORS 0099's `case when p_postcode is null then null`: the town
        // cannot outlive the postcode. Clearing nulls both whatever is passed,
        // so the demo cannot show a town with no postcode behind it — a state
        // the real function makes impossible. Item 197.
        u.admin_district = args.p_postcode == null ? null : (args.p_district ?? null)
        u.bua            = args.p_postcode == null ? null : (args.p_bua ?? null)
      }
      for (const prov of store.tables.providers.filter(r => r.user_id === user.id)) {
        prov.latitude = args.p_lat ?? null
        prov.longitude = args.p_lng ?? null
      }
      return null
    }

    /**
     * The route reads `data === true`, so the shape matters more than the
     * behaviour. True: a demo walkthrough that clicks an unsubscribe link
     * should see it work, and nothing in the demo sends email for it to undo.
     */
    case 'unsubscribe_email':
      return true

    /**
     * The Salon Floor's "Open right now" block. Demo returns nothing rather
     * than inventing slots: the demo's own availability lives in the fixtures
     * and belongs to shops the demo model can already open, so a second,
     * separately-built list of them is a second thing to keep true.
     */
    case 'open_slots_near':
      return []

    /** Demo counts nothing. There is no stylist here to show a number to. */
    case 'record_shop_view':
      return null

    default:
      throw new Error(`${name} is not available in demo mode`)
  }
}
