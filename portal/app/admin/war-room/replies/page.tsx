import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { ReplyTriage } from "@/app/admin/war-room/replies/reply-triage";
import { ClientEmails } from "@/app/admin/war-room/replies/client-emails";
import { digestOverview } from "@/lib/outreach/reply-notify-server";
import { requireAdmin } from "@/lib/auth";
import { isClaudeConfigured } from "@/lib/anthropic";
import { isServiceRoleConfigured } from "@/lib/env";
import { bouncedContacts, listAdminReplies, type ReplyFilter } from "@/lib/outreach/replies-server";
import { createServiceClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
// Drafting a reply's brief (web research) runs from this page and can take a few minutes.
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS: { value: ReplyFilter; label: string }[] = [
  { value: "pending", label: "Waiting for you" },
  { value: "passed", label: "Passed to clients" },
  { value: "all", label: "All replies" },
];

export default async function RepliesPage({ searchParams }: { searchParams: { show?: string; client?: string; reply?: string } }) {
  const filter: ReplyFilter = searchParams.show === "all" ? "all" : searchParams.show === "passed" ? "passed" : "pending";
  const clientId = searchParams.client && UUID.test(searchParams.client) ? searchParams.client : null;
  const replyId = searchParams.reply && UUID.test(searchParams.reply) ? searchParams.reply : null;
  let queue: Awaited<ReturnType<typeof listAdminReplies>> = { ok: true, value: { replies: [], clients: [] } };
  let bounced: Awaited<ReturnType<typeof bouncedContacts>> = [];
  let emails: Awaited<ReturnType<typeof digestOverview>> = { ok: true, value: { enabled: false, clients: [], note: null } };
  if (isServiceRoleConfigured()) {
    await requireAdmin();
    const supabase = createServiceClient();
    [queue, bounced, emails] = await Promise.all([listAdminReplies(supabase, { filter, clientId, replyId }), bouncedContacts(supabase), digestOverview(supabase)]);
  }
  const path = (show: ReplyFilter, client: string | null) => {
    const params = new URLSearchParams();
    if (show !== "pending") params.set("show", show);
    if (client) params.set("client", client);
    const query = params.toString();
    return `/admin/war-room/replies${query ? `?${query}` : ""}`;
  };
  const clients = queue.ok ? queue.value.clients : [];
  const waiting = clients.reduce((sum, c) => sum + c.pending, 0);
  const link = (active: boolean) => (active ? "text-heading" : "text-primary hover:text-primary-hover");

  return (
    <>
      <PageHeader
        title="Replies"
        description="Every investor reply comes here first. Pass each one to the client's Investor Inbox, with your recommendation, or to their Other Replies. Automatic replies file themselves under Other Replies. Dismiss removes mail that isn't a reply (a newsletter, say): the client never sees it."
      />
      {!replyId && emails.ok ? <ClientEmails enabled={emails.value.enabled} rows={emails.value.clients} /> : null}
      {replyId ? (
        <p className="mb-md text-body-sm">
          <Link prefetch={false} href="/admin/war-room/replies" className="text-primary hover:text-primary-hover">
            ← All replies waiting for you{waiting ? ` (${waiting})` : ""}
          </Link>
        </p>
      ) : (
        <>
          <div className="mb-sm flex flex-wrap gap-md text-body-sm">
            {TABS.map((tab) => (
              <Link prefetch={false} key={tab.value} href={path(tab.value, clientId)} className={link(filter === tab.value)}>
                {tab.label}
                {tab.value === "pending" && waiting ? ` (${waiting})` : ""}
              </Link>
            ))}
          </div>
          {clients.length > 0 ? (
            <div className="mb-md flex flex-wrap gap-md text-body-sm">
              <Link prefetch={false} href={path(filter, null)} className={link(!clientId)}>
                All clients
              </Link>
              {clients.map((c) => (
                <Link prefetch={false} key={c.id} href={path(filter, c.id)} className={link(clientId === c.id)}>
                  {c.name || "Unnamed client"}
                  <span className="text-muted"> · {c.pending ? `${c.pending} waiting` : `${c.total} total`}</span>
                </Link>
              ))}
            </div>
          ) : null}
        </>
      )}
      {queue.ok ? (
        <ReplyTriage key={`${filter}-${clientId}-${replyId}`} replies={queue.value.replies} claudeReady={isClaudeConfigured()} autoPrepare={Boolean(replyId)} hideDismissed={!replyId && filter !== "all"} />
      ) : (
        <p role="alert" className="rounded-card border border-error/30 bg-surface px-lg py-md text-body-sm text-error">
          {queue.error}
        </p>
      )}
      {bounced.length > 0 && !replyId ? (
        <section className="mt-xl rounded-card border border-border bg-surface">
          <div className="border-b border-border px-lg py-md">
            <h2 className="text-h4">Bounced Contacts</h2>
            <p className="mt-xs text-body-sm text-muted">
              Consider activating a reserve contact at the fund (client page → Setup → Core contacts), then Add newly approved contacts in the Campaign panel.
            </p>
          </div>
          <ul className="divide-y divide-border text-body-sm">
            {bounced.map((item) => (
              <li key={`${item.client_id}-${item.email}`} className="flex flex-wrap gap-sm px-lg py-sm">
                <span className="text-heading">{item.fund_name}</span>
                <span className="text-muted">
                  {item.name} · {item.email}
                </span>
                <Link prefetch={false} href={`/admin/clients/${item.client_id}#setup-core-contacts`} className="ml-auto text-primary hover:text-primary-hover">
                  Client
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
