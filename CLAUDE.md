# Cavy — Project Context

> **Brand:** the app is **Cavy** (App Store subtitle "Hair & Beauty Models", tagline
> "Be the guinea pig, get the glow."). **The legal entity is unchanged — Guinea Pig
> App Ltd.** Cavy is a trading name, so Terms, Privacy, the data controller and any
> company details must still read *"Cavy is a trading name of Guinea Pig App Ltd,
> registered in England & Wales, company no. 17272796."*
>
> The git repo, the local folder path and the `guineapigapp.co.uk` domain all keep
> the old name on purpose — renaming them buys nothing and breaks links. The tagline
> keeps the phrase "guinea pig" deliberately, and the mascot is still a guinea pig
> (a cavy *is* a guinea pig). So never blanket find-and-replace this repo.

**Where things stand right now — what blocks launch, what does not, what is dated — is in `HANDOVER.md` at the repo root.** This file holds only what does not change.

_This file is read automatically at the start of every Claude Code session. It holds durable context only — how I work, the stack, identifiers, and schema truths. Session state (what's done, what's next) lives in chat, not here._

---

## How to work with me

- **Be a root-cause-first coder.** Fix the first cause in a chain, not the symptom. If something needs a pivot, pivot — don't tinker. Aim for elegant code.
- **Format:** terse, numbered, **copy-paste-ready** command/SQL blocks. One task at a time. Minimal forward-planning — don't stack five future steps.
- **Plain English, always.** Explain in plain language; the first time a technical term comes up, define it in a few words. When reporting a bug, lead with one plain sentence saying what breaks for the user — then the technical detail.
- **When I have a choice to make, lay the options out as a short numbered list** so I can pick one.
- **Always remind me to add haptic feedback** when we build a new screen or interaction **in `mobile/`**. Not on web: `navigator.vibrate` doesn't exist on iOS Safari at all and is a no-op on desktop, so it only ever reaches Android mobile-web — and a buzz nobody asked for isn't what "the web works without the app" means. Web haptics were added to `/shop` on 12 Aug and removed on 14 Aug for exactly this reason. The rule was written for expo-haptics, where the platform makes it real.
- **Recurring trap — stale Metro bundles mask fixes.** After ANY mobile change, reload with `npx expo start -c --dev-client` before concluding a fix failed. Never declare a fix broken off a stale bundle.
- Prefer **plan mode** for anything non-trivial: investigate the repo read-only, show me the plan, let me approve, then build.

## Who does what — Claude Code and the chat Claude (28 Nov 2026)

**Micky is not a relay, and that is the point of this section.** Until now a
change meant: chat writes a prompt, Micky pastes it into Code, Code reports,
Micky pastes the report back. Four hops per step, all of them his. He asked for
that to stop. Small technical decisions get settled between the two Claudes;
only things that change **what users see** — copy, pricing, what gets emailed,
what appears on a page or a profile — go to him.

**The chat Claude now has its own hands.** A Supabase MCP connector (SQL and
migrations, applied directly) and its own clone of this repo through GitHub,
which it commits and pushes to `main` from. It does not need Code to place a
file, run a repo check, or push.

**So the split is by capability, not by seniority:**

| | |
|---|---|
| **Either, whoever has it in hand** | migrations and all SQL, repo files, the `scripts/check-*` suite that needs no key, commits and pushes to `main` |
| **Code only — needs this machine or an interactive login** | `npx supabase login`; `npx expo start -c --dev-client`; `npx supabase functions deploy`; anything reading `SUPABASE_SERVICE_ROLE_KEY` (`check-queries`, `migration-status`); `next build` against local `node_modules` |

⚠️ **DO NOT ASK MICKY TO RUN SOMETHING EITHER OF YOU CAN RUN.** That was
already a rule in this file for Code alone; it now covers handing him output to
carry somewhere else, which is the same failure wearing a different hat.

⚠️ **AND DO NOT BOTH BUILD THE SAME MIGRATION.** On 27 Nov the chat Claude
applied an 0118 directly through the connector while Code was independently
writing its own 0118 from the same brief. Two files, one number. Code's was the
better-written of the two and had to be discarded anyway, because the applied
one wins and Code's guard block — correctly — refused to run against a database
whose predicate had already been widened. The existing rule was *do not give a
prompt while pending SQL could change it*; the inverse now holds too: **do not
start work the other one is already doing.** Whoever picks a migration number
says so before writing it.

