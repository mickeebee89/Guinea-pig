'use client'

import Link from 'next/link'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useLoader } from '@/lib/useLoader'
import { adminErrorText, shopsNote } from '@/lib/adminActions'
import type { ActionResult } from '@/lib/adminActions'
import { SiteProfileLink } from '@/components/SiteProfileLink'
import { isTestAccount, TEST_ACCOUNT_IDS } from '@/lib/testAccounts'

interface User {
  id: string
  email: string
  first_name: string
  last_name: string | null
  last_initial: string | null
  role: string
  // ⚠️ 'UK' ON EVERY ROW, so it is not displayed anywhere and the Location
  // column does not fall back to it. Checked 21 Oct 2026: 35 of 35.
  region: string
  // Set in Settings by the member, never at signup — so null is the NORMAL
  // state, not missing data. latitude/longitude come back from the same
  // select('*') and are typed here so nothing re-reads them later; the column
  // shows the postcode, not the point.
  postcode: string | null
  latitude: number | null
  longitude: number | null
  // Written by set_my_postcode from the lookup (0099). Either may be null WITH
  // a postcode present — ONS holds no built-up area for many postcodes — so the
  // display falls through rather than treating null as missing data.
  admin_district: string | null
  bua: string | null
  is_verified: boolean
  /**
   * ⚠️ ARRIVES FROM select('*'), TYPED HERE SO THE EMAIL CELL IS NOT READING A
   * FIELD TYPESCRIPT HAS NEVER HEARD OF. Shape is nested on purpose:
   * `{ email: { enabled: false } }`. One legacy row carries the old mobile
   * shape with sibling top-level keys and no `email` object at all, so an
   * optional chain is the read and `=== false` is the test — a missing key
   * means ON, which is what unsubscribe_email's own default does.
   */
  notification_preferences: { email?: { enabled?: boolean } } | null
  // ── PHOTOS ─────────────────────────────────────────────────────
  // Both arrive from the select('*') above and are typed here so the Photos
  // column is not reading fields TypeScript has never heard of.
  //
  // ⚠️ profile_pic_reviewed_at IS THE ONLY REVIEW RECORD OF THE THREE PHOTO
  // SOURCES. portfolio_items has moderation_status; model_photos has nothing
  // at all. The column renders that asymmetry rather than smoothing it.
  profile_pic_url: string | null
  profile_pic_reviewed_at: string | null
  fraud_flagged: boolean
  subscription_status: string
  is_founding_provider: boolean
  provider_fee_waived: boolean
  subscription_waived: boolean
  date_of_birth: string | null
  created_at: string
  session_count?: number
  report_count?: number
  fee_paid?: boolean
  // Derived in the loader from two batched reads, not from select('*'), so
  // they are optional like the three above: a row that has not been enriched
  // yet renders "None" rather than crashing on undefined.
  model_photo_count?: number
  model_photo_unreviewed?: number
  portfolio_count?: number
  portfolio_pending?: number
  /** Notifications Cavy tried to email this member and skipped. 0123's half of the flag. */
  email_skipped?: number
  // Current suspension state, derived from the suspensions table. null = active.
  suspension?: { banned: boolean; until: string | null } | null
}

const ROLES = ['all', 'model', 'provider', 'both']


// Mirrors is_suspended() in supabase/suspension-enforcement.sql: banned outright,
// or suspended with an end date still in the future. Expired rows are inert.
function activeSuspension(rows: { banned: boolean | null; suspended_until: string | null }[]) {
  const now = Date.now()
  const banned = rows.find(r => r.banned)
  if (banned) return { banned: true, until: null }
  const timed = rows
    .filter(r => r.suspended_until && new Date(r.suspended_until).getTime() > now)
    .sort((a, b) => new Date(b.suspended_until!).getTime() - new Date(a.suspended_until!).getTime())[0]
  return timed ? { banned: false, until: timed.suspended_until } : null
}

