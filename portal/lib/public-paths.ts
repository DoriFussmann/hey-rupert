// Paths the middleware lets through without a signed-in session. Each of
// them checks its own secret. Kept pure so a test can hold vercel.json to it:
// a scheduled job whose path is not public is redirected to /login and never
// runs, with nothing to show for it.

export function isPublicPath(pathname: string) {
  return (
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname === "/auth/setup" ||
    // Stripe calls this without a session; it verifies Stripe's signature.
    pathname === "/api/stripe/webhook" ||
    // Vercel Cron calls these without a session; every one checks CRON_SECRET.
    pathname.startsWith("/api/cron/") ||
    // Cal.com calls this without a session; it checks CAL_WEBHOOK_SECRET.
    pathname === "/api/cal/webhook" ||
    // Instantly calls this without a session; it checks INSTANTLY_WEBHOOK_SECRET.
    pathname === "/api/instantly/webhook" ||
    // Resend calls this without a session; it checks RESEND_WEBHOOK_SECRET.
    pathname === "/api/resend/webhook" ||
    // The newsletter's links, used by people who have no login. Exact paths
    // only (approved by the CEO, 2026-12-03). Subscribe checks the address,
    // an empty honeypot field and the request's origin, caps the body and
    // answers the same whatever the address's state; it only creates an
    // unconfirmed contact and sends a confirmation, within hourly, daily and
    // per-address limits. Confirm, unsubscribe and feedback each act only on
    // a contact found by its 64-character random token; a GET to any of them
    // only shows a button, the change is a POST.
    pathname === "/api/newsletter/subscribe" ||
    pathname === "/api/newsletter/confirm" ||
    pathname === "/api/newsletter/unsubscribe" ||
    pathname === "/api/newsletter/feedback" ||
    // Night Ventures reads a finished letter here, from its page in the
    // admin's browser, with no session (approved by the CEO, 2026-12-05).
    // Exact path only. Only a GET whose Origin header is exactly
    // https://www.thenightventures.com is served (no Origin, an empty one or
    // "null" is refused, and does not use the link up), and only a letter
    // found by the SHA-256 of a 64-character random token that is single-use
    // and valid ten minutes. HEAD gets 405; every refusal is the same 404.
    pathname === "/api/newsletter/export" ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon")
  );
}
