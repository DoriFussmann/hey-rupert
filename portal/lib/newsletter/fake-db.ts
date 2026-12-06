// Tests only: an in-memory stand-in for the Supabase query-builder calls the
// newsletter's send, contact and push code makes, with the same unique and
// foreign-key rules as supabase/newsletter_send.sql and newsletter_push.sql. Nothing here talks to
// a network. Imported by the *.test.ts files next to it, never by the app.

export type Row = Record<string, unknown>;
export type FakeError = { message: string; code?: string };
type Result = { data: unknown; error: FakeError | null; count?: number | null };

/** Unique column sets per table (newsletter_send.sql). */
const UNIQUE: Record<string, string[][]> = {
  newsletter_sends: [["issue_id", "contact_id"]],
  newsletter_feedback: [["issue_id", "contact_id"]],
  newsletter_contacts: [["token"], ["email"]],
  newsletter_settings: [["key"]],
  newsletter_exports: [["token_hash"]],
};

/** Rows that point at a contact and stop it from being deleted (on delete restrict). */
const RESTRICT: Record<string, { table: string; column: string }[]> = {
  newsletter_contacts: [{ table: "newsletter_sends", column: "contact_id" }],
};

let nextId = 1;
export const fakeUuid = () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}`;

/** A column, or a JSON path like value->>text. */
function read(row: Row, col: string): unknown {
  const path = col.split("->>");
  if (path.length === 2) {
    const inner = row[path[0]];
    const value = inner && typeof inner === "object" ? (inner as Row)[path[1]] : undefined;
    return value === undefined || value === null ? null : String(value);
  }
  return row[col];
}

const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN);
const compare = (a: unknown, b: unknown) => {
  const ta = time(a);
  const tb = time(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};

export class Query implements PromiseLike<Result> {
  private db: FakeDb;
  private table: string;
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private payload: Row | null = null;
  private filters: ((row: Row) => boolean)[] = [];
  private mode: "many" | "single" | "maybe" = "many";
  private countOnly = false;
  private span: [number, number] | null = null;
  private orders: { col: string; asc: boolean }[] = [];
  private conflict: string[] = [];
  constructor(db: FakeDb, table: string) {
    this.db = db;
    this.table = table;
  }
  select(_cols?: string, options?: { count?: string; head?: boolean }) {
    if (options?.head) this.countOnly = true;
    return this;
  }
  insert(row: Row) {
    this.op = "insert";
    this.payload = row;
    return this;
  }
  upsert(row: Row, options?: { onConflict?: string }) {
    this.op = "upsert";
    this.payload = row;
    this.conflict = (options?.onConflict ?? "").split(",").filter(Boolean);
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(col: string, value: unknown) {
    this.filters.push((row) => read(row, col) === value);
    return this;
  }
  neq(col: string, value: unknown) {
    this.filters.push((row) => read(row, col) !== value);
    return this;
  }
  is(col: string, value: null) {
    this.filters.push((row) => (read(row, col) ?? null) === value);
    return this;
  }
  in(col: string, values: unknown[]) {
    this.filters.push((row) => values.includes(read(row, col)));
    return this;
  }
  gte(col: string, value: unknown) {
    this.filters.push((row) => read(row, col) !== null && read(row, col) !== undefined && compare(read(row, col), value) >= 0);
    return this;
  }
  gt(col: string, value: unknown) {
    this.filters.push((row) => read(row, col) !== null && read(row, col) !== undefined && compare(read(row, col), value) > 0);
    return this;
  }
  lt(col: string, value: unknown) {
    this.filters.push((row) => read(row, col) !== null && read(row, col) !== undefined && compare(read(row, col), value) < 0);
    return this;
  }
  like(col: string, pattern: string) {
    if (!pattern.endsWith("%") || pattern.slice(0, -1).includes("%")) throw new Error("the fake only supports a prefix pattern");
    const prefix = pattern.slice(0, -1);
    this.filters.push((row) => typeof row[col] === "string" && (row[col] as string).startsWith(prefix));
    return this;
  }
  ilike() {
    throw new Error("ilike is not used: addresses are stored lowercase and matched with eq");
  }
  or() {
    throw new Error("or is not supported by the fake");
  }
  order(col: string, options?: { ascending?: boolean }) {
    this.orders.push({ col, asc: options?.ascending !== false });
    return this;
  }
  range(from: number, to: number) {
    this.span = [from, to];
    return this;
  }
  limit(n: number) {
    this.span = [0, n - 1];
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }
  then<A = Result, B = never>(onFulfilled?: ((value: Result) => A | PromiseLike<A>) | null, onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null) {
    // Runs in one step, like a single SQL statement.
    return Promise.resolve(this.run()).then(onFulfilled, onRejected);
  }
  private shape(rows: Row[]): Result {
    let list = rows;
    for (const { col, asc } of [...this.orders].reverse()) list = [...list].sort((a, b) => (asc ? 1 : -1) * compare(read(a, col), read(b, col)));
    if (this.countOnly) return { data: null, error: null, count: list.length };
    if (this.span) list = list.slice(this.span[0], this.span[1] + 1);
    if (this.mode === "many") return { data: list.map((r) => ({ ...r })), error: null };
    if (list.length === 0) return this.mode === "maybe" ? { data: null, error: null } : { data: null, error: { message: "no rows", code: "PGRST116" } };
    if (list.length > 1 && this.mode === "maybe") return { data: null, error: { message: "more than one row", code: "PGRST116" } };
    return { data: { ...list[0] }, error: null };
  }
  private duplicate(rows: Row[], row: Row, except?: Row) {
    return (UNIQUE[this.table] ?? []).some((cols) => rows.some((r) => r !== except && cols.every((c) => r[c] !== null && r[c] !== undefined && r[c] === row[c])));
  }
  private run(): Result {
    this.db.calls.push(`${this.op} ${this.table}`);
    const rows = (this.db.tables[this.table] ??= []);
    const failure = this.db.fail?.(this.table, this.op, this.payload);
    if (failure) return { data: null, error: failure };
    const match = (row: Row) => this.filters.every((f) => f(row));
    if (this.op === "upsert") {
      const existing = rows.find((r) => this.conflict.every((c) => r[c] === this.payload![c]));
      if (existing) {
        Object.assign(existing, this.payload);
        return this.shape([existing]);
      }
      this.op = "insert";
    }
    if (this.op === "insert") {
      const row: Row = { id: fakeUuid(), ...this.payload };
      if (this.duplicate(rows, row)) return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
      rows.push(row);
      return this.shape([row]);
    }
    if (this.op === "update") {
      const hit = rows.filter(match);
      for (const row of hit) {
        if (this.duplicate(rows, { ...row, ...this.payload }, row)) return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
      }
      for (const row of hit) Object.assign(row, this.payload);
      return this.shape(hit);
    }
    if (this.op === "delete") {
      const hit = rows.filter(match);
      for (const ref of RESTRICT[this.table] ?? []) {
        const pointing = (this.db.tables[ref.table] ?? []).some((r) => hit.some((h) => h.id === r[ref.column]));
        if (pointing) return { data: null, error: { message: `update or delete on table "${this.table}" violates foreign key constraint`, code: "23503" } };
      }
      this.db.tables[this.table] = rows.filter((r) => !hit.includes(r));
      return this.shape(hit);
    }
    return this.shape(rows.filter(match));
  }
}

export class FakeDb {
  tables: Record<string, Row[]> = {};
  calls: string[] = [];
  fail?: (table: string, op: string, payload: Row | null) => FakeError | null;
  from(table: string) {
    return new Query(this, table);
  }
}
