// Supabase Edge Function — send-email
//
// Email for the eight events a web-only member would otherwise never hear
// about. Called by DB triggers (pg_net) on `notifications` INSERT and, for
// chat, from tg_message_push. Audit item 74, migration 0047.
//
// Deploy: supabase functions deploy send-email --no-verify-jwt
//   --no-verify-jwt because the caller is a database trigger, which carries the
//   shared secret in a header instead of a JWT. Same as send-push.
//
// Secrets it needs (edge-function secrets, never in this file):
//   RESEND_API_KEY     a restricted key: Sending access, cavybeauty.com only
//   EMAIL_HOOK_SECRET  the shared secret the triggers send
//
// ── THE SHARED SECRET INSTALLS ITSELF ──────────────────────────────────────
// push_hook_secret had to be pasted into two places, and the live value ended
// up in pg_proc (audit item 36). Here nobody holds the value: POST
// {"kind":"install-secret"} with the service-role key and this function writes
// its own EMAIL_HOOK_SECRET into Vault through install_email_hook_secret().
// The secret never appears on a screen or in a shell history.
//
// "with the service-role key" is checked by ASKING, not by matching text — see
// isServiceRole() below, and audit item 74 for the day that distinction cost.
//
// ── WHAT IT WILL NOT DO ────────────────────────────────────────────────────
//   * It never writes `notifications` or `messages`. An email cannot cause an
//     email.
//   * It never takes a recipient address from the caller. The address is looked
//     up from users.email by user_id, so a forged payload cannot redirect mail.
//   * It never puts a chat message's text in an email. The email says a message
//     is waiting; the message stays in the app, where block and report are.
//   * Resend open and click tracking stay OFF. The Privacy policy says there is
//     no tracking, and this is one of the places that could make that false.

import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
// Said once, loudly, at start-up: without it every database call below fails,
// and the reason would otherwise arrive as an unrelated PostgREST message.
if (!SERVICE_KEY) console.error('[send-email] SUPABASE_SERVICE_ROLE_KEY is not injected — every database call will fail.')

const db = createClient(SUPABASE_URL, SERVICE_KEY)

const SITE = 'https://cavybeauty.com'
const FROM = 'Cavy <notifications@cavybeauty.com>'
const REPLY_TO = 'support@cavybeauty.com'
/** One email per conversation per hour, however many messages arrive. */
const CHAT_THROTTLE_MINUTES = 60

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-email-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// ── The copy ────────────────────────────────────────────────────────────────
//
// The notification's own title and body are reused, because they have already
// been written and reviewed once (0028, 0029, 0030, the admin console). The
// email adds a subject, a sentence of context, and where to go. Nothing here
// invents a second voice for the same event.

/**
 * `why` is the footer's FIRST SENTENCE, and only a type that can do better
 * than the default sets it.
 *
 * ⚠️ THE DEFAULT EXPLAINS NOTHING, which is why this field exists. "You're
 * getting this because you have a Cavy account" is true of every email Cavy
 * sends, so for a notice about a stylist a member has never heard of it gives
 * no reason at all — an unfamiliar name in the subject and no explanation
 * underneath is the shape of mail people mark as spam.
 *
 * It replaces that one sentence. The Settings link, the unsubscribe link and
 * the "we'll still email you about your account itself" line are untouched.
 */
interface Copy { subject: string; heading: string; cta: string; path: string; why?: string }

/** Said when a type has nothing more specific to offer. */
const WHY_DEFAULT = 'You’re getting this because you have a Cavy account.'