⚠️ **TYPES NO LONGER NEED A HUMAN.** `gen-supabase-types.mjs` took the Supabase
CLI's interactive login as its only source, so the whole repo half of a change
could be written, checked and pushed with `check-types-freshness` still red,
waiting on one command from Micky. It now also accepts
`--from <file>`, which the connector can fill:

    node scripts/gen-supabase-types.mjs --applied <version> --from types.ts

The stamping, the `--applied` validation and the three destinations are shared
by both routes. Only the source of the text differs.


## Stack & paths

- **⚠️ MOBILE IS MOTHBALLED — WEB ONLY (6 Oct 2026).** React Native / Expo
  (Android-first, iOS planned), Expo Router, EAS. Runs via Metro tunnel on my
  phone. **Never published or submitted to either store**: `HANDOVER.md`'s
  "Blocking a store submission" says IAP and the CSAE wording "stop a mobile
  build going out", `versionCode`/`buildNumber` are still 1, and only the
  `development` and `preview` profiles (both `distribution: internal`) are
  configured. A Play Console *entry* exists — the CSAE declaration was filed
  against it — which is a console record, not a build.

  **⚠⚠ SO SWEEPS AND COUNTS MUST SAY WHICH HITS ARE MOTHBALLED, NOT INCLUDE
  THEM SILENTLY.** "Nine readers of `providers.is_verified`" on 6 Oct was
  really **five live and four dormant**, and the undifferentiated number
  changed how the work read: a live nine-site change is a deploy risk, a live
  five is not. Report `live / dormant`, both numbers, every time.

  The same applies in reverse: a defect only in `mobile/` is **not a live
  defect**, and calling it one spends attention that `site/` and `admin/` have
  a claim on.
- **Backend:** Supabase (Postgres / auth / storage / realtime), project `ptluekkhiopowuyvkgnd`.
- **Admin:** Next.js 16.2.7 / Vercel (App Router, Turbopack).
- **Payments:** Stripe — **LIVE since 17 Jul 2026, not TEST.** Real cards are
  charged. The test card below only works against a client deliberately pointed
  at test keys. This line said TEST until 24 Aug 2026, which is exactly how
  someone ends up exercising a card flow against real money.
- **Media:** Supabase Storage — buckets `profile-pics`, `model-photos`,
  `portfolio-photos`, `verification-selfies`. Cloudinary is named in older notes
  and is called by no code in any of the three apps.
- **Email:** Supabase Auth SMTP via Resend, sending from
  **`no-reply@cavybeauty.com`, sender name "Cavy"** — moved 20 Sep 2026 and
  verified by a real signup email (audit item 62). Host, port and credentials
  unchanged. `guineapigapp.co.uk` stays verified in Resend, so reverting is one
  field. `support@cavybeauty.com` forwards to `guineapig.app@gmail.com` through
  Cloudflare Email Routing, one rule, catch-all off — so `no-reply@` receives
  nothing. The five auth templates use `token_hash` links to
  `cavybeauty.com/auth/confirm` and `/auth/reset`, not `{{ .ConfirmationURL }}`,
  so links work on any device. The live templates are plain HTML, not what
  `supabase/email-templates/build.mjs` builds.
  ~~`no-reply@guineapigapp.co.uk` — not yet moved to cavybeauty.com.~~
  *Superseded 20 Sep 2026; kept so the old value is recognisable in older notes.*
  **Support address: `support@cavybeauty.com` everywhere since 21 Sep 2026** —
  `SUPPORT_EMAIL` in `site/lib/site.ts` (web and all legal documents) and in
  `mobile/src/constants/support.ts`; change both together. The old address still
  works. ~~Support addresses in both apps still read `support@guineapigapp.co.uk`,
  which still works; moving them is a separate decision.~~ *Superseded 21 Sep 2026.*
