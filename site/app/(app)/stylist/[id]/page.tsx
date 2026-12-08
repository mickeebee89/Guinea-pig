import { notFound } from 'next/navigation'
import Link from 'next/link'
import { createSupabaseServerClient, requireUser } from '@/lib/supabase-server'
import { getStylistProfile } from '@/lib/queries/stylist'
import { Avatar, EmptyState } from '@/components/ui'
import { MonthCalendar, type CalendarMark } from '@/components/MonthCalendar'
import { PortfolioGallery } from '@/components/PortfolioGallery'
import { SafetyMenu } from '@/components/SafetyMenu'
import { FavouriteButton } from './FavouriteButton'
import { SlotPanel } from './SlotPanel'

export const metadata = { title: 'Stylist' }

/**
 * A stylist's profile, for signed-in members.
 *
 * Read-only apart from the safety controls. Applying for a session is slice 3;
 * favouriting is not slice 2.
 *
 * The route takes a providers.id — the same id the conversation list carries as
 * otherPartyId for a stylist, and NOT an auth user id. That is why SafetyMenu is
 * handed `{ providerId: id }`: reports key on an auth user id, and passing this
 * one straight through would fail on a NOT NULL email-hash violation rather than
 * on anything legible. lib/report.ts does the resolving, in one place.
 */
