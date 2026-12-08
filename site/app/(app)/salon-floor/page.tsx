import Link from 'next/link'
import { createSupabaseServerClient, requireUser } from '@/lib/supabase-server'
import { getSalonFloor, getOpenSlotsNear, DEFAULT_FLOOR_RADIUS } from '@/lib/queries/salonFloor'
import { isStylist as isStylistRole } from '@/lib/roles'
import { Avatar, EmptyState } from '@/components/ui'
import { formatMiles } from '@/lib/distance'
import { Composer } from './Composer'
import { PostActions } from './PostActions'

export const metadata = { title: 'Salon Floor' }

/** The chips, matching browse so the two read as one idea. */
const RADII = [
  { key: '5',   label: '5 miles',      miles: 5 },
  { key: '10',  label: '10 miles',     miles: 10 },
  { key: '20',  label: '20 miles',     miles: 20 },
  { key: 'any', label: 'Any distance', miles: null },
] as const

/**
 * The Salon Floor. Audit item 141.
 *
 * One wall, both roles, and the page says so where somebody is about to type.
 * A stylist posts "two spaces free Thursday"; a model posts "after a cut this
 * week". Nobody is listed here because they exist — only because they posted.
 */
export default async function SalonFloorPage({
  searchParams,
}: {
  searchParams: Promise<{ within?: string }>
}) {
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()
  const sp = await searchParams

  // ⚠️ THE KEY AND THE MILES COME FROM THE SAME CONSTANT THE DOT READS, so
  // the selected chip and the filter cannot disagree. This was
  // String(DEFAULT_FLOOR_RADIUS_MILES), which broke the moment the default
  // became "any": String(null) is "null", matches no key, and the page would
  // have shown "20 miles" selected while filtering at any-distance.
  const defaultKey: string = DEFAULT_FLOOR_RADIUS.key
  const chosen = RADII.find(r => r.key === (sp.within ?? defaultKey))
    ?? RADII.find(r => r.key === defaultKey)
    ?? RADII[2]
  // Same source and same default as the layout: a failed role read falls back
  // to the MODEL shape, because showing a model a stylist's control is worse
  // than the reverse — the invite button would refuse her anyway.
  const [feed, slots, { data: me }] = await Promise.all([
    getSalonFloor(supabase, user.id, chosen.miles),
    // ⚠️ THE SAME RADIUS THE POSTS USE. Two distance rules on one page is a
    // page that disagrees with itself: "5 miles" selected while a slot 40
    // miles away sits above the posts would make the chip a decoration.
    getOpenSlotsNear(supabase, chosen.miles),
    supabase.from('users').select('role').eq('id', user.id).maybeSingle(),
  ])
  const isProvider = isStylistRole((me as { role: string } | null)?.role ?? '')

  /**
   * ⚠️⚠️ AFTER THE FEED IS READ, AND THE ORDER IS THE WHOLE THING.
   *
   * This moves the watermark to now(). Doing it before `getSalonFloor` would
   * not break this render — the feed is not filtered by the watermark — but it
   * would break the NAV on this very page: the layout has already computed
   * `floorHasNew` from the old watermark, and a visit that cleared the mark
   * first would be racing its own dot. Read first, then mark, always.
   *
   * ⚠️ AWAITED, NOT FIRED AND FORGOTTEN. This is a server component, and a
   * promise left dangling when the response is returned may never run — the
   * same reason /auth/confirm awaits its postcode write.
   *
   * ⚠️ AND A FAILURE IS SWALLOWED. The worst case is the dot staying lit over
   * a wall she has just read, which she can clear by opening it again. An
   * error page instead of the floor, because a watermark would not move, would
   * be much worse.
   */
  const { error: seenErr } = await supabase.rpc('mark_salon_floor_seen')
  if (seenErr) console.warn('[salon-floor] mark_salon_floor_seen failed:', seenErr.message)

  const qs = (within: string) => `/salon-floor?within=${within}`

  return (
    <div className="flex min-h-[calc(100dvh-8rem)] flex-col">
      <div className="mx-auto w-full max-w-2xl flex-1 px-4 py-6 sm:px-6">
        <h1 className="font-display text-3xl text-warm-dark">‘Salon Floor’</h1>
        <p className="mt-1 text-sm text-muted">
          Who’s free and who’s after something, near you. Posts go after 48 hours.
        </p>

        <nav aria-label="Distance" className="mt-4">
          <ul className="flex flex-wrap gap-2">
            {RADII.map(r => {
              const on = r.key === chosen.key
              return (
                <li key={r.key}>
                  <Link
                    href={qs(r.key)}
                    aria-current={on ? 'true' : undefined}
                    className={`inline-flex min-h-11 items-center rounded-[999px] px-4 text-sm font-bold ${
                      on ? 'bg-rose text-white' : 'bg-input-bg text-muted hover:text-warm-dark'}`}
                  >
                    {r.label}
                  </Link>
                </li>
              )
            })}
          </ul>
          {/* ⚠️ SAYS WHAT IS TRUE OF THE COUNT, WHICH IS NOT WHAT THE OLD COPY
              SAID. unplaceableHidden counts everyone the RADIUS removed — most
              of whom have a location and are simply further away. The wording
              here used to assert they had not shared one, which is a claim
              about somebody else's behaviour and was false for nearly all of
              them. Item 130's neighbour, fixed 2 Oct 2026. */}
          {feed.viewerHasLocation && feed.unplaceableHidden > 0 && (
            <p className="mt-2 text-xs text-muted">
              {feed.unplaceableHidden === 1
                ? 'One post isn’t shown at this distance.'
                : `${feed.unplaceableHidden} posts aren’t shown at this distance.`}{' '}
              Choose <span className="font-bold">Any distance</span> to include them.
            </p>
          )}
          {!feed.viewerHasLocation && (
            <p className="mt-2 text-xs text-muted">
              Add a postcode in{' '}
              <Link href="/settings" className="font-bold text-rose hover:underline">Settings</Link>{' '}
              and we can sort this by how near people are.
            </p>
          )}
        </nav>

        {/* ⚠️ SLOTS ARE NOT POSTS AND THE HEADING SAYS SO. Nothing here was
            typed by anybody; it is `availability` rendered where people are
            looking. Mixing these into the post list under a stylist's name
            would be inventing something she never wrote. */}
        {slots.length > 0 && (
          <section className="mt-6" aria-labelledby="floor-slots">
            <h2 id="floor-slots" className="font-display text-lg text-warm-dark">
              Open right now
            </h2>
            <p className="mt-1 text-xs text-muted">
              Times stylists have put up that nobody has taken yet.
            </p>
            <ul className="mt-3 space-y-2">
              {slots.slice(0, 6).map(s => (
                <li key={s.slotId}>
                  <Link
                    href={`/stylist/${s.providerId}?date=${s.date}`}
                    className="flex items-center gap-3 rounded-lg border border-hairline bg-white p-3 shadow-soft hover:border-rose"
                  >
                    <Avatar src={s.providerPic} name={s.providerName} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-bold text-warm-dark">
                        {s.providerName}
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {new Date(`${s.date}T${s.startTime}`).toLocaleDateString('en-GB', {
                          weekday: 'short', day: 'numeric', month: 'short',
                        })}
                        {', '}
                        {s.startTime.slice(0, 5)}
                        {' · '}
                        {s.treatments}
                        {s.distanceMiles != null && ` · ${formatMiles(s.distanceMiles)}`}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-[999px] bg-soft-pink px-3 py-1 text-xs font-bold text-rose-dark">
                      {s.pricePence === 0 || s.pricePence == null
                        ? 'Free'
                        : `£${(s.pricePence / 100).toFixed(2).replace(/\.00$/, '')}`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {feed.posts.length === 0 ? (
          <div className="mt-6">
            <EmptyState title={slots.length > 0 ? 'Nobody has posted yet' : 'Nothing on the floor yet'}>
              Be the first. Say what you’re free for, or what you’re after.
            </EmptyState>
          </div>
        ) : (
          <ul className="mt-6 space-y-3">
            {feed.posts.map(p => (
              <li key={p.id} className="rounded-lg border border-hairline bg-white p-4 shadow-soft">
                <div className="flex items-start gap-3">
                  <Avatar src={p.authorAvatar} name={p.authorName} size={40} />
                  <div className="min-w-0 flex-1">
                    {/* Avatar and name only. A post is a thing somebody said,
                        not a profile card — nothing else about them belongs
                        on the wall itself. */}
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-bold text-warm-dark">{p.authorName}</span>
                      {p.distanceMiles != null && (
                        <span className="text-xs text-muted">{formatMiles(p.distanceMiles)}</span>
                      )}
                    </div>
                    <p className="mt-1 whitespace-pre-line text-sm text-warm-dark">{p.body}</p>
                    <PostActions
                      postId={p.id}
                      authorUserId={p.authorUserId}
                      authorName={p.authorName}
                      providerId={p.providerId}
                      isMine={p.isMine}
                      viewerIsProvider={isProvider}
                    />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Composer isProvider={isProvider} />
    </div>
  )
}
