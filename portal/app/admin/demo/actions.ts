"use server";

import { revalidatePath } from "next/cache";
import { createClientRecord } from "@/app/admin/actions";

export type CreateDemoInput = { company_name: string; company_website: string; first_name: string; last_name: string };

/**
 * Creates the one demo client through the test pilot path, which checks the admin, refuses a second one,
 * and adds its "demo-" campaign row or undoes the client. No email, no invoice, no prospect.
 */
export async function createDemoClient(input: CreateDemoInput): Promise<{ ok: true; clientId: string } | { ok: false; error: string }> {
  const text = (value: unknown) => String(value ?? "").trim();
  const names = { company_name: text(input?.company_name), first_name: text(input?.first_name), last_name: text(input?.last_name) };
  if (!names.company_name || !names.first_name || !names.last_name) {
    return { ok: false, error: "Company name, first name and last name are required." };
  }
  const created = await createClientRecord({
    ...names,
    company_website: text(input.company_website),
    email: "",
    is_demo: true,
    is_test_pilot: true,
    push_statement_of_work: false,
    raise_amount: "",
    raise_stage: "",
    vertical: "",
    geography: "",
    admin_notes: "",
  });
  if (!created.ok) return created;
  revalidatePath("/admin/demo");
  return { ok: true, clientId: created.clientId };
}
