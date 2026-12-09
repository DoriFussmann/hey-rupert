/**
 * Only on the sections that take a moment and never redirect: under a loading
 * boundary a redirect happens in the browser, after the skeleton has shown.
 * Shown inside the portal shell while the next page loads, so a click
 * answers at once instead of leaving the old page up until the server is done.
 */
export default function PortalLoading() {
  return (
    <div role="status" aria-live="polite" className="animate-pulse">
      <span className="sr-only">Loading…</span>
      <div className="mb-xl h-8 w-64 rounded-card bg-border" />
      <div className="mb-md h-4 w-96 max-w-full rounded-card bg-border" />
      <div className="mb-sm h-16 rounded-card bg-border" />
      <div className="mb-sm h-16 rounded-card bg-border" />
      <div className="h-16 rounded-card bg-border" />
    </div>
  );
}
