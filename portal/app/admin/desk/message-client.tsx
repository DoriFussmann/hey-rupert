"use client";

import Link from "next/link";
import { useState } from "react";
import { NewItemForm } from "@/app/admin/clients/[id]/desk/desk-forms";
import { inputClass } from "@/app/admin/clients/[id]/setup/shared";
import type { PortalOutput } from "@/components/desk/attachments-editor";
import { adminDeskPath } from "@/lib/desk";

export type MessageClientOption = { id: string; name: string; outputs: PortalOutput[] };

/**
 * Message a client from the main Desk: pick the client, then the same form as on their own Desk (a
 * question, an update or a shared asset; emailing them a link is on by default). Saving opens the item.
 */
export function MessageClient({ clients }: { clients: MessageClientOption[] }) {
  const [clientId, setClientId] = useState("");
  const client = clients.find((c) => c.id === clientId) ?? null;
  return (
    <div>
      <div className="flex flex-wrap items-end gap-sm px-lg pt-md">
        <label className="block text-label uppercase tracking-label text-muted">
          Client
          <select className={`${inputClass} mt-xs w-auto normal-case tracking-normal`} value={clientId} onChange={(event) => setClientId(event.target.value)}>
            <option value="">Choose a client</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {client ? (
          <Link prefetch={false} href={adminDeskPath(client.id)} className="pb-sm text-body-sm text-primary hover:text-primary-hover">
            Open their Desk
          </Link>
        ) : null}
      </div>
      {client ? (
        <NewItemForm key={client.id} clientId={client.id} outputs={client.outputs} />
      ) : (
        <p className="px-lg pb-md pt-sm text-body-sm text-muted">Choose who it&apos;s for. It goes on their Desk, and they get an email with a link to it.</p>
      )}
    </div>
  );
}
