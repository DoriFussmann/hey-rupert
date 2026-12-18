import "server-only";

import type { Files, Rpc } from "@/lib/fdb/engine";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import type { createServiceClient } from "@/lib/supabase/admin";

// The Funds Database tables (fdb_*) on Supabase: the Rpc and Files the engine
// uses. Matching never reads these tables.

export type ServiceClient = ReturnType<typeof createServiceClient>;

export const FDB_FOLDER = "fdb";
export const FDB_SQL_NOTE = "The Funds Database tables are not set up yet: run supabase/fdb_tables.sql, then supabase/fdb_functions.sql.";

export class FdbError extends Error {}

export function supabaseRpc(supabase: ServiceClient): Rpc {
  return async (fn, args) => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) {
      const missing = /does not exist|Could not find the function|schema cache/i.test(error.message);
      throw new FdbError(missing ? FDB_SQL_NOTE : `${fn}: ${error.message}`);
    }
    return data;
  };
}

export function storageFiles(supabase: ServiceClient): Files {
  return {
    async put(path, body, contentType) {
      const { error } = await supabase.storage.from(FUND_DB_BUCKET).upload(path, body, { contentType, upsert: true });
      if (error) throw new FdbError(`Storage: ${path} could not be saved: ${error.message}.`);
    },
    async get(path) {
      const { data, error } = await supabase.storage.from(FUND_DB_BUCKET).download(path);
      if (error || !data) throw new FdbError(`Storage: ${path} could not be read${error ? `: ${error.message}` : ""}.`);
      return Buffer.from(await data.arrayBuffer());
    },
  };
}

/** True when the fdb_ tables and functions exist. */
export async function fdbReady(supabase: ServiceClient): Promise<boolean> {
  const { error } = await supabase.rpc("fdb_counts", {});
  return !error;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}