function copyFor(
  type: string,
  title: string,
  sessionId: string | null,
  data: Record<string, unknown> | null,
): Copy {
  const bookings = '/bookings'
  switch (type) {
    case 'session_applied':
      return { subject: 'Someone applied for your session', heading: 'You have a new application',
        cta: 'View the application', path: bookings }
    case 'session_accepted':
      return { subject: 'Your booking is confirmed', heading: 'Your booking is confirmed',
        cta: 'View the booking', path: bookings }
    case 'session_declined':
      return { subject: 'Your booking wasn’t accepted', heading: 'Your booking wasn’t accepted',
        cta: 'Find another stylist', path: '/browse' }
    case 'session_cancelled':
      return { subject: 'A booking has been cancelled', heading: 'A booking has been cancelled',
        cta: 'View your bookings', path: bookings }
    case 'verification':
      return /not approved/i.test(title)
        ? { subject: 'Your ID check wasn’t approved', heading: 'Your ID check wasn’t approved',
            cta: 'Try again', path: '/verify' }
        : { subject: 'You’re verified', heading: 'You’re verified', cta: 'Open Cavy', path: '/dashboard' }
    case 'payment_failed':
      return { subject: 'We couldn’t take your £4.99 payment', heading: 'Your last payment didn’t go through',
        cta: 'Check your membership', path: '/settings' }
    case 'admin_warning':
      return { subject: 'A warning from Cavy', heading: 'A warning from Cavy',
        cta: 'Read it in full', path: '/notifications' }

    // ⚠️ THE SUBJECT IS FIXED AND THE NAME IS IN THE BODY, DELIBERATELY.
    // `tg_favourite_notify` builds the title, and `notifications` is closed to
    // direct INSERT, so the title IS trustworthy — admin_broadcast relies on
    // exactly that. It is still kept out of the subject line here: a subject
    // is the one string a person sees before deciding whether this is real,
    // and there is no reason to put another member's name there when the body
    // carries it one line later. session_applied makes the same choice.
    //
    // ⚠️ "Post some times" IS THE CTA BECAUSE THERE IS NOWHERE TO SEE
    // FAVOURITES. No /favourites route exists, and the dashboard's Favourites
    // panel is the MODEL's list of stylists SHE saved — checked, not assumed.
    // Sending her to look for a list she cannot find is the "'3' next to a
    // list of four" failure in another form.
    //
    // ✅ AND IT CLOSES A REAL LOOP: posting availability notifies her
    // favouriters through new_availability, and a model's own dashboard
    // already promises "we'll tell you when they post new times".
    case 'shop_favourited':
      return { subject: 'Someone saved your shop', heading: 'Someone saved your shop',
        cta: 'Post your times', path: '/availability' }

    // ⚠️⚠️ THIS TYPE WAS DELIBERATELY NOT EMAILED UNTIL 0116, and 0047's reason
    // was good: "a mass send — one per favouriter — so an email each is an
    // interruption per stylist post". Two things changed, both measured:
    //
    //   * 0116 debounces it to ONE PER STYLIST PER MODEL PER DAY, in the
    //     database (availability_notices_one_per_day). "Per post" was the
    //     interruption 0047 feared and it no longer exists.
    //   * The audience is now bounded and known: the largest in the product is
    //     21 models, and 60 notices if all nine published shops posted on the
    //     same day. "A mass send" meant unbounded.
    //
    // ⚠️ THE SUBJECT IS THE ROW'S TITLE, WHICH CARRIES THE SHOP NAME — the
    // same exception stylist_invite makes to the "names stay out of subjects"
    // rule, for the same reason, and with the same mitigation: the title is
    // 'New times with ' || name ("at" until 0118 — four of nine shops are a
    // person's name and "at Nadia" is wrong), so OUR words come first and a
    // crafted shop name cannot make the line read as a message from us.
    // ⚠️ THIS IS A COMMENT ONLY AND NEEDS NO DEPLOY: the title is built in the
    // database and this function uses the row's. notifications is closed
    // to direct INSERT (notifications_insert_denied, 0101), so only that one
    // function writes this title.
    //
    // ⚠️ THE CTA GOES WHERE THE SLOTS ARE. The body lists the actual times,
    // treatments and prices, so the one thing she needs next is the shop. The
    // fallback exists for the 82 rows written before 0116, whose `data` may
    // predate the provider_id (item 143); 0116 always writes it.
    // ⚠️⚠️ AND IT IS THE ONE TYPE THAT SAYS WHY IT ARRIVED. See `why` on Copy:
    // the default footer sentence explains nothing, and this is the notice
    // where that matters most, because the shop's name may mean nothing to her.
    //
    // ⚠️ THE REASON IS READ FROM THE ROW, NOT ASSUMED. The audience is a UNION
    // of favourites and distance, so a fixed "this stylist works near you"
    // would be FALSE for a favouriter who lives further away — measured on
    // 26 Nov 2026: Taty Tint's one favouriter is outside the ten miles and is
    // in the audience anyway. 0117 writes `data.reason` per recipient.
    //
    // ⚠️ THE FALLBACK IS THE DEFAULT SENTENCE, NOT A GUESS. The 82 rows written
    // before 0116 carry no reason, and nor does anything written between 0117
    // and this deploy. Guessing 'nearby' for those would tell somebody we
    // matched her on a location we never checked. No reason means no claim.
    case 'new_availability': {
      const id = data?.provider_id
      const subject = title.trim() !== '' ? title.trim() : 'New times on Cavy'
      const reason = data?.reason
      const why =
        reason === 'favourite' ? 'You’re getting this because you saved this stylist on Cavy.'
        : reason === 'nearby'  ? 'You’re getting this because this stylist works near you.'
        : undefined
      return typeof id === 'string' && id.length > 0
        ? { subject, heading: subject, cta: 'See their times', path: `/stylist/${id}`, why }
        : { subject, heading: subject, cta: 'Find a stylist', path: '/browse', why }
    }

    // ⚠️ THE ONLY CASE THAT READS `data`, AND THE WHOLE REASON `data` IS NOW
    // SELECTED. An invite carries no session, so until 2 Oct 2026 it fell
    // through to the default below and sent her to **/dashboard** — told that
    // somebody wanted her as a model, and handed the one screen that does not
    // say who. Reported by Micky the first time the invite ran end to end:
    // button, email and notification all worked, and the only missing piece was
    // the only thing she would want to do next. Item 143.
    //
    // THE CTA MOVES WITH THE PATH. When the id is missing this does NOT keep
    // saying "See their shop" while going somewhere else — a button that names
    // a destination it does not reach is the same fault one layer up, and it is
    // why /stylist/undefined is not built here either: a link that 404s looks
    // like the feature working and fails later, in front of her.
    case 'stylist_invite': {
      const id = data?.provider_id
      // ⚠⚠ THE SUBJECT NOW CARRIES THE SHOP NAME, AND THAT REVERSES THE RULE
      // STATED FOR shop_favourited ABOVE — "the name is in the body,
      // deliberately". Written down rather than quietly departed from:
      //
      //   * That rule is about ANOTHER MEMBER'S NAME. A shop name is a trading
      //     identity a stylist publishes on purpose, which is a different kind
      //     of thing from a model's first name.
      //   * The invite is the one notification that is an APPROACH FROM A
      //     STRANGER. "A stylist would like you as a model" is exactly the
      //     shape of subject a person deletes unread; the shop's name is what
      //     makes it legible as a real approach from a real salon.
      //
      // ⚠️ THE NAME IS MID-SENTENCE, NOT THE WHOLE SUBJECT, and that is the
      // mitigation rather than an accident of phrasing. providers.name is text
      // a stylist chooses, so a subject that were ONLY that name could be made
      // to impersonate us. "<name> would like to invite you for an
      // appointment" cannot: whatever is substituted, the sentence around it
      // still says what this email is.
      //
      // The title is built by invite_model (0113) from providers.name, and
      // `notifications` is closed to direct INSERT — the same property
      // admin_broadcast already relies on — so the title is not attacker-
      // supplied in the sense that matters: only that one function writes it.
      const fallback = 'A stylist would like to invite you for an appointment'
      const subject = title.trim() !== '' ? title.trim() : fallback
      return typeof id === 'string' && id.length > 0
        ? { subject, heading: subject, cta: 'See their shop', path: `/stylist/${id}` }
        : { subject, heading: subject, cta: 'Open Cavy', path: '/invites' }
    }

    // ⚠️ ADMIN MESSAGE NOW EMAILS (0082, 4 Oct 2026). It was in 0047's "not
    // worth an interruption" list; that premise was already overturned for
    // stylist_invite on the same list, and an admin writing deliberately to one
    // person is a weaker candidate for it than an invitation was.
    //
    // ⚠️ THE HEADING MIRRORS admin_warning ON PURPOSE, restatement and all.
    // These are the only two admin-to-member types, and admin_warning already
    // uses the restating pair. Giving a message a differently-shaped heading
    // would make it read as more or less serious than a warning for reasons of
    // copy style rather than content. The admin's own words are the substance
    // and they arrive in the body.
    //
    // ⚠️ AND THE HEADING IS FIXED, NOT THE ROW'S TITLE. For this type the title
    // IS admin-authored — but until item 144's stage F, the open INSERT policy
    // means a MEMBER can write an admin_message row too. Passing the title
    // through would hand them the heading, which is the hole 0081 just closed.
    case 'admin_message':
      return { subject: 'A message from Cavy', heading: 'A message from Cavy',
        cta: 'Read it in full', path: '/notifications' }

    // ⚠️⚠️ THE ONE TYPE WHOSE SUBJECT IS THE ADMIN'S OWN WORDS, AND THE ONLY
    // ONE THAT MAY BE. A broadcast goes to many people at once, so "A message
    // from Cavy" in the inbox list tells nobody what arrived or whether it
    // matters — the fixed subject that is right for one deliberate message to
    // one person is wrong for the same words sent to everyone.
    //
    // ⚠️ WHAT MAKES IT SAFE IS A POLICY, NOT A PROMISE, AND IT IS ASSERTED IN
    // 0101 RATHER THAN BELIEVED HERE. The case above drops its title because
    // the notifications INSERT policy once let a MEMBER write an admin row.
    // That is no longer so: `notifications_insert_denied` is RESTRICTIVE with
    // check (false), so nothing writes this table directly and the only writer
    // of this type is broadcast_as_admin, which checks is_admin() first.
    // ⚠️ IF THAT POLICY EVER LOOSENS, THIS LINE IS THE HOLE. 0101's
    // pre-condition refuses to apply without it, so the guard and the reason
    // travel together.
    //
    // ⚠️ THE FALLBACK IS NOT DEAD CODE. broadcast_as_admin rejects an empty
    // title, so an empty one should be impossible — but "impossible" here
    // would mean an email with a blank subject line, and that is worth one
    // `||` rather than an assumption about a caller in another process.
    //
    // The heading restates the subject, as admin_warning does. These are
    // admin-to-member types where the admin's own words are the substance; a
    // second line of our copy above them would read as commentary on someone
    // else's message.
    case 'admin_broadcast': {
      const s = title.trim() || 'A message from Cavy'
      return { subject: s, heading: s, cta: 'Read it in full', path: '/notifications' }
    }

    // ── The two that 0127 and 0128 started emailing and nobody gave copy to.
    //    Added 15 Dec 2026, after check-email-type-coverage said so and the
    //    first real new_shop went out on the default subject. ───────────────
    //
    // ⚠⚠ THE CHECK WAS RIGHT AND IT WAS RED FOR FOUR DAYS. 0127 and 0128
    // added these two to the notify_email trigger without adding them here or
    // to the reconciler, and the failure was invisible because eslint fails
    // first in `npm run checks` and had been failing since 12 Dec. Two real
    // models got "A notification from Cavy" about a stylist opening near them.
    //
    // ⚠️ SUBJECT IS THE ROW'S TITLE, like new_availability and for the same
    // reason: both titles are built in the database as OUR words followed by
    // the name ('New stylist near you: <name>'), notifications is closed to
    // direct INSERT (0101), and a subject with no name in it would tell her
    // nothing about whether this is worth opening.
    case 'new_shop': {
      const id = data?.provider_id
      const subject = title.trim() !== '' ? title.trim() : 'A new stylist near you'
      // The reason is always 'nearby' for this type — 0127's audience is
      // distance only, with no favourites leg — but it is READ rather than
      // assumed, so that adding a second leg later cannot quietly make this
      // sentence false. Same rule as new_availability.
      const why = data?.reason === 'nearby'
        ? 'You’re getting this because this stylist works near you.'
        : undefined
      return typeof id === 'string' && id.length > 0
        ? { subject, heading: subject, cta: 'See their shop', path: `/stylist/${id}`, why }
        : { subject, heading: subject, cta: 'Find a stylist', path: '/browse', why }
    }

    // ⚠️ THE CTA IS THE FLOOR, NOT THE POST. There is no per-post route —
    // checked, not assumed: /salon-floor renders the wall and nothing reads a
    // post id from the URL. Building /salon-floor/<id> here would 404 in front
    // of her, which is the fault item 143 records for /stylist/undefined.
    case 'floor_post': {
      const subject = title.trim() !== '' ? title.trim() : 'Something new on the Salon Floor'
      const why = data?.reason === 'nearby'
        ? 'You’re getting this because this was posted near you.'
        : undefined
      return { subject, heading: subject, cta: 'Open the Salon Floor', path: '/salon-floor', why }
    }

    // ── The three that used to fall through. Item 151, 3 Oct 2026. ─────────
    //
    // ⚠️ A HEADING SITS UNDER A FIXED SUBJECT AND ABOVE THE ROW'S BODY, so it
    // names what happened without restating the subject or pre-empting the
    // body. The first draft of all three repeated the subject word for word,
    // which is the other way to get it wrong. payment_failed above is the
    // model: subject = what happened, heading = what it means for you.

    // ⚠️ NO "for now". A PERMANENT BAN WRITES THIS TYPE TOO — admin_act_on_user
    // has two inserts, `when 'suspend'` and `when 'ban'`, and both use
    // 'admin_suspension'. Checked at the insert, not assumed from the names.
    // "You can't book or apply for now" would tell a banned member their
    // account is coming back, in the most consequential email Cavy sends.
    //
    // The body already says until when and why, in a direct voice with no
    // euphemism — "Your account is suspended until 5 November… you keep
    // spamming stylists after being denied". This has to sit above that
    // without softening it.
    case 'admin_suspension':
      return { subject: 'Your Cavy account is suspended', heading: 'You can’t book or apply',
        cta: 'Read it in full', path: '/notifications' }

    // ⚠️ "No reply came in time", not "Nobody answered in time". *Nobody* reads
    // as though the recipient were among those who failed to answer, and she is
    // the one being told. Same fact, nobody implicated.
    case 'session_expired':
      return { subject: 'Your application has expired', heading: 'No reply came in time',
        cta: 'Find another stylist', path: '/browse' }

    // ⚠️ "Nothing is settled yet" is 0070's neutrality rule stated from the
    // READER's side. The body closes with "If that is not right, you can say so
    // on the booking", so a heading like "You can agree, or say otherwise"
    // would instruct the reader to do what the next sentence explains. And
    // "One of you has recorded this" is neutral but says almost nothing in a
    // preview pane. What she needs at a glance is that this is a CLAIM AND NOT
    // A CONCLUSION. Four words, characterises nobody, leaves the action and the
    // attribution to the body.
    case 'session_not_held':
      return { subject: 'A booking was marked as not held', heading: 'Nothing is settled yet',
        cta: 'Open the booking', path: sessionId ? `/bookings` : '/dashboard' }

    // ⚠️⚠️ THE DEFAULT NO LONGER PASSES THE ROW'S TITLE THROUGH, AND THAT IS
    // THE POINT OF THIS CHANGE — the three cases above are what make it
    // affordable.
    //
    // It used to be `heading: title || …`, so ANY emailed type without a case
    // handed its heading to whoever wrote the notification row. Three types
    // were in that state and nobody had decided it; session_not_held arrived
    // there this week via 0070. Combined with the open notifications INSERT
    // policy (item 144), that is an attacker-chosen heading under a real Cavy
    // subject.
    //
    // Hardening this alone would have made three real emails worse — a
    // suspension notice headed "Something happened on Cavy" says nothing. So
    // the cases came first and this is the backstop for the NEXT type somebody
    // adds, not the fix for these three.
    //
    // ⚠️ AND A case IS STILL A SENTENCE, NOT A MECHANISM. The check that makes
    // this durable is scripts/check-email-type-coverage.mjs, which fails when a
    // type is in notify_email's WHEN clause, run_email_reconcile's allowlist or
    // this switch and not the other two. All three are copies of one list and
    // two pairings have already drifted.
    default:
      return { subject: 'Something happened on Cavy', heading: 'Something happened on Cavy',
        cta: 'Open Cavy', path: sessionId ? `/messages/${sessionId}` : '/dashboard' }
  }
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const FOOTER_TEXT =
  'Cavy is a trading name of Guinea Pig App Ltd, registered in England & Wales, company no. 17272796. ' +
  'Registered address: 75 Aintree Road, Chatham, Kent, ME5 8PQ.'

/** The whole email. One template, so every message looks the same. */
function render(o: {
  heading: string; body: string; cta: string; url: string; unsubscribeUrl: string
  why?: string
}) {
  // unsubscribeUrl is the PAGE (a click is a GET, and it asks first). The
  // one-click POST address is built from the same token in send().

  // ⚠️ ONE SENTENCE, BOTH PARTS, FROM ONE VALUE. The plain-text and HTML
  // footers are written out separately below, which is exactly how a line gets
  // changed in one and not the other — so the sentence itself is a variable
  // and neither copy holds the words.
  const why = o.why ?? WHY_DEFAULT

  const paragraphs = o.body.split('\n').map(s => s.trim()).filter(Boolean)
  const text = [
    o.heading, '', ...paragraphs, '',
    `${o.cta}: ${o.url}`, '',
    `${why} Turn these emails off in Settings, or unsubscribe here:`,
    o.unsubscribeUrl, '',
    FOOTER_TEXT,
  ].join('\n')

  const html = `<!doctype html><html lang="en-GB"><body style="margin:0;background:#FFF7FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#2B2531">
  <div style="max-width:560px;margin:0 auto;padding:24px 16px">
    <p style="margin:0 0 24px;font-size:22px;font-weight:700;color:#C23A71">Cavy</p>
    <div style="background:#fff;border:1px solid #F6E1EA;border-radius:12px;padding:24px">
      <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3">${escapeHtml(o.heading)}</h1>
      ${paragraphs.map(p => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5">${escapeHtml(p)}</p>`).join('')}
      <p style="margin:24px 0 0">
        <a href="${o.url}" style="display:inline-block;background:#DB4B86;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 20px;border-radius:999px">${escapeHtml(o.cta)}</a>
      </p>
    </div>
    <p style="margin:20px 0 8px;font-size:12px;line-height:1.5;color:#6E6675">
      ${escapeHtml(why)} You can turn these emails off in
      <a href="${SITE}/settings" style="color:#C23A71">Settings</a>, or
      <a href="${o.unsubscribeUrl}" style="color:#C23A71">unsubscribe</a>.
      We’ll still email you about your account itself, such as resetting your password.
    </p>
    <p style="margin:0;font-size:12px;line-height:1.5;color:#6E6675">${escapeHtml(FOOTER_TEXT)}</p>
  </div>
