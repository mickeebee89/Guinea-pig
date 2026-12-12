import { track } from '@vercel/analytics/server'

/**
 * Product events, for the funnel Vercel Web Analytics cannot see from
 * pageviews alone.
 *
 * ⚠️ WHY THIS EXISTS AT ALL. /sign-up pageviews told us how many people
 * reached the form and nothing about how many finished it, and the whole
 * marketplace question — does anyone post a slot, does anyone apply — happens
 * in server actions that render no page. Custom events are a Pro feature; on
 * Hobby these calls are accepted and dropped, so this is safe either way.
 *
 * ⚠️ NOTHING HERE MAY IDENTIFY A PERSON. SiteAnalytics strips ids out of every
 * URL because the Privacy policy says analytics does not identify individuals,
 * and an event payload is the obvious back door into breaking that. So:
 *
 *   - NO user ids, provider ids, session ids, emails or names. Ever.
 *   - NO free text a member typed. A floor post's body, a bio, a note.
 *   - NO postcodes. A town is a person in a village; even that stays out.
 *
 * What is left is counts and fixed vocabularies, which is all a funnel needs:
 * how many slots in one save, which role signed up, whether a price was set.
 * If a prop cannot be written as a number or one of a handful of known words,
 * it does not belong in here.
 *
 * Best effort, always. A failed event must never fail the action that fired
 * it: nobody's booking should break because an analytics call timed out.
 */
type Props = Record<string, string | number | boolean | null>

export async function logEvent(name: string, props?: Props): Promise<void> {
  try {
    await track(name, props)
  } catch (e) {
    console.warn('[events] %s not recorded', name, e)
  }
}
