/**
 * ⚠️ HERE, NOT IN actions.ts. A 'use server' file may export ASYNC FUNCTIONS
 * AND NOTHING ELSE — `export const FLOOR_MAX = 280` beside the actions is a
 * build error, and the page served nothing at all until this moved.
 *
 * Worth knowing how it was found: tsc passed, eslint passed, and the whole
 * `npm run checks` chain passed, because this is a Next.js rule rather than a
 * TypeScript one. It took loading the page in the browser. Same family as the
 * JSX comment that 404'd the apply route (item 132) — a build that compiles is
 * not a page that renders.
 */
export const FLOOR_MAX = 280

/**
 * How long a post may stay up, offered in the composer.
 *
 * ⚠️ THE TOP OPTION IS 28 DAYS, NOT 30, AND THE GAP IS DELIBERATE.
 * 0125 bounds expires_at to created_at + 30 days, created_at comes from the
 * DATABASE's now() and expires_at is computed from the BROWSER's clock. A
 * phone running a couple of days fast would have a "30 days" post refused by
 * the constraint, and the member would see a failed post with nothing to tell
 * her why. Two days of slack costs nothing and removes the whole class.
 */
export const FLOOR_DURATIONS = [
  { key: '3',  label: '3 days',  days: 3 },
  { key: '7',  label: '1 week',  days: 7 },
  { key: '14', label: '2 weeks', days: 14 },
  { key: '28', label: '4 weeks', days: 28 },
] as const

export const FLOOR_DEFAULT_DURATION = FLOOR_DURATIONS[2]

export function floorDurationFromKey(key: string | undefined) {
  return FLOOR_DURATIONS.find(d => d.key === key) ?? FLOOR_DEFAULT_DURATION
}
