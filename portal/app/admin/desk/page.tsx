import { DeskCard, ItemList, ItemRow } from "@/components/desk/desk-parts";
import { PageHeader } from "@/components/page-header";
import { adminDeskPath } from "@/lib/desk";
import { portalOutputs } from "@/lib/desk-outputs";
import { listClients } from "@/lib/data";
import { inAgreements } from "@/lib/relationship";
import { listWaitingOnUs } from "@/lib/desk-server";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import { ArchiveAllButton, ArchiveButton } from "./inbox-actions";
import { MessageClient } from "./message-client";

export const metadata = { title: "Desk" };

/** The cross-client inbox: every open Desk item waiting on us, newest first. */
export default async function AdminDeskInboxPage() {
  const inbox = isServiceRoleConfigured()
    ? await listWaitingOnUs(createServiceClient())
    : { ok: false as const, error: "Service role key is not configured." };
  const now = new Date();
  // Every client on the books (archived, Matching Only and the demo client left out), for Message a Client.
  const clients = (await listClients())
    .filter((client) => !client.archived_at && !client.is_match_only && !client.is_demo)
    .map((client) => ({
      id: client.id,
      // A prospect at Agreements has a portal login too, but isn't a client yet (lib/relationship.ts).
      name: `${[client.company_name, client.founder_name].filter(Boolean).join(" · ") || "Client"}${inAgreements(client) ? " (Prospect)" : ""}`,
      outputs: portalOutputs(client.setup_steps, Boolean(client.intake_completed_at)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <PageHeader title="Desk" description="Message any client, and every open item waiting on us, across clients, newest first. Archiving closes an item without a note or an email; it stays on the client's record." />
      <DeskCard title="Message a Client" meta="A question, an update or a shared asset, posted to their Desk">
        <MessageClient clients={clients} />
      </DeskCard>
      {inbox.ok ? (
        <DeskCard title="Waiting on us" meta={`${inbox.value.length} ${inbox.value.length === 1 ? "item" : "items"}`}
          action={<ArchiveAllButton itemIds={inbox.value.map((item) => item.id)} />}
        >
          <ItemList empty="Nothing is waiting on us.">
            {inbox.value.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                href={adminDeskPath(item.clientId, item.id)}
                side="admin"
                now={now}
                lead={item.company || item.person || "Client"}
                action={<ArchiveButton itemId={item.id} />}
              />
            ))}
          </ItemList>
        </DeskCard>
      ) : (
        <p className="text-body-sm text-error">{inbox.error}</p>
      )}
    </>
  );
}