- **Repo:** github.com/mickeebee89/Guinea-pig — commit direct to `main`.
- **Repo root (Windows):** `C:\Users\micky\Documents\Guinea-pig` — **no app lives at the root.**
  Three sibling apps: `admin\` (Next.js console), `site\` (public website), `mobile\` (Expo).
  Each has its own `package.json` and `node_modules`; there is no workspace linkage.
  The admin app moved out of the root on 7 Aug 2026 — while it sat there, its `proxy.ts`
  auth gate was being compiled into the site's build and nearly shipped a login wall on
  the public website.
- **Run mobile:** `cd C:\Users\micky\Documents\Guinea-pig\mobile` then `npx expo start -c --dev-client`.
- **Deploy an edge function:** from repo ROOT, `npx supabase functions deploy <name>` (the "Docker not running" warning is harmless).
  **⚠️ THE FLAG IS NOT OPTIONAL AND IT IS NOT A STYLE CHOICE. There is no `supabase/config.toml`** (confirmed by `ls` and a repo-wide `find`, 3 Oct 2026), so nothing declares these settings: **the posture of a function is decided by whoever types the deploy command.** Omit `--no-verify-jwt` on a function that needs it and the gateway demands a JWT its caller never sends — it fails with **nothing on screen**, which is the hardest failure in this system to notice (item 153).

  **The table below is a lookup, not a question.** Read from `npx supabase functions list` on 3 Oct 2026 at 23:34 UTC:

  | function | `verify_jwt` | deploy flag | why |
  |---|---|---|---|
  | `send-email` | **false** | **`--no-verify-jwt`** | called by the `notify_email` trigger via `pg_net`, carrying `x-email-secret` — not a JWT |
  | `send-push` | **false** | **`--no-verify-jwt`** | same shape: a trigger through `pg_net` with a shared secret |
  | `stripe-webhook` | **false** | **`--no-verify-jwt`** | Stripe calls it; it authenticates by signature, not JWT |
  | `stripe-payment` | true | *(none)* | called by a signed-in member from the app |
  | `delete-account` | true | *(none)* | called by a signed-in member from Settings |
  | `purge-selfies` | **true** | *(none)* | ~~header does not say either way~~ **answered 3 Oct 2026: it is `true`.** Previously a stated unknown in this file |

  ⚠️ **A FALSE `verify_jwt` IS NOT AN OPEN ENDPOINT, PROVIDED THE FUNCTION CHECKS ITS OWN SECRET.** `send-email` does, at line 349 of the deployed source — `x-email-secret` compared to `EMAIL_HOOK_SECRET`, 403 on mismatch, 500 if unconfigured, and the check sits **before** the work rather than after it. If you ever add a `--no-verify-jwt` function, that gate is the thing that makes the posture defensible rather than merely intended.

  ⚠️ **`waitlist-signup` IS NOT DEPLOYED.** This file instructed `--no-verify-jwt` for it; it is not among the six functions that exist. The waitlist route was removed on 22 Sep 2026 (item 71) and the function went with it. Kept visible rather than deleted so the old instruction is recognisable in older notes.

  **After any deploy, prove it landed** — `npx supabase functions download <name>` and diff against the repo copy, plus `functions list` for the version and the flag. The version proves the deploy; the diff proves *what* deployed; the flag proves the posture did not move. A deploy is not done until that diff is clean (item 146).

## Key identifiers

- **Admin access = a row in the `admins` table** (keyed to the immutable `auth.users.id`); enforced server-side by `proxy.ts` (`is_admin()` on every route) + RLS. **Two admins:** a **dedicated console admin, `admin@guineapigapp.co.uk`, `8788ed3d…`**, meant as the primary, plus **Micky B `ff06d568…`**, meant as break-glass backup. **⚠️ Both halves of that are false in practice (read from the database 10 Sep 2026 — audit items 34 and 35):** (1) this file said the dedicated admin is *never an app user*; it has a `public.users` row with `role = 'model'`, and how it got one is not established. (2) It made **2 of 30** logged verification decisions, all on 26–27 Jul, last sign-in 26 Jul. **Micky B made 28** — break-glass became the normal path by drift, and that account also holds a provider profile in the product it moderates. Intent unchanged: never sign the dedicated admin into the mobile app; never delete its auth user (`admins.user_id` cascades). Do not rely on "the console admin has no app account" in any code or migration — `0036` did, and was right about the fix for the wrong reason.
- **"Micky B" (provider/app + backup admin):** user_id `ff06d568-8936-45fa-ad5f-0b88c150ec30` (micky.buckfield@gmail.com); `providers.id` `49d40aae-a830-41d1-bca8-0fbdb2695455`.
- **Model test acct:** `b0df9c2f-02c5-4fef-afb0-9b184c3b9130` (micky.buckfield@hotmail.co.uk — subscribed + verified).
- **Provider test acct** `nahitih259@bevriz.com`: user_id `517c2853-50bb-4e8f-87fe-d79311bc37c0`.
- **Palette — `mobile/src/constants/Colors.ts` is canonical, read it rather than
  trusting this list.** This file carried the pre-restyle GOLD palette until
  24 Aug 2026, in which `roseDark` was a gold (`#A8862E`) — every value was
  wrong, so anyone following it built gold UI into a pink app. Current: rose
  `#DB4B86`, roseDark `#C23A71`, softPink `#FFE3EF`, pinkVibrant `#DB4B86`,
  cream `#FFF7FA`, warmDark `#2B2531`, muted `#6E6675`, inputBg `#FFF0F6`,
  border `#F6E1EA`.