</body></html>`
  return { text, html }
}

// ── The log ────────────────────────────────────────────────────────────────
async function log(row: {
  user_id: string; kind: string; ref_id: string | null; event: string | null
  status: 'sent' | 'failed' | 'skipped'; reason?: string | null; provider_id?: string | null
}) {
  const { error } = await db.from('email_sends').insert(row)
  // A duplicate means another call already recorded this one: not an error.
  if (error && error.code !== '23505') console.error('[send-email] could not log', error.message)
}

/**
 * The two addresses an email carries, both built from the same token.
 *
 * They used to be one address and a string replace on it. That is a silent
 * breakage waiting to happen — change the visible link's shape and the header
 * quietly keeps pointing at the old path — and it also hid the header's URL
 * from site/scripts/check-links.mjs, which reads `${SITE}/…` literals out of
 * this file to prove the pages an email points at still exist. Written out in
 * full, both are checked. Audit item 74.
 */
const unsubscribeLinks = (token: string) => {
  const t = encodeURIComponent(token)
  return {
    // A click is a GET, so this one only ASKS.
    page: `${SITE}/email/unsubscribe?t=${t}`,
    // List-Unsubscribe: Gmail and Yahoo POST here directly.
    oneClick: `${SITE}/email/unsubscribe/confirm?t=${t}`,
  }
}

async function send(o: {
  to: string; subject: string; heading: string; body: string; cta: string; path: string
  unsubscribeToken: string
  /** The footer's first sentence. Omitted falls back to WHY_DEFAULT. */
  why?: string
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const key = Deno.env.get('RESEND_API_KEY')
  if (!key) return { ok: false, error: 'RESEND_API_KEY not configured' }
  const links = unsubscribeLinks(o.unsubscribeToken)
  const { text, html } = render({ ...o, url: `${SITE}${o.path}`, unsubscribeUrl: links.page })

  let res: Response
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM,
        to: [o.to],
        reply_to: REPLY_TO,
        subject: o.subject,
        html,
        text,
        headers: {
          // One-click unsubscribe. Gmail and Yahoo expect these on anything they
          // judge bulk, and it is what makes the header in the client work. The
          // header points at the POST route; the visible link at the page.
          'List-Unsubscribe': `<${links.oneClick}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),
    })
  } catch (e) {
    return { ok: false, error: `network: ${e instanceof Error ? e.message : String(e)}` }
  }

  const json = await res.json().catch(() => null)
  if (!res.ok) return { ok: false, error: `resend ${res.status}: ${json?.message ?? 'no message'}` }
  return { ok: true, id: String(json?.id ?? '') }
}