export default async function StylistPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  /**
   * ⚠️ THE SELECTED DAY LIVES IN THE URL, NOT IN STATE. Item 186.
   *
   * Three things fall out of that and all three are wanted: refresh, Back and
   * Forward work; a link to a particular day is shareable; and the slot panel
   * can stay a SERVER component, which is what lets `router.refresh()` clear a
   * slot that has just been taken. `MonthCalendar` was already built for this —
   * `hrefFor` has existed since the stylist's own availability page.
   */
  searchParams: Promise<{ date?: string }>
}) {
  const { id } = await params
  const { date: rawDate } = await searchParams
  const user = await requireUser()
  const supabase = await createSupabaseServerClient()

  const p = await getStylistProfile(supabase, id, user.id)
  // Not found and not visible to you both land here, on purpose.
  if (!p) notFound()

  /**
   * ⚠️ AFTER notFound(), SO A SHOP NOBODY CAN SEE CANNOT BE COUNTED AS SEEN.
   * The RPC refuses an unpublished shop and the owner's own visits too (0129),
   * which means this line is safe to call unconditionally — but counting a
   * view for a page that is about to 404 would be wrong before it ever reached
   * the database.
   *
   * Not awaited into the render path's critical work and never allowed to
   * throw: a counter failing must not take a stylist's shop page down. It is
   * the same best-effort shape as notifyModelsOfAvailability.
   */
  void supabase
    .rpc('record_shop_view', { p_provider_id: id })
    .then(({ error }) => {
      if (error) console.warn('[stylist] view not recorded', error.message)
    }, e => console.warn('[stylist] view not recorded', e))

  /**
   * ⚠️ VALIDATED AGAINST THE DAYS THAT ACTUALLY HAVE SOMETHING, not merely
   * parsed. `?date=` is user input: a malformed one, or a day with nothing on
   * it, would otherwise render a panel saying "nothing free" about a date the
   * calendar never offered — indistinguishable from a real empty day.
   */
  const todayIso = new Date().toISOString().slice(0, 10)
  const selectedDate = rawDate && p.openDates.includes(rawDate) ? rawDate : null

  return (
    <>
      {/* A stylist reaching their own shop came from the dashboard, not from a
          conversation with themselves. */}
      <Link
        href={p.isOwner ? '/dashboard' : '/messages'}
        className="text-sm font-bold text-rose hover:underline"
      >
        ← {p.isOwner ? 'Dashboard' : 'Messages'}
      </Link>

      <header className="mt-4 overflow-hidden rounded-lg border border-hairline bg-white shadow-soft">
        <div className="flex flex-wrap items-start gap-4 p-5">
          <Avatar src={p.avatarUrl} name={p.name} size={64} />
          {/* ⚠️ min-w-[12rem], NOT min-w-0. Audit item 127.

              This row wraps, and the actions beside it want ~354px: the Safety
              button plus the "we'll tell you when they post new times" caption,
              which is max-w-[16rem] inside FavouriteButton. With min-w-0 this
              column would shrink to whatever was left rather than forcing the
              wrap — measured at 75px between 520 and 620, which put "Amelia
              Rowe Hair" on three lines and DREW THE CAPTION ACROSS IT.
              Collision measured at 540 and 580; a Surface Duo is 540 and an
              iPad in split view lands in the same band.

              A floor of 12rem is one line of a typical shop name, so the row
              now wraps while the name would still be squeezed, and the actions
              drop to their own line — which is what it already did below 520
              and looked right. */}
          <div className="min-w-[12rem] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-2xl text-warm-dark">{p.name}</h1>
              {/* ⚠️ A "Verified" pill stood here until 23 Nov 2026 and must
                  not return. This was the worst of the four: it is the page a
                  model reads while deciding whether to travel to a stranger's
                  address, and all seven published stylists carried the badge
                  while only one had ever submitted anything. See
                  lib/verification.ts, above isIdentityVerified. */}
              {/* The `level` chip stood here until 24 Sep 2026. See
                  lib/queries/stylist.ts for why it is gone (item 105). */}
            </div>
            {p.location && <p className="mt-1 text-sm text-muted">{p.location}</p>}
            {/* Only claim a rating when there is one behind it. A 0 shown as a
                score reads as a bad stylist rather than a new one. */}
            {p.reviewCount > 0 && p.rating != null && (
              <p className="mt-1 text-sm text-warm-dark">
                <span className="font-bold">{p.rating.toFixed(1)}</span>
                <span className="text-muted"> · {p.reviewCount} review{p.reviewCount === 1 ? '' : 's'}</span>
              </p>
            )}
          </div>
          {/* ⚠️ SAVE IS HIDDEN FOR A BLOCKED PAIR, AND THE SAFETY MENU IS NOT.
              Asking to be told when someone posts new times is meaningless
              when neither of you can book with the other — and offering it
              beside the sentence explaining the block would read as if the
              block were not real. Report and unblock stay, because those are
              the two things she might actually want here. */}
          {!p.isOwner && (
            <div className="flex items-start gap-2">
              {!p.isBlocked && (
                <FavouriteButton
                  providerId={p.id}
                  stylistName={p.name}
                  initial={p.isFavourite}
                />
              )}
              <SafetyMenu
                subject={{ providerId: id }}
                name={p.name}
                alreadyBlocked={p.isBlocked}
              />
            </div>
          )}
        </div>
      </header>

      {/* ── A SHOP THAT IS NOT LIVE ────────────────────────────────────────
          Before 0048 this page could only ever be showing a published shop —
          anything else 404'd, including for the model who had a booking with
          them (audit item 76). Now she gets the page, so it has to say why it
          looks quiet.

          It says what is true for the reader — no new bookings — and NOT why.
          "Hidden" is the stylist's business decision and "suspended" is a
          moderation outcome; publishing either to another member would be us
          disclosing something about them that they did not. The sentence is
          the same whichever it is, which is the point. */}
      {/* ⚠️⚠️ AN ADMIN GETS A DIFFERENT SENTENCE, because the member one is a
          deliberate non-answer and a moderator needs the answer.

          The member copy below says what is true for the reader — no new
          bookings — and NOT why, because "hidden" is the stylist's business
          decision and "suspended" is a moderation outcome, and publishing
          either to another member discloses something they did not. An admin
          is the person who decides those, so withholding it from them is
          withholding it from the one reader it is for.

          ⚠️⚠️ AND THIS IS THE SIGNED-IN MEMBER VIEW, NOT THE LOGGED-OUT PAGE
          GOOGLE SEES. That one is a different route reading `public_stylists`,
          which is published-only and has no admin concept in it. So an admin
          reading this is seeing THE DATA as a member would — the bio, the
          treatments, the portfolio, the calendar — and NOT a pixel-faithful
          preview of the public listing. For "is this shop fit to publish" that
          is the right thing. For "what exactly will a search engine show" it is
          not, and nothing here pretends otherwise. */}
      {!p.isPublished && !p.isOwner && p.isAdmin && (
        <p className="mt-4 rounded-lg border border-rose/30 bg-soft-pink px-4 py-3 text-sm text-warm-dark">
          <span className="font-bold">Admin view.</span>{' '}
          This shop is <strong>not published</strong>, so no member can see it and it is absent
          from the public site. Everything below is the data as it stands, including the
          availability section, which members would not be shown.
        </p>
      )}

      {!p.isPublished && !p.isOwner && !p.isAdmin && (
        <p className="mt-4 rounded-lg border border-hairline bg-input-bg px-4 py-3 text-sm text-muted">
          <span className="font-bold text-warm-dark">
            {p.name} isn’t taking new bookings at the moment.
          </span>{' '}
          You can still message them about a booking you’ve already made, and leave a review once
          it’s finished.
        </p>
      )}

      {p.isBlocked && (
        <p className="mt-4 rounded-lg border border-hairline bg-input-bg px-4 py-3 text-sm text-muted">
          You’ve blocked this person, or they’ve blocked you. You can’t message each other.
          If you blocked them, you can undo that in Settings.
        </p>
      )}

      {p.bio && (
        <section className="mt-6">
          <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-muted">About</h2>
          <p className="whitespace-pre-wrap rounded-lg border border-hairline bg-white p-4 text-sm text-warm-dark">
            {p.bio}
          </p>
        </section>
      )}

      {p.categories.length > 0 && (
        <section className="mt-6">
          {/* Written from the stylist's side, so it has to change person when
              someone else is reading it — "Treatments I do" on a stranger's
              profile would read as the viewer's own. */}
          <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-muted">
            {p.isOwner ? 'Treatments I do' : 'Treatments they do'}
          </h2>
          <ul className="flex flex-wrap gap-2">
            {p.categories.map(c => (
              <li key={c} className="rounded-[999px] bg-soft-pink px-3 py-1 text-sm font-bold text-rose">
                {c}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* No calendar on a shop that is not taking bookings: offering days to
          pick from, and then refusing the application, would be worse than
          not offering them. The owner still sees their own.
          ⚠️ AND AN ADMIN SEES IT TOO, on any shop, published or not — this is
          the one conditional that stood between a moderator and the thing they
          are approving. `isAdmin` unlocks VISIBILITY and nothing else: the
          owner-only affordances below and elsewhere on this page stay keyed on
          `isOwner`, so an admin reads this shop and cannot act as it. */}
      {(p.isPublished || p.isOwner || p.isAdmin) && (
      <section className="mt-6">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-xs font-bold uppercase tracking-widest text-muted">Availability</h2>
          {/* ⚠️ THE STANDALONE "Apply for a session" BUTTON WAS HERE AND IS GONE.
              Item 186.

              It linked to /apply with no date and no slot, so it opened the
              wizard on its own date list — a SECOND date-picking surface beside
              the panel. The loader already made the two agree about WHICH days
              are open, so this was never a correctness problem; it was two
              pieces of UI for one choice, which is two places to change and two
              chances for the copy to drift.

              The way in is now the panel: pick a day, then "Apply for this
              time" on the slot you want, which enters the wizard WITH a slot
              rather than asking again.

              ⚠️ THE ROUTE IS UNCHANGED AND STILL WORKS. A bookmarked or shared
              /apply URL with no slot still lands on the wizard's date list,
              which is fed by the same loader — not a dead step. Collapsing that
              to one surface means deleting step 1 and renumbering seven steps
              to six, which touches twelve hardcoded step numbers in a live
              booking flow. That is its own change, not a rider on removing a
              button: done together, a regression in either could not be
              attributed to one of them. */}
        </div>
        {/* ⚠⚠ "NOTHING FREE" RATHER THAN "HASN'T POSTED". Item 196 changed what
            an empty openDates MEANS: a stylist whose slots all lack a treatment
            now has none offered, and telling a model she "hasn't posted
            availability" would be FALSE — she has, and it is the slots that are
            unbookable. This wording is true in every case that empties the list
            — no slots at all, all taken, all already started, all contested, all
            treatment-less — without claiming to know which. */}
        {p.openDates.length === 0 ? (
          <EmptyState title="Nothing free at the moment">
            {p.name} has no times open in the next couple of months. Save them and
            you’ll see when that changes.
          </EmptyState>
        ) : (
          /* grid-cols-[minmax(0,1fr)] on phones for the same reason the
             availability page uses it: without it a single 'auto' column grows
             to its widest unbreakable content and pushes the page wider than the
             screen (audit item 73). */
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
            <div className="max-w-sm">
              <MonthCalendar
                marks={p.openDates.map((d): CalendarMark => ({ date: d, kind: 'open', label: 'Slots open' }))}
                hrefFor={d => `/stylist/${id}?date=${d}`}
                selected={selectedDate ?? undefined}
                minDate={todayIso}
                caption={
                  p.isOwner
                    ? 'Days with slots open. This is what a model sees.'
                    : 'Click a day to see its times and prices.'
                }
              />
            </div>

            {/* ⚠️ RENDERED ONLY ONCE A DAY IS CHOSEN. An auto-selected first day
                would be a decision made for her, and it would mean the panel's
                "Nothing free on this day" could appear before she had clicked
                anything. */}
            {selectedDate && (
              <SlotPanel
                /* ⚠️ Read-only for an admin on a shop no member can see. See
                   SlotPanel's own note: an application against an unpublished
                   shop would be a booking the product could not have produced. */
                readOnly={p.isAdmin && !p.isPublished && !p.isOwner}
                providerId={id}
                stylistName={p.name}
                date={selectedDate}
                slots={p.slots}
                treatments={p.slotTreatments}
              />
            )}
          </div>
        )}
      </section>
      )}

      {(p.portfolio.length > 0 || p.pendingPortfolio.length > 0) && (
        <section className="mt-6">
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h2 className="text-xs font-bold uppercase tracking-widest text-muted">Work</h2>
            {p.isOwner && (
              <Link href="/portfolio" className="text-sm font-bold text-rose hover:underline">
                Manage portfolio
              </Link>
            )}
          </div>
          {/* Fixed aspect ratio so an image and a video tile occupy identical
              space — no layout shift if video is ever enabled. */}
          {p.portfolio.length > 0 && <PortfolioGallery items={p.portfolio} stylistName={p.name} />}

          {p.pendingPortfolio.length > 0 && (
            <div className="mt-4">
              <p className="mb-2 text-xs text-muted">
                Waiting to be reviewed — only you can see these. They appear on your profile once
                approved.
              </p>
              <div className="opacity-60">
                <PortfolioGallery items={p.pendingPortfolio} stylistName={p.name} />
              </div>
            </div>
          )}
        </section>
      )}

      <section className="mt-6">
        <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-muted">Reviews</h2>
        {p.reviews.length === 0 ? (
          <EmptyState title="No reviews yet">
            Reviews appear here once a treatment has been completed.
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {p.reviews.map(r => (
              <li key={r.id} className="rounded-lg border border-hairline bg-white p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-warm-dark">{r.reviewerName}</span>
                  {r.rating != null && (
                    <span className="text-sm text-muted" aria-label={`${r.rating} out of 5`}>
                      {'★'.repeat(r.rating)}{'☆'.repeat(Math.max(0, 5 - r.rating))}
                    </span>
                  )}
                  <span className="ml-auto text-xs text-muted">
                    {new Date(r.createdAt).toLocaleDateString('en-GB', {
                      day: 'numeric', month: 'short', year: 'numeric',
                    })}
                  </span>
                </div>
                {r.comment && <p className="mt-2 text-sm text-warm-dark/90">{r.comment}</p>}
                {r.tags && r.tags.length > 0 && (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {r.tags.map(t => (
                      <li key={t} className="rounded-[999px] bg-input-bg px-2 py-0.5 text-xs text-muted">{t}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