## Schema anchors (verified against live DB)

- **The word boundary: user-facing text says "booking", the data layer says `sessions`, and the query layer is where they meet.** Above it (URLs, nav, headings, copy) it is a booking; below it (tables, RPCs, RLS) it is a session. The web route was renamed `/sessions` → `/bookings` on 2 Sep 2026 with a permanent redirect; the path is the constant `BOOKINGS_PATH` in `site/lib/routes.ts` and every call site imports it, because two of the five call sites were `revalidatePath()` and a missed one serves stale data silently rather than 404ing. **Mobile still routes to `/(app)/sessions` and should be left that way** — that is an Expo Router path inside the app binary, nothing links between the two, and renaming it would be churn with a chance of breaking a `router.push`. The two clients use different words for the same screen on purpose.
- Bookings are `sessions` (**not** `bookings`). Model in a session = `model_user_id` (a `model_id` col also exists). Provider owner = `providers.user_id`; session → provider via `provider_id` → `providers.id`. All are `auth.users` ids.
- **`public.users.id` → `auth.users(id)`, `ON DELETE NO ACTION`** (migration `0003`, 8 Aug 2026). Deleting the auth user does NOT cascade `public.users` — **delete the profile row first, or the auth delete is refused.** `delete_account_data` and `teardown.mjs` both already do. NO ACTION rather than CASCADE deliberately: cascading would reach seven FKs into `public.users`, two of them moderation evidence. CASCADE-from-users children hang off `public.users`.
- **Reports survive account deletion, de-identified** (migration `0004`). `reports.reporter_id`/`reported_id`/`session_id` are `ON DELETE SET NULL`; the durable identity is `reported_name` + `reported_email_hash` (SHA-256, also the ban-evasion signal). `reports` is append-only for 6 years (`0006`), purged by `run_retention_purge` (`0005`, monthly cron `retention-purge`). **Do not add a `reports` delete to any cleanup script** — it will be refused.
- **Retention is enforced, not just promised.** Consents, moderation actions and reports are all deleted at 6 years by `run_retention_purge`; every run is recorded in `retention_runs` and surfaced on the admin dashboard. `cavybeauty.com/delete-account` states that period, so removing the job makes a published policy false.
- **`blocks`** table: `blocker_id`, `blocked_id` (both FK users, ON DELETE CASCADE), unique on the pair. Mutual block = either direction.
- Messages: body column is **`messages.body`** (not `content`). British spelling: **`colour_hex`**. There is **no `profiles` table**. Admin status lives in the **`admins`** table. Model profile data lives in **`model_attributes`**.
- **Subscriptions.** `users.subscription_status` is CHECK-constrained to **`none | trialling | active | cancelled | cancelling`** (British spelling). `'none'` means no subscription — **NOT `'free'`**, which the code wrote unchecked for weeks and which the constraint rejects. `subscriptions.status` is a different column with a different vocabulary and does permit `expired`. **Never write either table directly: call `apply_subscription_state(...)`**, which writes both in one transaction so they cannot disagree (migrations `0023`–`0025`). This was already documented in `mobile/notes.md` and was not found there; it is repeated here because this file is the one that is actually read at the start of a session.
- **RLS:** use the `authenticated` role. RESTRICTIVE policies AND with permissive ones — a RESTRICTIVE INSERT still needs a matching permissive INSERT to exist. `public_profiles` is the usual path for cross-user reads if users RLS blocks a direct read.

