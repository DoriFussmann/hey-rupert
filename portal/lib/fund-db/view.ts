// What the Update the DB panel shows for the open update. Pure types.

import type { ColumnMap } from "./intake.ts";
import type { LineStatus, ScanCounts } from "./scan.ts";
import type { DbColumn, LineValues } from "./schema.ts";

export type LineView = {
  index: number;
  status: LineStatus;
  included: boolean;
  possibleDuplicate: boolean;
  firmNote: string | null;
  /** "F00083" for a firm already in the database, null for a new one. */
  firmId: string | null;
  missingRequired: string[];
  unknown: string[];
  missingAdditional: string[];
  /** The line as typed or read (what Edit changes). */
  values: LineValues;
  /** The line as it would be stored. */
  resolved: LineValues;
  ai: Partial<Record<DbColumn, string>>;
};

export type UpdateView = {
  id: string;
  inputName: string;
  source: string;
  baseLabel: string;
  /** The version has Overview rows (v11 on): a new firm's own fields can be entered and are stored on its Overview row. */
  layered: boolean;
  map: ColumnMap & { reader: "table" | "ai" };
  counts: ScanCounts;
  /** The version Add would create. */
  next: { label: string; kind: "Major" | "Point" };
  lines: LineView[];
  ai: {
    configured: boolean;
    /** Firms AI could still be asked about, per scope. */
    required: number;
    all: number;
    /** Firms a lookup failed for. */
    failed: number;
  };
};
