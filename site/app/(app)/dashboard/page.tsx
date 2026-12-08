import Link from 'next/link'
import { createSupabaseServerClient, requireUser } from '@/lib/supabase-server'
import {
  getDashboardUser, getModelDashboard, getProviderDashboard, getStylistUpdates,
  type BookingCard,
} from '@/lib/queries/dashboard'
import { getConversations } from '@/lib/queries/conversations'
import { getNotifications } from '@/lib/queries/notifications'
import { getGateState } from '@/lib/verification'
import { getStylistSetup, getSignedUpModelCount } from '@/lib/queries/shop'
import { MonthCalendar, type CalendarMark } from '@/components/MonthCalendar'
import { StylistSetupPanel } from '@/components/StylistSetup'
import { Avatar, StatusPill, LoadError } from '@/components/ui'
import { BOOKINGS_PATH } from '@/lib/routes'
import { RADII, radiusFromParam } from '@/lib/distance'
import { StatusComposer } from './StatusComposer'

export const metadata = { title: 'Dashboard' }

/* ── shared pieces ─────────────────────────────────────────────────────── */

function Panel({
  title, href, linkLabel, empty, isEmpty = false, children,
}: {
  title: string; href?: string; linkLabel?: string
  empty?: string
  /** Passed explicitly, never inferred from children. The case that forced it
   *  was a panel rendering an "in the app" note beside its list — it always HAD
   *  children, so inferring would silently suppress the empty message, the one
   *  thing these panels exist to say. That note is gone (30 Oct 2026, see
   *  below), but the rule stands: `children` is about what is rendered and
   *  `isEmpty` is about what the member has, and they are not the same question. */
  isEmpty?: boolean
  children?: React.ReactNode
})  {
  return (
    <section className="rounded-lg border border-hairline bg-white p-5 shadow-soft">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="font-display text-lg text-warm-dark">{title}</h2>
        {href && (
          <Link href={href} className="text-sm font-bold text-rose hover:underline">
            {linkLabel ?? 'See all'}
          </Link>
        )}
      </div>
      {/* Empty states say WHY they're empty, in terms of what hasn't happened
          yet — not "no data". A new account is mostly empty by definition and
          that shouldn't read as broken. */}
      {isEmpty ? <p className="text-sm text-muted">{empty}</p> : children}
    </section>
  )
}