## Payments / pricing (**LIVE since 17 Jul 2026** — real cards are charged)

- Provider: **£14.99 one-off** verification (first 100–200 free — "Founding Providers"). Model: **£4.99/mo** subscription.
- **Provider is PAY-FIRST:** Get Verified → pay £14.99 → selfie → admin approves → unlock (`is_verified` + `is_published`). Provider entry points: provider-dashboard + settings.
- **Model has NO standalone verification entry.** Browsing/search is FREE and open (no gate). The £4.99/mo subscribe **and** the identity selfie happen together **only at apply-time** (apply-gate in `apply-session.tsx`: subscribe-first → selfie). Model needs active subscription AND identity verification to apply. (The old model "Get verified" buttons were removed — they created stranded verified-but-unsubscribed accounts.)
- **A stylist can only be verified once the £14.99 fee is settled** — a
  `verification_payments` row, or `is_founding_provider`, or `provider_fee_waived`
  (`provider_fee_settled()`, migration `0045`, audit item 56). Both admin paths
  refuse with SQLSTATE `CV002`: the queue's approve and the Users/Providers Verify
  button. Declining is never gated. To let a stylist in free, waive the fee first
  (Users → Free fee), then approve. Models have no fee to settle. *0045 applied
  and verified 22 Sep 2026 (item 56, closed).* ~~*Until the migration ledger shows
  0045 applied, this is not yet true.*~~
  ~~Admin `approve()` unlocks unconditionally (free-account override).~~
  *Superseded by 0045 for stylists, 22 Sep 2026.*
- Test card: `4242 4242 4242 4242`, exp `12/34`, CVC `123`.

---

## App Store / Play compliance (rules to audit against)

Durable store requirements this app must meet. **Live pass/fail status lives in the handover doc, not here** — this is the rulebook + where each is handled, so "does it comply?" can be checked against the code.

- **In-app account deletion** (Apple 5.1.1(v), Play) — required for any app with accounts. → `delete-account` edge function + Settings → Delete account (`settings.tsx`).
- **UGC safety** (Apple Guideline 1.2, Play UGC policy) — apps with user-generated content need ALL of: (a) **block** abusive users, (b) **report** content/users, (c) **moderation** / act on reports, (d) a **consent/EULA**. → block + report in chat (`blocks` table + mutual-block filtering across surfaces), `admins` moderation, per-application `ConsentGate`.
- **Age gate + terms acceptance** at signup — 18+ confirmation AND agree-to-Terms/Privacy, both required to create an account. → two required checkboxes in `src/screens/auth/SignupScreen.tsx` (records `age_confirmed` + `terms_accepted` in `auth.users` metadata). NB signup renders `src/screens/auth/*` via `AppEntry`, not `app/(auth)/*`.
- **iOS permission usage strings** — camera, photo-library, location need Info.plist descriptions. → `app.json` via the `expo-image-picker` + `expo-location` plugins.
- **Privacy** — a working Privacy Policy + data-collection disclosure (Apple privacy labels / Play Data Safety). Identity selfies = special-category data (needs a retention policy + UK ICO registration). Legal links in `settings.tsx` → `guineapigapp.co.uk/{terms,privacy,community}` (those pages must actually serve live content).
- **⚠️ IAP — the #1 rejection risk (UNRESOLVED).** Apple requires **in-app purchase** for digital subscriptions/unlocks consumed *in the app*. The model **£4.99/mo sub** and provider **verification fee** use **Stripe** and unlock in-app features (apply / publish) — a grey zone: Apple permits external payment only for real-world goods/services consumed *outside* the app (the beauty treatment qualifies; the in-app digital unlock may not). **Decide before iOS submit — consider asking Apple App Review directly.** Play is more lenient but confirm.
- **Login:** email/password only (no third-party social login) → Sign in with Apple not required.

---

_Not in this file on purpose: session progress, the compliance "RED" gate status, and the launch checklist. Those change constantly and are tracked in chat / the handover doc, so they don't belong in persistent context._
