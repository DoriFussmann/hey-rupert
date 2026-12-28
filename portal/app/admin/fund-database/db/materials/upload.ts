import { createMaterialUpload, registerMaterial } from "@/app/admin/fund-database/db/materials/actions";
import { intakeFileProblem } from "@/lib/fdb/intake";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import { createClient } from "@/lib/supabase/client";

/** Uploads a file straight to storage, then registers and scans it. `fileId`: a new version of that material. */
export async function uploadMaterial(file: File, options: { fileId?: string; note?: string; source?: string; allowReshape?: boolean } = {}): Promise<{ ok: true; fileId: string; line: string; aiNote: string | null; split?: number } | { ok: false; error: string; differentFile?: true }> {
  const problem = intakeFileProblem({ name: file.name, size: file.size });
  if (problem) return { ok: false, error: problem };
  const ticket = await createMaterialUpload({ name: file.name, size: file.size, fileId: options.fileId ?? null });
  if (!ticket.ok) return ticket;
  const { error } = await createClient().storage.from(FUND_DB_BUCKET).uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: file.type || undefined });
  if (error) return { ok: false, error: `Upload failed: ${error.message}.` };
  return registerMaterial({ fileId: ticket.fileId, path: ticket.path, name: file.name, size: file.size, note: options.note, source: options.source, allowReshape: options.allowReshape });
}
