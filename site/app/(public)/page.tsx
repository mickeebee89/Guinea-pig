import Image from 'next/image'
import Link from 'next/link'
import type { Metadata } from 'next'
import { FeaturedStylists } from '@/components/FeaturedStylists'
import { RoleGate } from '@/components/RoleGate'
import { SITE_TAGLINE } from '@/lib/site'

export const revalidate = 3600

export const metadata: Metadata = {
  alternates: { canonical: '/' },
  // ⚠️ THIS IS THE TEXT UNDER THE LINK ON FACEBOOK, which is where two thirds
  // of December's visitors came from. It has one job: say what the swap is and
  // that joining costs nothing, before anyone clicks.
  description:
    'Stylists need people to practise on. Models want the treatment without the salon price. Cavy puts the two in touch — free for both sides, nothing to pay us, UK wide.',
}

// A real sequence, so numbering it is honest. If these were three unordered
// benefits they would not be numbered.
const STEPS = [
  {
    n: '1',
    title: 'Find each other',
    // ⚠️ "Stylists post when they need someone" was a claim about habit.
    // Measured 30 Oct 2026: one real stylist has ever posted one slot. The
    // sentence now says what a stylist DOES rather than what they routinely do,
    // which is true on day one and stays true as it fills up.
    // ⚠️ "verified stylists" DROPPED 18 Nov 2026. A shop publishes without a
    // passed ID check since `verification_required_to_publish` went false, so
    // the homepage was describing every stylist on the site as verified when
    // some are not. The badge is still real and still shown per stylist; the
    // blanket claim is the part that stopped being true.
    body: 'Models browse stylists nearby and see what they’re practising. Stylists post the times they’re looking for someone.',
  },
  {
    n: '2',
    title: 'Agree it in chat',
    // ⚠️ "All inside the app" — there is no app anyone can install. Mobile is
    // mothballed and was never published to either store, so this told a web
    // visitor to go somewhere that does not exist. The chat is the real place
    // and naming it is more useful than naming a surface.
    body: 'Sort out what the treatment involves, when, where, and what — if anything — it costs. All in the chat, before anyone travels.',
  },
  {
    n: '3',
    title: 'Turn up and glow',
    // ⚠️ "Both of you" rather than "You". These three steps are read by both
    // sides of a two-sided site, and the old wording addressed the model and
    // described the stylist in the third person — so a stylist reached the end
    // of the explanation and found themselves the service rather than a
    // participant.
    body: 'The stylist gets the practice and the photos for the portfolio. The model gets the treatment. Both of you came out ahead.',
  },
]

export default function Home() {
  return (
    <>
      {/* ⚠️⚠️ THE MOBILE HERO WAS HALVED ON 5 Dec 2026, AND THE REASON IS A
          MEASUREMENT, NOT A STYLE OPINION. Rendered at 360x760 — the shape of
          the phone two thirds of December's visitors arrived on — the old
          spacing put the first sign-up card at 916px. That is a full screen
          and a quarter below the fold, on a page where the measured behaviour
          is one pageview and leave: 92 visitors, 2 of whom reached /sign-up.
          Nobody was choosing not to sign up. They were never shown the choice.

          Every reduction here is mobile-only and the `sm:` values are the
          desktop page unchanged, because desktop was never the problem. */}
      <section className="mx-auto max-w-3xl px-6 pb-2 pt-6 text-center sm:pb-4 sm:pt-20">
        {/* Mascot and wordmark share one pink disc so they read as a single
            lockup rather than an icon with a caption. The h1 lives inside the
            circle, so the page still has exactly one top-level heading and the
            image stays decorative (alt=""). */}
        <div className="mx-auto grid size-28 place-items-center rounded-full bg-soft-pink sm:size-52">
          <div className="flex flex-col items-center">
            <Image
              src="/guinea-pig-logo.png"
              alt=""
              width={208}
              height={208}
              priority
              className="size-14 object-contain sm:size-24"
            />
            <h1 className="-mt-1 font-display text-3xl leading-none text-rose sm:text-5xl">
              Cavy
            </h1>
          </div>
        </div>

        <p className="mt-4 font-display text-lg text-warm-dark sm:mt-5 sm:text-2xl">{SITE_TAGLINE}</p>

        <p className="mx-auto mt-4 max-w-xl leading-relaxed text-warm-dark/80 sm:mt-8 sm:text-lg">
          Stylists need people to practise on. Models want the treatment without the salon price.
          Cavy is where the two of you find each other — and that’s all it is.
        </p>

        {/* ⚠️⚠️ THE FREE LINE SITS ABOVE THE FOLD BECAUSE OF WHAT THE NUMBERS
            SAID. Over 1–5 Dec 2026, 92 visitors landed here and 2 reached
            /sign-up. Two thirds came from Facebook on a phone, and the page
            they met opened on a swap with no word about price until a link
            two screens down that read "What it costs". On a marketplace,
            silence about money is not neutral — it reads as a catch being
            saved for later.

            ⚠️ AND IT IS CAREFULLY NOT "EVERY TREATMENT IS FREE", which would
            be the easy version and a lie by the first paid slot. Cavy charges
            nobody anything: no joining fee, no subscription, no commission, no
            cut of a booking. The TREATMENT price is the stylist's to set per
            slot, and many are free. Both halves are said here, in that order,
            because the first is the unqualified promise and the second is the
            thing a visitor would otherwise feel they had been let into
            slowly. */}
        <div className="mx-auto mt-5 max-w-xl rounded-lg border border-hairline bg-white/70 px-5 py-4 sm:mt-7">
          <p className="font-display text-xl leading-snug text-warm-dark sm:text-2xl">
            Free for stylists. Free for models.
          </p>
          <p className="mt-2 text-sm leading-relaxed text-warm-dark/80 sm:text-base">
            No joining fee, no subscription, no commission. Cavy takes nothing from either
            side — it’s just a place to find each other. The stylist sets the price on each
            slot, and plenty are free.
          </p>
        </div>

        <p className="mt-4 text-xs font-bold uppercase tracking-[0.16em] text-rose sm:mt-6 sm:text-sm">
          Now open in the UK
        </p>
      </section>

      <section className="mx-auto max-w-3xl px-6 py-6 sm:py-10">
        <RoleGate />
      </section>

      <section className="border-y border-hairline bg-white/60">
        <div className="mx-auto max-w-5xl px-6 py-16">
          <h2 className="font-display text-3xl text-warm-dark">How it works</h2>
          <ol className="mt-8 grid gap-8 sm:grid-cols-3">
            {STEPS.map((step) => (
              <li key={step.n}>
                <span className="font-display text-4xl text-rose/30">{step.n}</span>
                <h3 className="mt-1 font-display text-xl text-warm-dark">{step.title}</h3>
                <p className="mt-2 text-muted">{step.body}</p>
              </li>
            ))}
          </ol>
          <Link
            href="/how-it-works"
            className="mt-6 inline-flex min-h-11 items-center font-bold text-rose underline decoration-rose/30 underline-offset-4 hover:decoration-rose focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose"
          >
            {/* ⚠️ WAS "What it costs, and what stylists ask for" UNTIL 5 Dec
                2026. On a page that has just promised Cavy is free, a link
                opening with "What it costs" reads as the small print arriving
                — it put a doubt in front of the one person who was still
                reading. The page it points at is unchanged and still explains
                slot prices and what a stylist asks of a model; this says so
                without implying a bill. */}
            How a swap actually works
          </Link>
        </div>
      </section>

      {/* Renders nothing until there are published stylists. */}
      <FeaturedStylists />
    </>
  )
}