function statusBadge(s: User['suspension']) {
  if (s?.banned) {
    return <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-red-600 text-white">Banned</span>
  }
  if (s) {
    return (
      <span
        className="text-xs px-2 py-0.5 rounded-full font-medium bg-orange-100 text-orange-700"
        title={`Suspended until ${new Date(s.until!).toLocaleString('en-GB')}`}
      >
        Suspended · {new Date(s.until!).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
      </span>
    )
  }
  return <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-green-100 text-green-700">Active</span>
}

export default function UsersPage() {
  const [users, setUsers]     = useState<User[]>([])
  const [search, setSearch]   = useState('')
  const [role, setRole]       = useState('all')
  const [verified, setVerified] = useState('all')
  const [status, setStatus]   = useState('all')
  /**
   * ⚠️ FILTERED HERE, NOT IN THE QUERY, AND IT HAS TO BE. The flag lives at
   * notification_preferences -> email -> enabled, and a missing key means ON
   * — the legacy mobile shape has no `email` object at all. PostgREST can test
   * a JSON path for equality but cannot express "false, or absent, counts as
   * true" without two clauses that have to agree, which is how the two halves
   * of a rule drift apart. One place, one reading of it.
   */
  const [emailOn, setEmailOn] = useState('all')
  /**
   * ⚠️ OFF BY DEFAULT, BUT NEVER SILENT. Seven of the 59 accounts are Micky's
   * own, which is more than one row in nine — enough to make "how many members
   * are there" unanswerable by scrolling. They are one click away and the
   * count below always says how many went.
   *
   * ⚠️ AND THEY ARE STILL FULLY ACTIONABLE when shown: nothing about this
   * toggle touches Verify, waive, suspend or any other button on the row.
   */
  const [showTest, setShowTest] = useState(false)

  const [modal, setModal] = useState<{ user: User; action: string } | null>(null)
  const [reason, setReason]   = useState('')
  /**
   * How many upcoming bookings a revoke would cancel. Null while it is being
   * read, so the modal says "checking" rather than a confident 0.
   *
   * ⚠️ READ WHEN THE MODAL OPENS, not from a row this page loaded earlier.
   * The number is the whole reason that panel is worth having, and a stale one
   * would understate what is about to happen to real people — the same stale-row
   * failure the flag/waive/comp actions already guard against downstream.
   */
  const [upcomingCount, setUpcomingCount] = useState<number | null>(null)
  /**
   * The message the STYLIST reads. Separate from `reason`, which she never
   * sees. Audit item 117.
   *
   * ⚠️ TWO BOXES ON PURPOSE. `reason` is moderation evidence and may name the
   * person who reported her; publishing it would be the disclosure this
   * product refuses everywhere else. This box is written for her.
   */
  /**
   * user_id -> providers.id, for the "On the site" column.
   *
   * ⚠️ `null` MEANS NOT KNOWN, NOT "NOBODY HAS A SHOP". If the read fails the
   * map stays null and every row renders "unknown" rather than claiming no
   * shop exists — SiteProfileLink draws that distinction and this is the state
   * that feeds it.
   */
  const [providerByUser, setProviderByUser] = useState<Record<string, string> | null>(null)
  const [message, setMessage] = useState('')
  const [duration, setDuration] = useState('7')

  const { loading, reload } = useLoader(`${role}|${verified}`, async stale => {
    let q = supabase.from('users').select('*').order('created_at', { ascending: false })
    if (role !== 'all') q = q.eq('role', role)
    if (verified === 'verified')   q = q.eq('is_verified', true)
    if (verified === 'unverified') q = q.eq('is_verified', false)
    const { data } = await q
    if (!data) return

    // One batched read for the whole page rather than a per-row check — this page
    // already fires three queries per user and doesn't need a fourth.
    const { data: suspRows } = await supabase
      .from('suspensions')
      .select('user_id, banned, suspended_until')
      .in('user_id', data.map(u => u.id))

    // One read for the whole page, same reasoning as the suspensions above.
    // ⚠️ Scoped with .in() rather than fetching every provider, so the column
    // cannot quietly become a list of shops that are not on this page.
    const { data: provRows, error: provErr } = await supabase
      .from('providers')
      .select('id, user_id')
      .in('user_id', data.map(u => u.id))
    // ⚠️ DECLARED OUT HERE, NOT INSIDE THE else. The photo reads below need
    // it to turn a user into a provider_id, and a map scoped to the success
    // branch would be invisible to them. Empty on a failed read, which is the
    // right answer: no provider ids means no shop photos are claimed.
    const map: Record<string, string> = {}
    if (provErr) {
      setProviderByUser(null)
    } else {
      for (const r of (provRows ?? []) as unknown as { id: string; user_id: string }[]) {
        map[r.user_id] = r.id
      }
      setProviderByUser(map)
    }

    // ── PHOTOS ─────────────────────────────────────────────────
    // ⚠⚠ TWO QUERIES FOR THE WHOLE PAGE, NOT TWO PER ROW. The enrichment
    // below already fires THREE counts per user — 318 round trips at 106
    // users — and adding photos to it would have made five. The suspensions
    // and providers reads above set the pattern; this follows it.
    const providerIds = Object.values(map)

    // ⚠️ reviewed_at ARRIVES WITH 0115. Until that migration is applied this
    // select returns a PostgREST error, mpRows is undefined, and the Model
    // cell reads "None" — it degrades to the state it was in before rather
    // than taking the page down. Temporary by construction.
    const { data: mpRows } = await supabase
      .from('model_photos')
      .select('user_id, reviewed_at')
      .in('user_id', data.map(u => u.id))

    /**
     * ⚠️ HOW MANY EMAILS CAVY TRIED TO SEND THIS MEMBER AND DIDN'T.
     *
     * `notification_preferences.email.enabled = false` is on the users row and
     * already arrives with `select('*')`, so the FLAG is free. The number is
     * not, and the number is what makes the flag mean something: 7 of 89
     * models have email off, and 32 notifications have been skipped for them.
     * One of those was a 1.3-mile, 450-character invite — the best thing the
     * platform has produced — dropped silently.
     *
     * ⚠️ WHAT THIS CANNOT TELL YOU, AND IT MATTERS MORE THAN THE COUNT. The
     * unsubscribe token has no used_at, no revoked_at and never rotates, so
     * there is no record of whether she turned email off in Settings or a link
     * in a forwarded email did it for her. Only the absence of a token proves
     * she did it herself. The cell says "off" and not "unsubscribed" for
     * exactly that reason.
     *
     * One batched read, tallied here, the same shape as model_photos above —
     * not a count query per row.
     */
    const { data: skipRows } = await supabase
      .from('email_sends')
      .select('user_id, status')
      .eq('status', 'skipped')
      .in('user_id', data.map(u => u.id))

    const emailSkipped: Record<string, number> = {}
    for (const r of (skipRows ?? []) as unknown as { user_id: string }[]) {
      emailSkipped[r.user_id] = (emailSkipped[r.user_id] ?? 0) + 1
    }

    const modelPhotoCount: Record<string, number> = {}
    const modelPhotoUnreviewed: Record<string, number> = {}
    for (const r of (mpRows ?? []) as unknown as
         { user_id: string; reviewed_at: string | null }[]) {
      modelPhotoCount[r.user_id] = (modelPhotoCount[r.user_id] ?? 0) + 1
      if (!r.reviewed_at) {
        modelPhotoUnreviewed[r.user_id] = (modelPhotoUnreviewed[r.user_id] ?? 0) + 1
      }
    }

    // ⚠️ KEYED ON provider_id, NOT user_id. portfolio_items has no user
    // column; it hangs off providers. Guarded because .in() with an empty
    // array is a query that returns nothing and costs a round trip.
    const portfolioCount: Record<string, number> = {}
    const portfolioPending: Record<string, number> = {}
    if (providerIds.length > 0) {
      const { data: piRows } = await supabase
        .from('portfolio_items')
        .select('provider_id, moderation_status')
        .in('provider_id', providerIds)
      for (const r of (piRows ?? []) as unknown as { provider_id: string; moderation_status: string | null }[]) {
        portfolioCount[r.provider_id] = (portfolioCount[r.provider_id] ?? 0) + 1
        if (r.moderation_status === 'pending') {
          portfolioPending[r.provider_id] = (portfolioPending[r.provider_id] ?? 0) + 1
        }
      }
    }

    // Shape copied from the select() three lines above, not assumed.
    type SuspRow = { user_id: string; banned: boolean | null; suspended_until: string | null }
    const suspByUser: Record<string, { banned: boolean | null; suspended_until: string | null }[]> = {}
    for (const r of (suspRows ?? []) as unknown as SuspRow[]) {
      ;(suspByUser[r.user_id] ??= []).push(r)
    }

    const enriched = await Promise.all(data.map(async (u) => {
      const [{ count: sc }, { count: rc }, { count: pc }] = await Promise.all([
        supabase.from('sessions').select('*', { count: 'exact', head: true }).or(`model_id.eq.${u.id}`),
        supabase.from('reports').select('*', { count: 'exact', head: true }).eq('reported_id', u.id),
        supabase.from('verification_payments').select('*', { count: 'exact', head: true }).eq('user_id', u.id),
      ])
      const provId = map[u.id]
      return {
        ...u,
        session_count: sc ?? 0,
        report_count: rc ?? 0,
        fee_paid: (pc ?? 0) > 0,
        suspension: activeSuspension(suspByUser[u.id] ?? []),
        model_photo_count: modelPhotoCount[u.id] ?? 0,
        model_photo_unreviewed: modelPhotoUnreviewed[u.id] ?? 0,
        portfolio_count: provId ? (portfolioCount[provId] ?? 0) : 0,
        portfolio_pending: provId ? (portfolioPending[provId] ?? 0) : 0,
        email_skipped: emailSkipped[u.id] ?? 0,
      }
    }))
    if (stale()) return
    setUsers(enriched)
  })

  const matched = users.filter(u => {
    const matchesSearch = !search || u.email.toLowerCase().includes(search.toLowerCase()) ||
      `${u.first_name} ${u.last_name ?? ''} ${u.last_initial ?? ''}`.toLowerCase().includes(search.toLowerCase())
    if (!matchesSearch) return false
    // Filtered client-side: the suspension state is derived (banned vs a date in
    // the future), so it isn't a column the query could filter on.
    // Reachability, read the same way the Email cell reads it: only an explicit
    // false is off.
    const emailOff = u.notification_preferences?.email?.enabled === false
    if (emailOn === 'off' && !emailOff) return false
    if (emailOn === 'on'  &&  emailOff) return false

    if (status === 'active')    return !u.suspension
    if (status === 'suspended') return !!u.suspension && !u.suspension.banned
    if (status === 'banned')    return !!u.suspension?.banned
    if (status === 'restricted')return !!u.suspension
    return true
  })

  /**
   * ⚠️ TEST ACCOUNTS COME OUT LAST, AFTER THE SEARCH AND STATUS FILTERS, so
   * `hiddenTest` counts what THIS view would otherwise have shown rather than
   * the whole list of seven. Searching "nahitih" with the toggle off should
   * say one hidden, not seven — a number that ignored the search would be
   * true about the database and false about the screen.
   */
  const hiddenTest = matched.filter(u => isTestAccount(u.id)).length
  const filtered = showTest ? matched : matched.filter(u => !isTestAccount(u.id))

  /**
   * ── ONE CALL. THE ACTION AND ITS RECORD COMMIT TOGETHER, OR NEITHER DOES ──
   *
   * This page used to perform the write, check it, then insert the audit row
   * separately. Checking first fixed audit item 27's FALSE entry — a row
   * claiming an action RLS had refused — but left item 29's GAP: the action
   * could land and the record fail, leaving a suspension in force with nothing
   * saying who did it or why, in a table kept six years as the evidence for a
   * ban.
   *
   * admin_act_on_user (0039) does both in one transaction. What that removes
   * from this file is the point of it:
   *
   *   * THE EIGHT-BRANCH SWITCH. The database now holds the one copy of what
   *     each action means. Three copies is why the reports and providers pages
   *     still stack suspensions that this page learned not to stack in 0035.
   *
   *   * logAction. The function writes the row; a second insert here would
   *     double-record.
   *
   *   * THE "applied but could NOT be recorded" ALERT, deleted rather than
   *     reworded. It described a state this function makes impossible, and a
   *     message describing an impossible state is worse than none — the next
   *     person reads it as evidence the state can happen.
   *
   *   * THE warn BRANCH. The notification IS the action there, so it belongs
   *     inside the transaction (0035's header, the one decision 0039 revisits).
   *     An audit row saying "warned" can no longer outlive a warning that was
   *     never delivered.
   *
   *   * THE default: BRANCH, which refused an action with no write so that a
   *     new action string could not silently produce an audit row for something
   *     that never ran. That guard is NOT gone — it is _admin_apply_user_action's
   *     else clause, raising `unknown action %`. Noted here because it moved from
   *     a file the next console author reads into one they may not.
   *
   *   * !user.fraud_flagged AND ITS TWO SIBLINGS. The toggles were computed
   *     from a row this page read at some earlier point. The function reads and
   *     flips inside the same transaction and returns what the value BECAME, so
   *     a stale page can no longer silently do the opposite of what was clicked.
   */
  /**
   * Open the modal, and for a revoke go and count what it would cancel.
   *
   * The same definition `_withdraw_stylist` uses (0044:320-323): pending or
   * accepted, dated today or later, where this user is the STYLIST. Written
   * out here rather than shared, because the function is in SQL and this is a
   * read-only preview of it — if the two ever disagree the function wins, and
   * the alert afterwards reports what it actually did.
   */
  function openModal(user: User, action: string) {
    setModal({ user, action })
    setReason('')
    setMessage('')
    setUpcomingCount(null)
    if (action !== 'revoke_verification') return
    void (async () => {
      try {
        const today = new Date().toISOString().slice(0, 10)
        const { data: prov } = await supabase
          .from('providers').select('id').eq('user_id', user.id).maybeSingle()
        const providerId = (prov as { id?: string } | null)?.id
        if (!providerId) { setUpcomingCount(0); return }
        const { count } = await supabase
          .from('sessions').select('id', { count: 'exact', head: true })
          .eq('provider_id', providerId)
          .in('status', ['pending', 'accepted'])
          .gte('date', today)
        setUpcomingCount(count ?? 0)
      } catch {
        // Leave it null. "Checking…" that never resolves is honest; a 0 that
        // is really a failed read would tell her nobody is affected.
        setUpcomingCount(null)
      }
    })()
  }

  async function doAction() {
    if (!modal) return
    const { user, action } = modal

    // ══ REVOKE IS ITS OWN FUNCTION, NOT AN admin_act_on_user ACTION ══════
    //
    // `revoke_verification(uuid, text)` has existed since 0027 and **nothing
    // has ever called it** (audit item 14), so undoing a mistaken approval
    // meant hand-written SQL on a live database.
    //
    // It is not folded into admin_act_on_user because it is not a user action
    // in that sense: it reverses a DECISION, requires its own mandatory reason
    // (≥10 characters, enforced in the database), and returns how many
    // bookings it cancelled — which is the number this page has to show back.
    if (action === 'revoke_verification') {
      const { data, error } = await supabase.rpc('revoke_verification', {
        p_user_id: user.id,
        p_reason:  reason.trim(),
        // Optional. Null rather than '' so the function's own nullif sees it
        // the way it expects, and she gets the no-message wording.
        p_message: message.trim() || undefined,
      })
      if (error) {
        alert(`Could not revoke verification.\n\n${adminErrorText(error)}\n\nNothing has changed.`)
        return
      }
      const r = (data ?? {}) as { cancelled_bookings?: number; message_sent?: boolean }
      const n = r.cancelled_bookings ?? 0
      alert(
        `${user.first_name}'s verification is revoked and their shop is hidden.\n\n` +
        (n === 0
          ? 'No upcoming bookings needed cancelling.'
          : `${n} upcoming booking${n === 1 ? '' : 's'} cancelled. Each model has been told ` +
            `the stylist can't take bookings at the moment — not why, and not that this was ` +
            `a decision about them.`) +
        `\n\nThey can submit a new ID check whenever they like; the old request row is gone, ` +
        `so /verify offers them the submit path again.\n\n` +
        (r.message_sent
          ? 'They have been told, by notification and email, and your message to them was included.'
          : 'They have been told, by notification and email \u2014 with no message from you, so they ' +
            'have the facts and the support address and nothing about why.'),
      )
      setModal(null)
      setReason('')
      setMessage('')
      reload()
      return
    }

    const { data, error } = await supabase.rpc('admin_act_on_user', {
      p_user_id:       user.id,
      p_action:        action,
      p_reason:        reason.trim() || null,
      p_duration_days: action === 'suspend' ? Number(duration) : null,
      // 0058. Separate from p_reason, which the member never sees.
      p_message:       message.trim() || undefined,
    })

    if (error) {
      // There is no partial state to describe. It committed or it did not.
      alert(`Could not ${action} this user.\n\n${adminErrorText(error)}\n\nNothing has changed.`)
      return
    }

    const result = (data ?? {}) as ActionResult

    // What the button PROMISED, from the row this page last read, against what
    // the transaction actually did. Silence here would mean an admin who
    // clicked "Flag fraud" on a stale row has just unflagged someone instead.
    const promised: Partial<Record<string, boolean>> = {
      flag:  !user.fraud_flagged,
      waive: !user.provider_fee_waived,
      comp:  !user.subscription_waived,
    }
    if (typeof result.new_value === 'boolean'
        && promised[action] !== undefined
        && result.new_value !== promised[action]) {
      alert(
        'This page was showing stale information.\n\n' +
        `You clicked to turn this ${promised[action] ? 'ON' : 'OFF'}, and it is now ` +
        `${result.new_value ? 'ON' : 'OFF'} — it had already been changed since this page loaded. ` +
        'What the database now holds is what stands.',
      )
    }

    if (action === 'verify') {
      const note = shopsNote(result.shops ?? [])
      if (note) {
        alert(
          `${user.first_name} is verified, but that did not make their shop live.\n\n${note}\n\n` +
          'Nothing needs re-doing — this is what the shop looks like now.',
        )
      }
    }

    setModal(null)
    setReason('')
    setMessage('')
    reload()
  }

  /**
   * The town to show, or null when neither name is held.
   *
   * ⚠⚠ bua FIRST, AND THAT IS THE WHOLE REASON 0099 STORES TWO COLUMNS. For
   * ME5 8PQ, admin_district is "Medway" (the council) and bua is "Chatham" (the
   * place). "Where are you?" is answered "Chatham". Measured 21 Oct 2026:
   * ME5 8PQ is the only one of the five live postcodes where the two differ.
   *
   * ⚠️ WHICH ONE IS "THE TOWN" LIVES HERE, IN THE DISPLAY, ON PURPOSE — so it
   * can change without a migration. That is why the columns are named after
   * the source fields rather than one being called `town`.
   */
  const townOf = (u: User) => u.bua ?? u.admin_district ?? null

  // Age from the signup date of birth (18+ is enforced at signup). Null for
  // accounts created before the DOB field existed — shown as "—".
  const ageFrom = (dob: string | null) => {
    if (!dob) return null
    const d = new Date(dob)
    if (isNaN(d.getTime())) return null
    const today = new Date()
    let age = today.getFullYear() - d.getFullYear()
    const m = today.getMonth() - d.getMonth()
    if (m < 0 || (m === 0 && today.getDate() < d.getDate())) age--
    return age
  }

  const badge = (v: boolean, t: string, f: string) =>
    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${v ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>{v ? t : f}</span>

  // Provider £14.99 fee state → what unlocks "make shop live" on mobile.
  const feeStatus = (u: User) => {
    const [label, cls] =
      u.provider_fee_waived      ? ['Waived',   'bg-purple-100 text-purple-700'] :
      u.is_founding_provider     ? ['Founding', 'bg-yellow-100 text-yellow-700'] :
      u.fee_paid                 ? ['Paid',     'bg-green-100 text-green-700']   :
                                   ['Unpaid',   'bg-red-100 text-red-700']
    return <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${cls}`}>{label}</span>
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-[#3D2E2E] mb-6">Users</h1>

      <div className="flex gap-3 mb-5 flex-wrap">
        <input
          value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Search name or email…"
          className="border border-black/10 rounded-lg px-3 py-2 text-sm w-64 bg-white"
        />
        <select value={role} onChange={e => setRole(e.target.value)}
          className="border border-black/10 rounded-lg px-3 py-2 text-sm bg-white">
          {ROLES.map(r => <option key={r} value={r}>{r === 'all' ? 'All roles' : r}</option>)}
        </select>
        <select value={verified} onChange={e => setVerified(e.target.value)}
          className="border border-black/10 rounded-lg px-3 py-2 text-sm bg-white">
          <option value="all">All</option>
          <option value="verified">Verified</option>
          <option value="unverified">Unverified</option>
        </select>
        <select value={status} onChange={e => setStatus(e.target.value)}
          className="border border-black/10 rounded-lg px-3 py-2 text-sm bg-white">
          <option value="all">Any status</option>
          <option value="active">Active only</option>
          <option value="restricted">Suspended or banned</option>
          <option value="suspended">Suspended</option>
          <option value="banned">Banned</option>
        </select>
        {/* ⚠️ "Email off" IS A REACHABILITY FILTER, NOT A PREFERENCE REPORT.
            Seven of 89 models have it off and 32 notifications have been
            skipped for them, which was invisible until 28 Nov 2026 because
            finding seven rows meant scrolling 111. Picking it here is the
            answer to "who can Cavy not reach". */}
        <select value={emailOn} onChange={e => setEmailOn(e.target.value)}
          className="border border-black/10 rounded-lg px-3 py-2 text-sm bg-white">
          <option value="all">Any email setting</option>
          <option value="off">Email off — unreachable</option>
          <option value="on">Email on</option>
        </select>
      </div>

      {/* ⚠️ BOTH FIGURES, ALWAYS. "52 members" alone is indistinguishable from
          a broken query; "52 of 59 · 7 test accounts hidden" is not. Same
          contract as the Activity feed, which hides the same seven accounts
          from the same list. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4 text-sm">
        <span className="text-[#3D2E2E]/70">
          <strong className="font-semibold text-[#3D2E2E]">{filtered.length}</strong>
          {' '}member{filtered.length === 1 ? '' : 's'} shown
          {!showTest && hiddenTest > 0 && (
            <span className="text-[#3D2E2E]/50">
              {' '}· {hiddenTest} test account{hiddenTest === 1 ? '' : 's'} hidden
              {' '}of {Object.keys(TEST_ACCOUNT_IDS).length}
            </span>
          )}
        </span>
        <label className="flex items-center gap-2 text-[#3D2E2E]/70">
          <input type="checkbox" checked={showTest}
            onChange={e => setShowTest(e.target.checked)} />
          Show test accounts
        </label>
      </div>

      {loading ? (
        <div className="text-[#3D2E2E]/40 text-sm">Loading…</div>
      ) : (
        <div className="bg-white rounded-xl shadow-sm border border-black/5 overflow-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-black/5 text-[#3D2E2E]/50 text-xs uppercase tracking-wide">
                <th className="text-left px-4 py-2">Name</th>
                <th className="text-left px-4 py-2">Status</th>
                <th className="text-left px-4 py-2">Email</th>
                <th className="text-left px-4 py-2">Role</th>
                <th className="text-left px-4 py-2">Location</th>
                <th className="text-left px-4 py-2">On the site</th>
                <th className="text-left px-4 py-2">Age</th>
                <th className="text-left px-4 py-2">Photos</th>
                <th className="text-left px-4 py-2">Verified</th>
                <th className="text-left px-4 py-2">Fee</th>
                <th className="text-left px-4 py-2">Subscription</th>
                <th className="text-left px-4 py-2">Sessions</th>
                <th className="text-left px-4 py-2">Reports</th>
                <th className="text-left px-4 py-2">Joined</th>
                <th className="text-left px-4 py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {/* Banned rows are tinted so they're obvious when scanning; a fraud
                 flag keeps its existing red tint but a ban outranks it. */}
              {filtered.map(u => (
                <tr key={u.id} className={`border-b border-black/5 last:border-0 hover:bg-black/[0.01] ${
                  u.suspension?.banned ? 'bg-red-100'
                  : u.suspension ? 'bg-orange-50'
                  : u.fraud_flagged ? 'bg-red-50' : ''
                }`}>
                  <td className="px-4 py-2 font-medium">
                    {u.first_name} {u.last_name ?? (u.last_initial ? `${u.last_initial}.` : '')}
                    {u.fraud_flagged && <span className="ml-1 text-red-500 text-xs">⚑</span>}
                    {u.is_founding_provider && <span className="ml-1 text-yellow-600 text-xs">★</span>}
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">{statusBadge(u.suspension)}</td>
                  {/* ⚠️⚠️ "EMAIL OFF" IS A FACT ABOUT REACHABILITY, AND IT BELONGS
                      NEXT TO THE ADDRESS RATHER THAN IN A COLUMN OF ITS OWN.
                      An address that cannot be written to is not an address,
                      and the two were a column apart from each other until
                      28 Nov 2026 — which is how 32 skipped notifications went
                      unnoticed, including a 1.3-mile invite with a 450-word
                      note that the model never saw.

                      ⚠️ "off", NOT "unsubscribed". The token has no used_at and
                      never rotates, so nothing records whether she switched it
                      off in Settings or a link in a forwarded email did it for
                      her. Only one of the seven can be proved either way —
                      she has no token at all. The word has to be the one that
                      is true of all seven.

                      ⚠️ THE COUNT IS WHAT MAKES IT ACTIONABLE. "off" alone is a
                      preference; "off, 6 skipped" is six times Cavy tried to
                      tell her something and could not. */}
                  <td className="px-4 py-2 text-[#3D2E2E]/60">
                    {u.email}
                    {u.notification_preferences?.email?.enabled === false && (
                      <span
                        className="ml-2 whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800"
                        title={
                          'This member has email notifications off, so Cavy cannot reach them by email. '
                          + ((u.email_skipped ?? 0) > 0
                              ? `${u.email_skipped} notification${u.email_skipped === 1 ? '' : 's'} have been skipped for them. `
                              : 'Nothing has been skipped for them yet. ')
                          + 'There is no record of whether they turned it off in Settings or used a link in an email.'
                        }
                      >
                        email off{(u.email_skipped ?? 0) > 0 ? ` · ${u.email_skipped} skipped` : ''}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2 capitalize">{u.role}</td>
                  {/* ⚠⚠ "Not set" RATHER THAN AN EM DASH, AND THAT IS THE POINT OF
                      THE COLUMN. Nothing asks for a postcode at signup — it is
                      optional, set later in Settings — so most rows are empty and
                      an em dash would read the same as the Fee and Age columns
                      use it: data that should be there and is not. Measured
                      21 Oct 2026: 7 of 35 users have one. A blank cell in a new
                      column is also the first thing that looks like a rendering
                      fault, which is what this wording exists to prevent.
                      The title says WHY it is empty, so nobody goes looking.

                      ⚠️ THREE WAYS DOWN, NOT TWO: bua, then admin_district, then
                      the postcode alone. The last rung is reachable — a row can
                      hold a postcode with neither name, because 0099 refuses a
                      postcode without a COORDINATE but allows one without a
                      town. Falling through to "Not set" there would hide a
                      postcode we have. */}
                  <td className="px-4 py-2 whitespace-nowrap">
                    {u.postcode
                      ? <span>
                          {townOf(u) && <span className="font-medium">{townOf(u)}</span>}
                          <span className={`font-mono text-xs ${townOf(u) ? 'ml-1.5 text-[#3D2E2E]/50' : ''}`}>
                            {u.postcode}
                          </span>
                        </span>
                      : <span className="text-[#3D2E2E]/40 text-xs italic"
                              title="No postcode on record. It is optional and members set it themselves in Settings; nothing asks for one at signup.">
                          Not set
                        </span>}
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    <SiteProfileLink
                      role={u.role}
                      userId={u.id}
                      providerId={providerByUser ? (providerByUser[u.id] ?? null) : undefined}
                    />
                  </td>
                  <td className="px-4 py-2 text-[#3D2E2E]/60" title={u.date_of_birth ? new Date(u.date_of_birth).toLocaleDateString('en-GB') : 'No date of birth on record'}>
                    {ageFrom(u.date_of_birth) ?? <span className="text-[#3D2E2E]/30">—</span>}
                  </td>
                  {/* ── PHOTOS ───────────────────────────────────────────
                      ⚠⚠ THREE SOURCES, SHOWN SEPARATELY, BECAUSE THEY ARE
                      MODERATED THREE DIFFERENT WAYS. A single "7 photos" would
                      hide the only thing this column is for:

                        Avatar  users.profile_pic_url, reviewed by a person and
                                recorded in profile_pic_reviewed_at. 13 of 13
                                are reviewed (23 Nov 2026).
                        Shop    portfolio_items.moderation_status, a real
                                pending/approved state machine.
                        Model   model_photos — NO reviewed_at, NO
                                moderation_status, NO admin surface anywhere.
                                14 rows across 3 users, none of them ever
                                looked at, because there is nowhere to look.

                      ⚠️ A DOT MEANS SOMETHING IS WAITING, and only the two
                      sources that HAVE a review state can earn one. Model
                      photos get no dot — not because they are fine, but
                      because nothing records whether they are, and a dot that
                      never clears teaches people to ignore dots.

                      ⚠⚠ LINKED ONLY WHERE A LINK ACTUALLY LANDS ON THE PHOTO.
                      The moderation page is four PENDING QUEUES, not a
                      gallery: Images filters moderation_status = 'pending'
                      and Profile pictures filters profile_pic_reviewed_at is
                      null, and its tabs are local state with no URL
                      parameter. So a link to /moderation for an already
                      reviewed photo lands on a list that does not contain it.
                      Measured: the single portfolio item is APPROVED, on an
                      UNPUBLISHED shop, so it is in neither the queue nor the
                      public site.

                      Avatar therefore links to the stored image itself —
                      profile-pics is a public bucket, so the URL opens full
                      size and always works. Shop links to the queue ONLY
                      while something of theirs is pending. Model photos link
                      nowhere and say so, which is the honest rendering of a
                      gap rather than a dead link dressed as a feature. */}
                  <td className="px-4 py-2 whitespace-nowrap text-xs">
                    {u.profile_pic_url
                      || (u.model_photo_count ?? 0) > 0
                      || (u.portfolio_count ?? 0) > 0 ? (
                      <span className="flex items-center gap-2">
                        {u.profile_pic_url && (
                          <a
                            href={u.profile_pic_url}
                            target="_blank"
                            rel="noreferrer"
                            title={u.profile_pic_reviewed_at
                              ? `Profile picture — looked at ${new Date(u.profile_pic_reviewed_at).toLocaleDateString('en-GB')}`
                              : 'Profile picture — NOT yet looked at. It is in the Profile pictures queue on Moderation.'}
                            className="underline decoration-dotted"
                          >
                            Avatar{!u.profile_pic_reviewed_at && <span className="ml-0.5 text-amber-600">●</span>}
                          </a>
                        )}

                        {(u.portfolio_count ?? 0) > 0 && (
                          (u.portfolio_pending ?? 0) > 0 ? (
                            <Link
                              href="/moderation"
                              title={`${(u.portfolio_pending ?? 0)} of ${(u.portfolio_count ?? 0)} shop photo(s) waiting in the Images queue`}
                              className="underline decoration-dotted"
                            >
                              Shop {(u.portfolio_count ?? 0)}
                              <span className="ml-0.5 text-amber-600">●</span>
                            </Link>
                          ) : (
                            <span title={`${(u.portfolio_count ?? 0)} shop photo(s), all reviewed. Reviewed items are not in the Images queue, and there is no per-shop gallery in the console.`}>
                              Shop {(u.portfolio_count ?? 0)}
                            </span>
                          )
                        )}

                        {/* ⚠️ THIS CELL WAS PLAIN TEXT WITH A TOOLTIP SAYING
                            THERE WAS NOWHERE TO GO. There is now: 0115 adds
                            reviewed_at and the Model photos queue lands on
                            it, so this behaves like Shop above — a dot and a
                            link while something of theirs is waiting, plain
                            text once it has all been looked at.

                            ⚠️ THE DOT COUNTS UNREVIEWED, NOT TOTAL. A member
                            whose photos have all been checked should look
                            settled, not permanently flagged. */}
                        {(u.model_photo_count ?? 0) > 0 && (
                          (u.model_photo_unreviewed ?? 0) > 0 ? (
                            <Link
                              href="/moderation"
                              title={`${(u.model_photo_unreviewed ?? 0)} of ${(u.model_photo_count ?? 0)} model photo(s) not yet looked at — they are in the Model photos queue on Moderation.`}
                              className="underline decoration-dotted"
                            >
                              Model {(u.model_photo_count ?? 0)}
                              <span className="ml-0.5 text-amber-600">●</span>
                            </Link>
                          ) : (
                            <span title={`${(u.model_photo_count ?? 0)} model photo(s), all looked at. Reviewed photos leave the queue, and there is no per-member gallery in the console.`}>
                              Model {(u.model_photo_count ?? 0)}
                            </span>
                          )
                        )}
                      </span>
                    ) : (
                      <span className="text-[#3D2E2E]/30">None</span>
                    )}
                  </td>
                  <td className="px-4 py-2">{badge(u.is_verified, 'Verified', 'No')}</td>
                  <td className="px-4 py-2">{(u.role === 'provider' || u.role === 'both') ? feeStatus(u) : <span className="text-[#3D2E2E]/30">—</span>}</td>
                  <td className="px-4 py-2 capitalize text-[#3D2E2E]/60">
                    {u.subscription_waived
                      ? <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-purple-100 text-purple-700">Comp</span>
                      : u.subscription_status}
                  </td>
                  <td className="px-4 py-2">{u.session_count}</td>
                  <td className="px-4 py-2">{u.report_count && u.report_count > 0
                    ? <span className="text-red-600 font-medium">{u.report_count}</span>
                    : u.report_count}
                  </td>
                  <td className="px-4 py-2 text-[#3D2E2E]/50">{new Date(u.created_at).toLocaleDateString('en-GB')}</td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    <div className="flex gap-1 flex-nowrap items-center">
                      {/* Primary: the actions used constantly for review/comp setup. */}
                      <button onClick={() => { openModal(u, 'verify') }}
                        title="Mark this user identity-verified"
                        className="text-[11px] px-2 py-1 rounded-md font-medium bg-blue-100 text-blue-700">
                        Verify
                      </button>
                      {/* ── WHAT THESE TWO FLAGS UNLOCK, DOWNSTREAM IN MOBILE ──────
                         These comments lived on the waive/comp branches of the
                         switch this page used to hold. 0039 sets the columns and
                         has no idea what they unlock — that is not a gap in the
                         function, it is knowledge that belongs where the person
                         granting it is standing.

                         provider_fee_waived  the mobile publish gate treats a
                           waived provider as fee-settled, so they can make their
                           shop live without paying the £14.99.
                         subscription_waived  the mobile apply-gate
                           (hasActiveSubscription) treats a waived member as
                           subscribed — for App Review demo accounts, comps and
                           promos.

                         Both are read-and-flipped inside the transaction ⟨D3⟩, so
                         these buttons say what they WILL do based on a row this
                         page last read; doAction reports it if that turned out
                         to be stale. */}
                      {(u.role === 'provider' || u.role === 'both') && (
                        <button onClick={() => { setModal({ user: u, action: 'waive' }); setReason('') }}
                          title={u.provider_fee_waived ? 'Revoke free access' : 'Waive the £14.99 verification fee'}
                          className="text-[11px] px-2 py-1 rounded-md font-medium bg-purple-100 text-purple-700">
                          {u.provider_fee_waived ? 'Revoke fee' : 'Free fee'}
                        </button>
                      )}
                      {(u.role === 'model' || u.role === 'both') && (
                        <button onClick={() => { setModal({ user: u, action: 'comp' }); setReason('') }}
                          title={u.subscription_waived ? 'Revoke complimentary membership' : 'Grant a complimentary membership (no Stripe charge)'}
                          className="text-[11px] px-2 py-1 rounded-md font-medium bg-purple-100 text-purple-700">
                          {u.subscription_waived ? 'Revoke sub' : 'Free sub'}
                        </button>
                      )}

                      {/* Moderation: condensed to glyph buttons (tooltips keep them clear). */}
                      {[
                        { a: 'warn',      glyph: '⚠',                          title: 'Warn',      color: 'bg-amber-100 text-amber-700' },
                        { a: 'suspend',   glyph: '⏸',                          title: 'Suspend',   color: 'bg-orange-100 text-orange-700' },
                        { a: 'ban',       glyph: '⛔',                          title: 'Ban',       color: 'bg-red-100 text-red-700' },
                        { a: 'reinstate', glyph: '↩',                          title: 'Reinstate', color: 'bg-green-100 text-green-700' },
                        // ⚠️ ONLY FOR SOMEONE WHO IS VERIFIED. Offering "revoke"
                        // on an unverified account is a button that can only
                        // fail, and the inverse of Verify belongs beside it.
                        ...(u.is_verified
                          ? [{ a: 'revoke_verification', glyph: '✖', title: 'Revoke verification', color: 'bg-red-100 text-red-700' }]
                          : []),
                        { a: 'flag',      glyph: u.fraud_flagged ? '⚐' : '⚑',  title: u.fraud_flagged ? 'Unflag fraud' : 'Flag fraud', color: 'bg-gray-100 text-gray-600' },
                      ].map(({ a, glyph, title, color }) => (
                        <button key={a} onClick={() => { openModal(u, a) }}
                          title={title}
                          className={`w-6 h-6 flex items-center justify-center rounded-md text-xs leading-none ${color}`}>
                          {glyph}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div className="text-center py-10 text-[#3D2E2E]/30 text-sm">No users found</div>
          )}
        </div>
      )}

      {modal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl p-6 w-full max-w-md shadow-xl">
            <h2 className="text-lg font-bold text-[#3D2E2E] mb-1 capitalize">
              {modal.action === 'revoke_verification' ? 'Revoke verification' : `${modal.action} user`}
            </h2>
            <p className="text-sm text-[#3D2E2E]/60 mb-4">{modal.user.first_name} {modal.user.last_name ?? (modal.user.last_initial ? `${modal.user.last_initial}.` : '')} — {modal.user.email}</p>

            {modal.action === 'suspend' && (
              <div className="mb-4">
                <label className="text-xs font-medium text-[#3D2E2E]/60 block mb-1">Duration (days)</label>
                <input type="number" value={duration} onChange={e => setDuration(e.target.value)}
                  className="border border-black/10 rounded-lg px-3 py-2 text-sm w-full" />
              </div>
            )}
            {['suspend','ban'].includes(modal.action) && (
              // What 0044 made these do to a stylist. Said before Confirm,
              // because it reaches other people: every model they're booked with.
              <p className="mb-4 rounded-lg bg-orange-50 px-3 py-2 text-xs text-orange-800">
                If this user is a stylist, their shop is hidden and their upcoming bookings are
                cancelled. Each model is told the stylist can’t take bookings at the moment, not
                why. Lifting the {modal.action === 'ban' ? 'ban' : 'suspension'} does not republish
                the shop — the stylist does that themselves.
              </p>
            )}
            {modal.action === 'revoke_verification' && (
              /* ══ THE COST, WITH THE NUMBER, BEFORE THE BUTTON. ═══════════
                 This removes someone's ability to trade. The friction that
                 belongs here is not a type-to-confirm box — that is effort
                 without information. It is knowing how many real appointments
                 are about to be cancelled on real people, which is the part
                 that cannot be undone.

                 The reason field below is the second deliberate act, and the
                 database refuses anything under 10 characters regardless. */
              <div className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 space-y-2">
                <p className="font-semibold">
                  {upcomingCount === null
                    ? 'Checking how many bookings this affects…'
                    : upcomingCount === 0
                      ? 'No upcoming bookings will be cancelled.'
                      : `${upcomingCount} upcoming booking${upcomingCount === 1 ? '' : 's'} will be cancelled.`}
                </p>
                <p>
                  Their shop is hidden and their verification is cleared. Each model is told the
                  stylist can’t take bookings at the moment — <strong>not why</strong>, and not
                  that it was a decision about them. Lifting this later does not republish the
                  shop; the stylist does that.
                </p>
                <p>
                  They can submit a new ID check straight away — the old request row is deleted so
                  /verify offers them the submit path again.
                </p>
                <p>
                  She is told, by notification and email — what changed, that her shop is hidden,
                  how many bookings were cancelled, and how to do the ID check again (item 117).
                </p>
              </div>
            )}

            {modal.action === 'revoke_verification' && (
              <div className="mb-4">
                <label className="text-xs font-medium text-[#3D2E2E]/60 block mb-1">
                  Reason — required, at least 10 characters
                </label>
                <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3}
                  placeholder="What happened, in enough detail to be read back in a year."
                  className="border border-black/10 rounded-lg px-3 py-2 text-sm w-full resize-none" />
                <p className="mt-1 text-[11px] text-[#3D2E2E]/50">
                  {/* Recorded in moderation_actions, append-only, kept six years. Shown
                      to nobody but an admin — the model's notice never carries it. */}
                  Recorded against this account and kept for six years. The stylist and the
                  models never see it. {reason.trim().length}/10
                </p>
              </div>
            )}

            {/* ══ THE EVIDENCE BOX. Admins only, six years, never shown. ══════
                Until 0058 this box WAS the member's explanation for warn,
                suspend and ban — one field doing two jobs, and a reason may
                name whoever reported them. Audit item 118. */}
            {['warn','suspend','ban'].includes(modal.action) && (
              <div className="mb-4">
                <label className="text-xs font-medium text-[#3D2E2E]/60 block mb-1">
                  {/* 0062, item 122. Ten characters for all three, matching
                      revoke_verification. "x" used to pass here and fail there. */}
                  {`Reason — required, evidence for the record, never shown to them. ${reason.trim().length}/10`}
                </label>
                <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3}
                  placeholder="e.g. third report this month; messaged two models after being asked to stop"
                  className="border border-black/10 rounded-lg px-3 py-2 text-sm w-full resize-none" />
                <p className="mt-1 text-[11px] text-[#3D2E2E]/50">
                  Goes to the audit log. Safe to name names here — it is the one place that is.
                </p>
              </div>
            )}

            {/* ══ THE MESSAGE BOX. The only part the member reads. ════════════ */}
            {['revoke_verification','warn','suspend','ban'].includes(modal.action) && (
              <div className="mb-4">
                <label className="text-xs font-medium text-[#3D2E2E]/60 block mb-1">
                  {modal.action === 'warn'
                    ? `Message to them — required. This IS the warning. ${message.trim().length}/10`
                    : modal.action === 'ban'
                      ? `Message to them — required. The last thing we ever send them. ${message.trim().length}/10`
                      : modal.action === 'revoke_verification'
                        ? 'Message to the stylist — optional, and the only part she reads'
                        : 'Message to them — optional, and the only part they read'}
                </label>
                <textarea value={message} onChange={e => setMessage(e.target.value)} rows={3}
                  placeholder={
                    modal.action === 'revoke_verification'
                      ? 'e.g. The photo you sent didn’t match your profile picture.'
                      : 'e.g. Please keep messages to arranging the appointment.'
                  }
                  className="border border-black/10 rounded-lg px-3 py-2 text-sm w-full resize-none" />
                <p className="mt-1 text-[11px] text-[#3D2E2E]/50">
                  {/* The whole reason there are two boxes. */}
                  ⚠️ <strong>Never name anyone here.</strong>{' '}
                  {modal.action === 'warn'
                    ? 'A warning is nothing but this message. It is sent by notification and email, and without it they only learn they are in trouble.'
                    : modal.action === 'ban'
                      ? 'A ban is permanent and this is the last thing we ever send them, so it cannot be blank. It is sent by notification and email.'
                    : modal.action === 'revoke_verification'
                      ? 'This goes to her by notification and email. Leave it blank and she gets the facts and the support address, but nothing she can act on — and she can reapply immediately, so she may just send the same thing again.'
                      : 'They see the notice and the date either way. This is the only part that says why.'}
                </p>
              </div>
            )}

            <div className="flex gap-3 justify-end">
              <button onClick={() => setModal(null)} className="px-4 py-2 text-sm rounded-lg bg-gray-100 text-gray-600">Cancel</button>
              <button
                onClick={doAction}
                // The database enforces this too (0044:391). Disabling here
                // means she is not told "at least 10 characters" AFTER writing
                // a reason and pressing a destructive button.
                disabled={(modal.action === 'revoke_verification' && reason.trim().length < 10)
                       || (modal.action === 'warn' && message.trim().length < 10)
                       // 0059, item 121. A warning needs BOTH: the message
                       // because it IS the warning, the reason because an
                       // action with no evidence is not a record.
                       // 0062, item 122. Ten characters for warn, suspend and
                       // ban alike: a one-character reason is a six-year
                       // retention obligation recording nothing.
                       || (['warn','suspend','ban'].includes(modal.action) && reason.trim().length < 10)
                       // 0061, item 119. A ban is permanent and its notification
                       // is the last thing this product ever sends them.
                       || (modal.action === 'ban' && message.trim().length < 10)}
                className="px-4 py-2 text-sm rounded-lg text-white font-medium disabled:bg-gray-300 disabled:text-gray-500"
                style={(modal.action === 'revoke_verification' && reason.trim().length < 10)
                    || (modal.action === 'warn' && message.trim().length < 10)
                    || (['warn','suspend','ban'].includes(modal.action) && reason.trim().length < 10)
                    || (modal.action === 'ban' && message.trim().length < 10)
                  ? undefined
                  : { backgroundColor: '#8C4A58' }}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