/**
 * Does this bearer token carry service-role authority?
 *
 * ── WHY NOT COMPARE IT TO OUR OWN KEY ──────────────────────────────────────
 * It used to, and it refused the real key on 22 Sep 2026: the string Supabase
 * injects here and the string in the dashboard were not the same string, and
 * equality cannot tell "different credential" from "different spelling of the
 * same authority". It would have broken again on the next rotation, and again
 * on the move to sb_secret_… keys, each time as an unexplained "Forbidden".
 *
 * ── WHAT IS ATTEMPTED, AND WHY NOTHING ELSE CAN PASS IT ────────────────────
 * One GET to the Auth admin API, asking for a user id of all zeros. That API:
 *   * verifies the token's signature against THIS project's JWT secret, so a
 *     forged or another project's token fails;
 *   * requires the service_role claim, so an anon or a signed-in user's token
 *     is refused with 401/403 however it was obtained — an authenticated user
 *     cannot promote their own token, since the claim is set when it is
 *     issued and the signature covers it;
 *   * accepts the new sb_secret_… keys too, which is the point of asking it
 *     rather than matching text.
 *
 * The all-zero id belongs to nobody, so service role gets 404 and no personal
 * data is returned to us. 200 is accepted as well, in case that id ever
 * exists; both mean the admin API let us in, which is the question.
 */
