import Link from 'next/link'

/**
 * The dead-end composer prompt.
 *
 * ⚠️ IT GOES WHERE A SEARCH RETURNED NOTHING, which is the one moment a member
 * is most motivated to say what she wants and the one moment Cavy currently
 * says nothing back. "No stylists within 20 miles" is the end of the road; the
 * Salon Floor is the thing she can still do, and until now no empty state
 * mentioned it. Both sides get the same treatment because both sides hit the
 * same wall: a model with nobody near her, a stylist with nobody to invite.
 */
export function FloorPrompt({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <div className="mt-4 rounded-lg border border-hairline bg-white p-4 shadow-soft">
      <p className="font-display text-lg text-warm-dark">{title}</p>
      <p className="mt-1 text-sm text-muted">{children}</p>
      <Link
        href="/salon-floor"
        className="mt-3 inline-flex min-h-11 items-center rounded-[999px] bg-rose px-5 text-sm font-bold text-white"
      >
        Post on the Salon Floor
      </Link>
    </div>
  )
}