/** `action`: an optional control beside the row, outside its link. */
function BookingRow({ b, action }: { b: BookingCard; action?: React.ReactNode }) {
  // Exactly one of these is ever set. A model's counterparty is a stylist
  // (providers.id), a stylist's is a model (auth user id).
  const href = b.providerId
    ? `/stylist/${b.providerId}`
    : b.modelUserId ? `/model/${b.modelUserId}` : null
  const inner = (
    <>
      <Avatar src={b.otherPic} name={b.otherName} size={36} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-warm-dark">{b.otherName}</p>
        <p className="text-xs text-muted">
          {new Date(b.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
          {b.startTime && ` · ${b.startTime.slice(0, 5)}`}
          {b.treatment && ` · ${b.treatment}`}
        </p>
      </div>
      <StatusPill status={b.status} />
    </>
  )
  const row = href ? (
    <Link href={href} className="flex min-w-0 flex-1 items-center gap-3 rounded-md p-2 transition-colors hover:bg-input-bg">
      {inner}
    </Link>
  ) : (
    <div className="flex min-w-0 flex-1 items-center gap-3 p-2">{inner}</div>
  )
  return <li className={action ? 'flex items-center gap-2' : undefined}>{row}{action}</li>
}

/** One half of the apply gate: what it is, and where they stand on it. */
function GateItem({
  done, title, doneText, todoText, action,
}: {
  done: boolean; title: string; doneText: string; todoText: string
  /** Where to go and do the outstanding half, when the web can do it. */
  action?: { href: string; label: string }
}) {
  return (
    <li className="flex items-start gap-3">
      <span
        className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[999px] text-sm font-bold ${
          done ? 'bg-rose text-white' : 'bg-input-bg text-muted'
        }`}
        aria-hidden="true"
      >
        {done ? '✓' : '·'}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-bold text-warm-dark">
          {title}
          <span className="sr-only">: {done ? 'done' : 'still needed'}</span>
        </p>
        <p className="text-sm text-muted">{done ? doneText : todoText}</p>
        {!done && action && (
          <Link
            href={action.href}
            className="mt-1 inline-block text-sm font-bold text-rose hover:underline"
          >
            {action.label} →
          </Link>
        )}
      </div>
    </li>
  )
}

/**
 * ⚠️⚠️ `InApp` WAS DELETED ON 30 Oct 2026, NOT MOVED. It rendered "… is in the
 * Cavy app for now — it’s coming to the web soon." and it had one caller left,
 * on the model's "Waiting on a reply" panel, saying that about APPLYING FOR A
 * SESSION.
 *
 * Three things were wrong with that, compounding:
 *   1. Applying works on the web and has for a while —
 *      app/(app)/stylist/[id]/apply/ is a whole wizard with a subscribe gate.
 *   2. There is no app to go to. Mobile is mothballed and was never published
 *      to either store, so "it's in the app" is not a workaround, it is a
 *      dead end.
 *   3. It was shown to the one member who is PAYING £4.99 a month, about the
 *      single action she is paying for, on the panel that exists to list what
 *      she has applied for.
 *
 * The review panel below carried the identical staleness and was fixed on
 * 22 Sep 2026 (item 70). This is the same fix, two panels up and two months
 * later. Nothing replaces the component: a notice is the wrong shape when the
 * answer is a link, so the empty state now sends her where applying starts.
 */

/* ── page ──────────────────────────────────────────────────────────────── */

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ within?: string }>
}) {
  const { within } = await searchParams
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()

  let me, convs, notes
  try {
    ;[me, convs, notes] = await Promise.all([
      getDashboardUser(supabase, user.id),
      getConversations(supabase, user.id).catch(() => []),
      getNotifications(supabase, user.id).catch(() => []),
    ])
  } catch (e) {
    console.error('[dashboard] load failed', e)
    return <LoadError what="dashboard" />
  }

  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const unread = convs.reduce((n, c) => n + c.unreadCount, 0)
  const recentNotes = notes.slice(0, 4)

  // ⚠️ STRICT ON PURPOSE, UNLIKE THE NAV (item 116). A dashboard has to pick
  // one, and picking the stylist view for a 'both' account would take away her
  // applications, favourites and the updates feed in exchange for panels that
  // summarise things the nav now links to directly.
  //
  // Mobile makes the same choice — index.tsx:150 routes a 'both' account to the
  // model screen — and offers a switcher in Settings. The web needs no
  // switcher while /bookings shows BOTH roles' sessions, which is where a
  // stylist's applications actually are.
  const isProvider = me.role === 'provider'
  const data = isProvider
    ? await getProviderDashboard(supabase, user.id)
    : await getModelDashboard(supabase, user.id)

  // The feed is model-facing: it answers "who near me is free". A stylist has
  // no use for other stylists' availability.
  // Shared with browse since item 92. Two pages offering different distances
  // for the same idea would give a model two vocabularies for one thing.
  const radius = radiusFromParam(within)
  const feed = isProvider ? null : await getStylistUpdates(supabase, user.id, radius.miles)

  // The apply gate. Models only — a stylist never applies for anything.
  const gate = isProvider ? null : await getGateState(supabase, user.id)

  // The stylist mirror of it: what stands between signing up and being findable.
  const setup = isProvider ? await getStylistSetup(supabase, user.id) : null

  /**
   * ⚠️ THE ONE NUMBER THAT BRINGS A STYLIST BACK, and until 0129 she had no
   * way to see it. Vercel knew her shop had been opened; she did not.
   *
   * Seven days, not all time: "14 this week" is a reason to post times, "14
   * ever" is a verdict. Best effort — a failed read shows a dash rather than
   * taking the dashboard down, and RLS means this returns her own rows only.
   */
  let shopViews7d: number | null = null
  const providerIdForViews =
    isProvider && data && 'providerId' in data ? (data.providerId as string | null) : null
  if (providerIdForViews) {
    const { data: vrows, error: verr } = await supabase
      .from('shop_view_days')
      .select('views')
      .eq('provider_id', providerIdForViews)
      .gte('day', new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10))
    if (verr) console.warn('[dashboard] shop views failed', verr.message)
    else shopViews7d = ((vrows ?? []) as { views: number }[]).reduce((n, r) => n + r.views, 0)
  }

  // ⚠⚠ THE MODEL DEMAND PANEL STOOD HERE FROM 23 Nov 2026 TO 24 Nov 2026,
  // and what replaced it is /models (0113) -- a real list of people a stylist
  // can actually invite, which is strictly more than a count of them.
  //
  // ⚠️ IT LEFT A GAP FOR UNPUBLISHED SHOPS AND THAT IS NOT YET CLOSED.
  // `invitable_models` is gated on a published shop, so /models shows an
  // unpublished stylist nothing -- and 12 of 19 provider rows are in that
  // state. The panel was the only surface telling them anybody is here at
  // all, which is the question that made it exist: seven stylists signed up,
  // saw an empty screen, and did not come back. StylistSetupPanel below tells
  // them WHAT TO DO and nothing about whether it is worth doing.
  //
  // What closed it is ONE SENTENCE inside that panel rather than a second
  // component, and this is the only thing left of the panel: a number.
  //
  // ⚠️ FETCHED ONLY WHEN IT WILL BE SHOWN. An unpublished shop is the only
  // case that needs it, so a published stylist does not pay for the RPC on
  // every dashboard load.
  const modelsSignedUp = setup && !setup.isPublished
    ? await getSignedUpModelCount(supabase)
    : null

  const activity = (
    <div className="space-y-6">
      <Panel
        title="Messages" href="/messages" isEmpty={convs.length === 0}
        empty="No conversations yet. One opens when a booking is confirmed."
      >
        {convs.length > 0 && (
          <ul className="space-y-1">
            {convs.slice(0, 4).map(c => (
              <li key={c.sessionId}>
                <Link href={`/messages/${c.sessionId}`} className="flex items-center gap-3 rounded-md p-2 transition-colors hover:bg-input-bg">
                  <Avatar src={c.otherPartyPic} name={c.otherPartyName} size={36} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-warm-dark">{c.otherPartyName}</p>
                    <p className="truncate text-xs text-muted">{c.lastContent ?? 'No messages yet'}</p>
                  </div>
                  {c.unreadCount > 0 && (
                    <span className="rounded-[999px] bg-rose px-2 text-xs font-bold text-white">{c.unreadCount}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {unread > 0 && <p className="mt-2 text-xs font-bold text-rose">{unread} unread</p>}
      </Panel>

      <Panel
        title="Notifications" href="/notifications" isEmpty={recentNotes.length === 0}
        empty="Nothing yet. Updates about your bookings show up here."
      >
        {recentNotes.length > 0 && (
          <ul className="space-y-2">
            {recentNotes.map(n => (
              <li key={n.id} className="flex items-start gap-2">
                {!n.read_at && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-[999px] bg-rose" aria-hidden="true" />}
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-warm-dark">{n.title}</p>
                  <p className="text-xs text-muted">
                    {new Date(n.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Avatar src={me.avatarUrl} name={me.firstName ?? 'You'} size={48} />
        <div>
          <h1 className="font-display text-2xl text-warm-dark">
            {greeting}{me.firstName ? `, ${me.firstName}` : ''}
          </h1>
          {/* ⚠️ "· Verified" STOOD HERE UNTIL 23 Nov 2026. It is not coming
              back: see lib/verification.ts above isIdentityVerified for the
              measurement that removed it and the three places the flag is
              still read correctly. This one was the mildest of the four — it
              told a member a fact about herself — and it went with the rest
              because a flag that is wrong on a public page is not right on a
              private one. */}
          <p className="text-sm text-muted">
            {isProvider ? 'Stylist account' : 'Model account'}
          </p>
        </div>
      </div>

      {/* Put the blocker ABOVE the feed. A list of stylists you cannot book is
          a tease, and "I'm signed in and nothing works" is the state this panel
          exists to replace. */}
      {/* ⚠⚠ `anyGateLive`, NOT `!canApply`, AND THE WHOLE PANEL TURNS ON IT.
          With `subscription_enabled` and `verification_required_to_apply` both
          false, `canApply` is true for everybody, so `!gate.canApply` already
          hides this — but only by accident of how the gate composes. Testing
          the flags directly is what makes it IMPOSSIBLE to render a heading
          reading "Before you can book" above a list of nothing: if one flag
          comes back on, the panel returns with only the live half in it.

          ⚠️ AND IT IS ALL OR NOTHING. Heading, intro, list and the trailing
          note are inside this one conditional, so there is no arrangement of
          flags that leaves an empty heading or an orphaned note behind. */}
      {gate && gate.anyGateLive && !gate.canApply && (
        <section className="mb-6 rounded-lg border border-rose/30 bg-white p-5 shadow-card">
          <h2 className="font-display text-xl text-warm-dark">Before you can book</h2>
          {/* ⚠️ "Both are one-offs" WAS A PRICE CLAIM, AND IT WAS WRONG.
              The ID check is once per account. The membership is £4.99 EVERY
              MONTH. Directly above a list whose second item is the one people
              scan to, "both are one-offs" reads as "£4.99, one off" — and the
              reorder on 6 Nov 2026 put membership second, which is exactly
              where the eye lands. HANDOVER's "Before you change a price"
              exists because a price drifting from the truth is the expensive
              kind of wrong; a price MISSTATED to the person being charged is
              the same fault one step worse.

              The reassurance is kept, because it is true and it is the point
              of the panel: there are only two, one is permanent, the other is
              not a commitment. The amount is left to the row that charges it,
              which says "£4.99 a month, cancel any time." */}
          {/* ⚠️ IT COUNTS THE LIVE GATES, IT DOES NOT ASSERT TWO. "Two things
              stand between you" was written when both were on and would be
              false the moment either flag moved — the same class of error as
              the "Both are one-offs" price claim this sentence replaced, and
              in the same sentence. A number on screen has to be computed from
              the thing it is counting.

              The reassurance is kept where it is still true: the ID check is
              permanent, the membership is not a commitment. The amount stays
              with the row that charges it. */}
          <p className="mt-1 text-sm text-muted">
            {gate.verificationRequired && gate.subscriptionRequired
              ? 'Two things stand between you and your first treatment — one is a one-off, and the other you can cancel any time.'
              : gate.verificationRequired
                ? 'One thing stands between you and your first treatment, and it’s a one-off.'
                : 'One thing stands between you and your first treatment, and you can cancel it any time.'}
          </p>
          <ul className="mt-4 space-y-3">
            {/* ⚠️ ID CHECK FIRST SINCE 6 Nov 2026, BECAUSE THAT IS THE ORDER SHE
                MEETS THEM IN. This panel is what a model sees every time she
                signs in, and it listed membership first while the apply flow
                now asks for it last. A checklist that disagrees with the flow
                it describes teaches her the wrong thing about her own account
                before she ever reaches the flow.

                The `action` link is new too. Its prop comment read "when the
                web can do it" — the web can, as of today, and until today this
                row named a task with nowhere to go and do it. */}
            {/* ⚠️ EACH ROW ASKS ABOUT ITS OWN FLAG. A list is a claim about
                what is required, so a row for a gate nobody is applying is a
                false claim however it is worded. */}
            {gate.verificationRequired && (
            <GateItem
              done={gate.verified}
              title="ID check"
              doneText="Verified"
              todoText="A selfie holding a handwritten note, looked at by a person. It shows there
                        is a real person behind the account and that the profile photo hasn’t been
                        taken from somewhere else. It is not an identity check — nobody sees a
                        passport or a driving licence."
              action={!gate.verified
                ? { href: '/verify', label: 'Do your ID check' }
                : undefined}
            />
            )}
            {gate.subscriptionRequired && (
            <GateItem
              done={gate.subscribed}
              title="Membership"
              doneText={gate.waived ? 'Active — membership waived on your account' : 'Active'}
              todoText="£4.99 a month, cancel any time. It’s what lets you apply for sessions."
              action={!gate.subscribed
                ? { href: '/subscribe', label: 'Join for £4.99 a month' }
                : undefined}
            />
            )}
          </ul>
          {/* This said "Both are in the Cavy app for now" until 14 Sep 2026, when
              membership became payable here. Then it said the ID check happens
              when you apply for your first session, together with membership —
              false from 6 Nov 2026, when the check moved to /verify and
              membership became the last gate instead of the first.

              ⚠️ REWRITTEN BOTH TIMES RATHER THAN LEFT STANDING. A sentence that
              was true when written and quietly stops being true is how "there
              is no webhook" survived in nine places for three weeks (audit item
              47) — and this one is rendered to exactly the people it would be
              wrong about, on the page they land on when they sign in. */}
          {/* ⚠️ ALSO ASKS ABOUT THE FLAG, because its subject is the ID check.
              Without the flag test this note would be the "orphaned trailing
              note" — a paragraph about a gate whose row is not on the screen. */}
          {gate.verificationRequired && !gate.verified && (
            <p className="mt-4 rounded-md bg-input-bg px-3 py-2 text-xs text-muted">
              You can do the ID check now — you don’t need a membership first, and you don’t
              need to have chosen a stylist. It’s one selfie, and a person looks at it, usually
              within 24 hours.
            </p>
          )}
        </section>
      )}

      {/* Same reasoning as the model gate above: the thing blocking you comes
          before the things you cannot do yet. Dropped once the shop is live —
          the "Your shop" panel below carries it from then on, and a permanent
          checklist reading "all done" is just noise. */}
      {/* The div carries id="shop-setup": an approved post that is not live
          because the shop is unpublished links here, and this panel already
          knows which step is missing. */}
      {setup && !setup.isPublished && (
        <div id="shop-setup" className="mb-6 scroll-mt-4">
          <StylistSetupPanel setup={setup} modelsSignedUp={modelsSignedUp} />
        </div>
      )}

      {/* ⚠⚠ THIS WAS THE WORST ONE, AND IT IS WHY `anyGateLive` EXISTS.
          `canApply` is true for everybody while both flags are off, so this
          rendered "Your ID check and your membership are both done" to a model
          who had done neither and had never been asked to — a sentence that is
          false about her account AND teaches her she has paid for something.

          With no gate live there is nothing to be all set about, so nothing is
          said. The clear-run reassurance belongs to the state where somebody
          actually cleared something. */}
      {gate?.anyGateLive && gate.canApply && (
        <p className="mb-6 rounded-lg border border-hairline bg-white px-4 py-3 text-sm text-warm-dark">
          <span className="font-bold text-rose">You’re all set.</span>{' '}
          {gate.verificationRequired && gate.subscriptionRequired
            ? 'Your ID check and your membership are both done, so you can apply for any session you like.'
            : gate.verificationRequired
              ? 'Your ID check is done, so you can apply for any session you like.'
              : 'Your membership is active, so you can apply for any session you like.'}
        </p>
      )}

      {feed && (
        <section className="mb-6 rounded-lg border border-hairline bg-white p-5 shadow-card">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
            {/* Deliberately NOT relabelled as the Salon Floor, and not fed
                from it. This is stylist updates — a narrower thing with a
                narrower name — and the wall is everything. Two feeds with
                DIFFERENT names and different contents are two features; two
                feeds both claiming to be the wall would be one rule written
                twice, which is the drift this codebase keeps paying for. */}
            <h2 className="font-display text-xl text-warm-dark">Stylist updates</h2>
            {/* ⚠️ NOT RENDERED AS LINKS WHEN WE CANNOT PLACE HER (item 90).
                These used to be live whatever we knew, and picking one emptied
                the feed while the note underneath said filtering was off. A
                control that silently does nothing is worse than no control:
                mobile disables its distance chips for exactly this reason
                (index.tsx:882) and has been right all along. */}
            <Link
              href="/salon-floor"
              className="text-sm font-bold text-rose hover:underline"
            >
              Salon Floor →
            </Link>
            <nav aria-label="Distance" className="flex flex-wrap gap-1.5">
              {RADII.map(r =>
                feed.viewerHasLocation ? (
                  <Link
                    key={r.key}
                    href={`/dashboard?within=${r.key}`}
                    aria-current={r.key === radius.key ? 'page' : undefined}
                    className={`inline-flex min-h-11 items-center rounded-[999px] px-3 text-xs font-bold ${
                      r.key === radius.key ? 'bg-rose text-white' : 'bg-input-bg text-muted hover:bg-soft-pink'
                    }`}
                  >
                    {r.label}
                  </Link>
                ) : (
                  <span
                    key={r.key}
                    aria-disabled="true"
                    className="inline-flex min-h-11 cursor-not-allowed items-center rounded-[999px] bg-input-bg px-3 text-xs font-bold text-border"
                  >
                    {r.label}
                  </span>
                ),
              )}
            </nav>
          </div>

          {!feed.viewerHasLocation && (
            // ⚠️ A WAY OUT, NOT JUST AN EXPLANATION. This sentence was true
            // and was a dead end: nothing on the website could give her a
            // coordinate, so being told we did not have one led nowhere. It is
            // also the highest-traffic place to ask — Settings is a page
            // nobody visits, and this is already on screen.
            <p className="mb-3 rounded-md bg-input-bg px-3 py-2 text-xs text-muted">
              We don’t know where you are, so these aren’t sorted by distance.{' '}
              <Link href="/settings" className="font-bold text-rose hover:underline">
                Add your postcode
              </Link>{' '}
              and they will be. You can also find stylists by area on the browse page.
            </p>
          )}

          {/* Said out loud rather than left as a shorter list. A radius that
              hid someone is recoverable — widening it brings them back — and
              only if she knows there is something to widen for.

              ⚠️ AND IT SAYS WHAT THE NUMBER MEANS, WHICH IS NOT WHAT IT SAID
              UNTIL 2 Oct 2026. unplaceableHidden is `placed.length -
              kept.length` — EVERYONE the radius removed, nearly all of whom
              have a location and are simply further away. The old wording
              asserted they had not shared one: a claim about somebody else's
              behaviour, false for most of them, and shown to a member. Found
              30 Sep; fixed when the Salon Floor put the same count on a second
              surface. */}
          {feed.viewerHasLocation && feed.unplaceableHidden > 0 && (
            <p className="mb-3 rounded-md bg-input-bg px-3 py-2 text-xs text-muted">
              {feed.unplaceableHidden === 1
                ? 'One stylist isn’t shown at this distance.'
                : `${feed.unplaceableHidden} stylists aren’t shown at this distance.`}{' '}
              Choose <span className="font-bold">Any distance</span> to include them.
            </p>
          )}

          {feed.updates.length === 0 ? (
            /* Audit item 20: an empty feed is not the same claim as "nobody
               posted". Say which it is when we know. */
            feed.hiddenByBlock ? (
              <p className="text-sm text-muted">
                Nothing to show right now. You’ve blocked one or more stylists, so their
                updates don’t appear here. Everything else you’d see is up to date.
              </p>
            ) : (
              <p className="text-sm text-muted">
                {/* radiusApplied, not radius.miles. They differ exactly when we
                    cannot place her — and saying "within 20 miles" to someone
                    whose feed was never distance-filtered is the half of the
                    contradiction that survived the fix above. */}
                No stylists have posted an update
                {feed.radiusApplied ? ` within ${feed.radiusApplied} miles` : ''} right now.
                Updates last 48 hours, so this changes through the week.
              </p>
            )
          ) : (
            <ul className="space-y-4">
              {feed.updates.map(u => (
                <li key={u.providerId} className="flex items-start gap-3">
                  {/* The link is on the avatar and the name, not on the bubble.
                      Wrapping the whole row made it one anonymous target and
                      read as a system notice rather than as a person saying
                      something — which is the thing this feed is for. */}
                  <Link
                    href={`/stylist/${u.providerId}`}
                    aria-label={`${u.name}’s profile`}
                    className="shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose"
                  >
                    <Avatar src={u.picUrl} name={u.name} size={44} />
                  </Link>

                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      <Link
                        href={`/stylist/${u.providerId}`}
                        className="font-bold text-warm-dark hover:text-rose"
                      >
                        {u.name}
                      </Link>
                      {u.distanceMiles != null && (
                        <span className="ml-2 text-muted">
                          {u.distanceMiles < 1 ? 'under a mile' : `${u.distanceMiles.toFixed(1)} miles`}
                        </span>
                      )}
                    </p>

                    {/* Speech bubble. Translucent so it sits on the card rather
                        than becoming a second panel inside it. The tail is drawn
                        entirely outside the bubble's own box: two overlapping
                        translucent shapes would show a darker seam where they
                        cross, which is what a rotated square would have done. */}
                    <div className="relative mt-1 inline-block max-w-full rounded-xl rounded-tl-none bg-soft-pink/70 px-3 py-2">
                      <span
                        aria-hidden
                        className="absolute -left-2 top-0 h-0 w-0 border-t-0 border-r-8 border-b-8 border-r-soft-pink/70 border-b-transparent"
                      />
                      <p className="whitespace-pre-line text-sm font-bold text-warm-dark">{u.text}</p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* grid-cols-[minmax(0,1fr)] on phones: without it the single column is 'auto'
          and grows to its widest unbreakable content, e.g. a truncated message
          preview's FULL text, pushing the page wider than the screen (audit item 73). */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          {data.kind === 'model' ? (
            <>
              <Panel
                title="Upcoming treatments" href={BOOKINGS_PATH} isEmpty={data.upcoming.length === 0}
                empty="Nothing booked in yet. Once a stylist accepts an application it’ll appear here."
              >
                {data.upcoming.length > 0 && <ul>{data.upcoming.map(b => <BookingRow key={b.id} b={b} />)}</ul>}
              </Panel>

              <Panel
                title="Waiting on a reply" isEmpty={data.pending.length === 0}
                empty="You haven’t applied for any sessions yet. Browse stylists near you and apply for a time that suits."
                href="/browse" linkLabel="Browse stylists"
              >
                {data.pending.length > 0 && <ul>{data.pending.map(b => <BookingRow key={b.id} b={b} />)}</ul>}
              </Panel>

              <Panel
                title="Leave a review" isEmpty={data.awaitingReview.length === 0}
                empty="No treatments to review yet."
              >
                {/* Until 22 Sep 2026 this said leaving a review was app-only
                    (audit item 70). Each row now links to the web form. */}
                {data.awaitingReview.length > 0 && (
                  <ul>
                    {data.awaitingReview.map(b => (
                      <BookingRow
                        key={b.id}
                        b={b}
                        action={
                          <Link
                            href={`${BOOKINGS_PATH}/${b.id}/review`}
                            className="shrink-0 rounded-[999px] bg-soft-pink px-3 py-1.5 text-xs font-bold text-rose hover:bg-rose hover:text-white"
                          >
                            Review
                          </Link>
                        }
                      />
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel
                title="Favourites" isEmpty={data.favourites.length === 0}
                empty="No favourites yet. Save a stylist from their page and they’ll be here, and we’ll tell you when they post new times."
              >
                {data.favourites.length > 0 && (
                  <ul className="flex flex-wrap gap-3">
                    {data.favourites.map(f => (
                      <li key={f.providerId}>
                        <Link href={`/stylist/${f.providerId}`} className="flex items-center gap-2 rounded-[999px] bg-input-bg px-3 py-1.5 text-sm font-bold text-warm-dark hover:bg-soft-pink">
                          <Avatar src={f.picUrl} name={f.name} size={24} />
                          {f.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </>
          ) : (
            <>
              <Panel
                title="Applications" href={BOOKINGS_PATH} isEmpty={data.applications.length === 0}
                empty="No one has applied to you yet."
              >
                {data.applications.length > 0 && (
                  <>
                    <ul>{data.applications.map(b => <BookingRow key={b.id} b={b} />)}</ul>
                    <p className="mt-3">
                      <Link href={BOOKINGS_PATH} className="text-sm font-bold text-rose hover:underline">
                        Accept or decline on the bookings page →
                      </Link>
                    </p>
                  </>
                )}
              </Panel>

              <Panel
                title="Upcoming bookings" href={BOOKINGS_PATH} isEmpty={data.upcoming.length === 0}
                empty="Nothing booked in yet."
              >
                {data.upcoming.length > 0 && <ul>{data.upcoming.map(b => <BookingRow key={b.id} b={b} />)}</ul>}
              </Panel>

              <Panel
                title="Your availability" isEmpty={data.openDates.length === 0 && data.upcoming.length === 0}
                empty="No open slots in the next 30 days."
              >
                {(data.openDates.length > 0 || data.upcoming.length > 0) && (
                  <MonthCalendar
                    marks={[
                      ...data.openDates.map((d): CalendarMark => ({ date: d, kind: 'open', label: 'Slots open' })),
                      ...data.upcoming.map((b): CalendarMark => ({ date: b.date, kind: 'booked', label: `Booked · ${b.otherName}` })),
                    ]}
                    caption="Pink is a booking. Pale pink is a day with slots open."
                  />
                )}
                <p className="mt-3">
                  <Link href="/availability" className="text-sm font-bold text-rose hover:underline">
                    Edit your availability →
                  </Link>
                </p>
              </Panel>

              {/* Above the shop panel on purpose: this is the frequent act.
                  docs/safety-surface.md makes the same argument about the
                  cancel control — a cheap action put behind a rare one stops
                  being cheap. */}
              {data.providerId && (
                <Panel title="What's on" empty="">
                  <StatusComposer
                    providerId={data.providerId}
                    current={data.statusPost}
                    shopIsPublished={data.isPublished}
                  />
                </Panel>
              )}

              <Panel title="Your shop" empty="">
                <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-5">
                  <div>
                    <dt className="text-xs text-muted">Views, 7 days</dt>
                    <dd className="font-bold text-warm-dark">
                      {shopViews7d == null ? '—' : shopViews7d}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Status</dt>
                    <dd className="font-bold text-warm-dark">{data.isPublished ? 'Published' : 'Not published'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Rating</dt>
                    <dd className="font-bold text-warm-dark">
                      {data.reviewCount > 0 && data.rating != null ? data.rating.toFixed(1) : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Reviews</dt>
                    <dd className="font-bold text-warm-dark">{data.reviewCount}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Portfolio</dt>
                    <dd className="font-bold text-warm-dark">{data.portfolioCount}</dd>
                  </div>
                </dl>
                {/* ⚠️ THE FOUNDING PROVIDER BADGE WAS HERE (0102). Founding status is
                    still granted at signup and still recorded — handle_new_auth_user
                    and founding_providers are untouched — it is simply no longer
                    ADVERTISED, because it only ever meant "you don't pay the
                    £14.99" and nobody pays that now. Restoring the badge is listed
                    in supabase/FEE-REINSTATEMENT.md. */}
                <p className="mt-3 flex flex-wrap gap-4">
                  <Link href="/shop" className="text-sm font-bold text-rose hover:underline">
                    Edit your shop &amp; treatments →
                  </Link>
                  <Link href="/portfolio" className="text-sm font-bold text-rose hover:underline">
                    Manage your portfolio →
                  </Link>
                  {data.providerId && (
                    <Link href={`/stylist/${data.providerId}`} className="text-sm font-bold text-rose hover:underline">
                      View your public profile →
                    </Link>
                  )}
                </p>
              </Panel>
            </>
          )}
        </div>

        {activity}
      </div>
    </>
  )
}