async function isServiceRole(token: string): Promise<boolean> {
  if (!token) return false
  let res: Response
  try {
    res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/00000000-0000-0000-0000-000000000000`, {
      headers: { apikey: token, Authorization: `Bearer ${token}` },
    })
  } catch {
    // Never the error's text: it can carry the URL and the headers with it.
    console.error('[send-email] could not reach the Auth admin API to check the caller')
    return false
  }
  // The body is never read, whatever it was.
  await res.body?.cancel()
  return res.status === 200 || res.status === 404
}

/** Their address and whether they want these at all. */
async function recipient(userId: string) {
  const { data } = await db.from('users')
    .select('email, first_name, notification_preferences').eq('id', userId).maybeSingle()
  const row = data as {
    email: string | null; first_name: string | null
    notification_preferences: { email?: { enabled?: boolean } } | null
  } | null
  if (!row?.email) return { email: null, wants: false, firstName: null }
  // Default ON: null preferences, a missing key, or anything but an explicit
  // false means yes. Nothing has to be backfilled for existing accounts.
  const wants = row.notification_preferences?.email?.enabled !== false
  return { email: row.email, wants, firstName: row.first_name }
}

/** Their token, made on first use. Both links are built from it, in send(). */
async function unsubscribeTokenFor(userId: string) {
  const { data, error } = await db.rpc('email_unsubscribe_token', { p_user_id: userId })
  if (error || !data) throw new Error(`unsubscribe token: ${error?.message ?? 'none returned'}`)
  return String(data)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return respond({ error: 'Invalid JSON' }, 400) }
  const kind = String(body.kind ?? '')

  // ── install-secret and test: the service-role key, not the shared secret ──
  // Both are run by hand by Micky. The service-role key is something he already
  // handles carefully, and it means neither needs the value nobody has.
  if (kind === 'install-secret' || kind === 'test') {
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!await isServiceRole(token)) {
      console.error(`[send-email] ${kind} REJECTED: the caller's token has no service-role authority`)
      return respond({ error: 'Forbidden: the token sent cannot use the Auth admin API, so it is not a service-role key' }, 403)
    }

    if (kind === 'install-secret') {
      const secret = Deno.env.get('EMAIL_HOOK_SECRET')
      if (!secret) return respond({ error: 'EMAIL_HOOK_SECRET is not set on this function' }, 500)
      const { data, error } = await db.rpc('install_email_hook_secret', { p_secret: secret })
      if (error) return respond({ error: error.message }, 500)
      // Deliberately reports only what happened, never the value.
      return respond({ ok: true, vault: data, secretLength: secret.length })
    }

    const to = String(body.to ?? '')
    if (!to.includes('@')) return respond({ error: 'A "to" address is required' }, 400)
    const sent = await send({
      to,
      subject: 'Test: this is how Cavy’s emails look',
      heading: 'This is a test email',
      body: 'Nobody else received this. It was sent by hand to check how Cavy’s notification emails '
        + 'arrive: the sender, the reply address, the unsubscribe link and the footer.\n'
        + 'The unsubscribe link in this one does nothing, because there is no real account behind it.',
      cta: 'Open Cavy', path: '/dashboard', unsubscribeToken: 'test-token-not-real',
    })
    return respond(sent.ok ? { ok: true, id: sent.id } : { ok: false, error: sent.error }, sent.ok ? 200 : 502)
  }

  // ── Everything else is a database trigger, carrying the shared secret ─────
  const expected = Deno.env.get('EMAIL_HOOK_SECRET')
  if (!expected) {
    console.error('[send-email] EMAIL_HOOK_SECRET is not configured — refusing all calls')
    return respond({ error: 'EMAIL_HOOK_SECRET not configured' }, 500)
  }
  const got = req.headers.get('x-email-secret')
  if (got !== expected) {
    // Same reporting as send-push: enough to tell "not our trigger" from "our
    // trigger with the wrong value", without printing either secret.
    console.error('[send-email] REJECTED', JSON.stringify({
      headerPresent: got !== null,
      lengthMatches: got?.length === expected.length,
      hint: got === null
        ? 'No x-email-secret header — the caller is not one of our triggers.'
        : got === ''
        ? 'Empty x-email-secret — Vault email_hook_secret is missing. Run the install step in 0047.'
        : 'Wrong value — redeploy the function and run the install step again (0047).',
    }))
    return respond({ error: 'Forbidden' }, 403)
  }

  try {
    if (kind === 'notification') {
      const id = String(body.notification_id ?? '')
      if (!id) return respond({ error: 'notification_id required' }, 400)

      // `data` is selected for stylist_invite, which is the only type whose
      // destination lives there rather than in session_id. It was absent until
      // 2 Oct 2026, so the invite case COULD NOT have been written without this
      // line — the copy function was never given the field it needed.
      const { data: n } = await db.from('notifications')
        .select('id, user_id, type, title, body, session_id, data').eq('id', id).maybeSingle()
      const note = n as {
        id: string; user_id: string; type: string; title: string | null
        body: string | null; session_id: string | null
        data: Record<string, unknown> | null
      } | null
      if (!note) return respond({ error: 'no such notification' }, 404)

      // Already emailed? The unique index would refuse the log row anyway; this
      // stops a second send rather than a second log.
      const { data: prior } = await db.from('email_sends')
        .select('id').eq('kind', 'notification').eq('ref_id', note.id).eq('status', 'sent').maybeSingle()
      if (prior) return respond({ skipped: 'already sent' })

      const who = await recipient(note.user_id)
      if (!who.email) {
        await log({ user_id: note.user_id, kind: 'notification', ref_id: note.id, event: note.type, status: 'skipped', reason: 'no address' })
        return respond({ skipped: 'no address' })
      }
      if (!who.wants) {
        await log({ user_id: note.user_id, kind: 'notification', ref_id: note.id, event: note.type, status: 'skipped', reason: 'email notifications off' })
        return respond({ skipped: 'preferences' })
      }

      const c = copyFor(note.type, note.title ?? '', note.session_id, note.data)

      // ⚠⚠ THE STYLIST'S OWN MESSAGE, QUOTED, AND ONLY FOR stylist_invite.
      // It lives in `data.message` rather than in `body` precisely so that it
      // arrives as HERS and not as ours: `body` is Cavy's sentence, and the
      // two must not read as one voice in an email from a stranger.
      //
      // ⚠️ REPLIES HAPPEN IN THE APP. Nothing here invites a reply by email
      // — the From address is no-reply@ and receives nothing (CLAUDE.md), so a
      // reply would vanish silently. The CTA is the only way back.
      const invite = note.type === 'stylist_invite'
        ? (note.data as { message?: unknown } | null)?.message
        : null
      const quoted = typeof invite === 'string' && invite.trim() !== ''
        ? `\n\n“${invite.trim()}”\n\nReply in the app — this address doesn’t receive messages.`
        : ''

      const sent = await send({
        to: who.email, subject: c.subject, heading: c.heading,
        body: (note.body ?? note.title ?? '') + quoted, cta: c.cta, path: c.path,
        // undefined for every type but new_availability, which is the default
        // sentence. See `why` on Copy.
        why: c.why,
        unsubscribeToken: await unsubscribeTokenFor(note.user_id),
      })
      await log({
        user_id: note.user_id, kind: 'notification', ref_id: note.id, event: note.type,
        status: sent.ok ? 'sent' : 'failed',
        reason: sent.ok ? null : sent.error, provider_id: sent.ok ? sent.id : null,
      })
      return respond(sent.ok ? { ok: true, id: sent.id } : { ok: false, error: sent.error }, sent.ok ? 200 : 502)
    }

    if (kind === 'chat') {
      const userId = String(body.user_id ?? '')
      const sessionId = String(body.session_id ?? '')
      const senderName = String(body.sender_name ?? 'Someone')
      if (!userId || !sessionId) return respond({ error: 'user_id and session_id required' }, 400)

      // One per conversation per hour, however many messages arrive.
      const since = new Date(Date.now() - CHAT_THROTTLE_MINUTES * 60_000).toISOString()
      const { data: recent } = await db.from('email_sends')
        .select('id').eq('kind', 'chat').eq('user_id', userId).eq('ref_id', sessionId)
        .eq('status', 'sent').gte('created_at', since).limit(1).maybeSingle()
      if (recent) return respond({ skipped: 'throttled' })

      const who = await recipient(userId)
      if (!who.email) {
        await log({ user_id: userId, kind: 'chat', ref_id: sessionId, event: 'chat', status: 'skipped', reason: 'no address' })
        return respond({ skipped: 'no address' })
      }
      if (!who.wants) {
        await log({ user_id: userId, kind: 'chat', ref_id: sessionId, event: 'chat', status: 'skipped', reason: 'email notifications off' })
        return respond({ skipped: 'preferences' })
      }

      const sent = await send({
        to: who.email,
        subject: `New message from ${senderName}`,
        heading: `${senderName} sent you a message`,
        // No message text: it stays in the app, with block and report beside it.
        body: 'It’s waiting in your Cavy messages. We’ll only email you once an hour about a '
          + 'conversation, however many messages arrive.',
        cta: 'Read it', path: `/messages/${sessionId}`,
        unsubscribeToken: await unsubscribeTokenFor(userId),
      })
      await log({
        user_id: userId, kind: 'chat', ref_id: sessionId, event: 'chat',
        status: sent.ok ? 'sent' : 'failed',
        reason: sent.ok ? null : sent.error, provider_id: sent.ok ? sent.id : null,
      })
      return respond(sent.ok ? { ok: true, id: sent.id } : { ok: false, error: sent.error }, sent.ok ? 200 : 502)
    }

    return respond({ error: `unknown kind "${kind}"` }, 400)
  } catch (err) {
    console.error('[send-email] unhandled', err)
    return respond({ error: err instanceof Error ? err.message : 'error' }, 500)
  }
})
