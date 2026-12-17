"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  applyUpdate,
  checkDatabase,
  discardUpdate,
  enrichUpdateStep,
  saveUpdateLine,
  submitUpdate,
} from "@/app/admin/fund-database/versions/update-actions";
import { UPDATE_AI_LINES, UPDATE_MAX_BYTES } from "@/lib/fund-db/intake";
import type { DbHealth, EnrichScope } from "@/lib/fund-db/scan";
import { APP_COLUMNS, CARRIED_COLUMNS, FIRM_COLUMNS, FUND_COLUMNS, PERSON_COLUMNS, type DbColumn } from "@/lib/fund-db/schema";
import type { LineView, UpdateView } from "@/lib/fund-db/view";

const primaryButton =
  "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondaryButton =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const input =
  "w-full rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-heading focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

/** Lines shown before "Show All". */
const SHOWN = 100;

type Message = { kind: "ok" | "error"; text: string };

function n(value: number) {
  return value.toLocaleString("en-US");
}

function errorText(err: unknown) {
  return err instanceof Error && err.message ? err.message : "Something went wrong. Reload the page and try again.";
}

const STATUS: Record<LineView["status"], string> = {
  ready: "Ready",
  missing: "Missing required",
  in_db: "Already in the database",
  repeated: "Repeated in this update",
};

/** Update the DB: drop or paste contacts, review them against the schema, enrich, add as a new version. */
export function UpdateDb({
  update,
  latest,
  ready,
  error,
}: {
  update: UpdateView | null;
  latest: string;
  ready: boolean;
  error: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(error ? { kind: "error", text: error } : null);

  async function run<T extends { ok: boolean; error?: string }>(label: string, task: () => Promise<T>): Promise<T | null> {
    setBusy(label);
    setMessage(null);
    try {
      const result = await task();
      if (!result.ok) setMessage({ kind: "error", text: result.error ?? "That did not work." });
      return result;
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
      return null;
    } finally {
      setBusy(null);
      router.refresh();
    }
  }

  if (!ready) {
    return <p className="text-body-sm text-muted">Update the DB is not set up yet (the database tables for it are missing).</p>;
  }

  return (
    <>
      {update ? (
        <Review update={update} busy={busy} setBusy={setBusy} run={run} setMessage={setMessage} />
      ) : (
        <Intake latest={latest} busy={busy} run={run} setMessage={setMessage} />
      )}
      {busy ? (
        <p role="status" className="mt-sm text-body-sm text-muted">
          {busy}
        </p>
      ) : null}
      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"} className={`mt-sm text-body-sm ${message.kind === "ok" ? "text-success" : "text-error"}`}>
          {message.text}
        </p>
      ) : null}
    </>
  );
}

type Run = <T extends { ok: boolean; error?: string }>(label: string, task: () => Promise<T>) => Promise<T | null>;

function Intake({
  latest,
  busy,
  run,
  setMessage,
}: {
  latest: string;
  busy: string | null;
  run: Run;
  setMessage: (message: Message | null) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [source, setSource] = useState("");
  const [dragging, setDragging] = useState(false);
  const [health, setHealth] = useState<{ label: string; health: DbHealth; expected: number } | null>(null);

  async function submit() {
    if ((file ? file.size : new Blob([text]).size) > UPDATE_MAX_BYTES) {
      setMessage({ kind: "error", text: "That is over 3 MB. Split it into smaller files." });
      return;
    }
    const form = new FormData();
    if (file) form.append("file", file);
    else form.append("text", text);
    form.append("source", source);
    const result = await run("Reading… the first read of a version takes up to a minute.", () => submitUpdate(form));
    if (result?.ok) {
      setFile(null);
      setText("");
    }
  }

  async function check() {
    const result = await run(`Checking v${latest}…`, () => checkDatabase());
    if (result?.ok) setHealth(result);
  }

  return (
    <>
      <div className="grid gap-md md:grid-cols-2">
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const dropped = event.dataTransfer.files?.[0];
            if (dropped) {
              setFile(dropped);
              setMessage(null);
            }
          }}
          className={`flex min-h-[9rem] flex-col items-center justify-center gap-sm rounded-card border border-dashed px-lg py-md text-center text-body-sm ${
            dragging ? "border-primary bg-primary/5" : "border-border bg-surface"
          }`}
        >
          {file ? (
            <>
              <p className="text-heading">{file.name}</p>
              <button type="button" className="text-muted underline" onClick={() => setFile(null)}>
                Remove
              </button>
            </>
          ) : (
            <>
              <p className="text-heading">Drop a file</p>
              <p className="text-muted">.xlsx, .csv, .tsv or .txt, any column order</p>
              <button type="button" className={secondaryButton} onClick={() => fileRef.current?.click()}>
                Choose File
              </button>
            </>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.csv,.tsv,.txt"
            className="sr-only"
            aria-label="File to add"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              event.target.value = "";
            }}
          />
        </div>
        <label className="flex flex-col gap-xs text-body-sm">
          <span className="text-label uppercase tracking-label text-muted">Or Paste Text</span>
          <textarea
            value={text}
            disabled={Boolean(file)}
            onChange={(event) => setText(event.target.value)}
            placeholder="Rows copied from a sheet, or any text with names, firms and emails"
            className={`${input} min-h-[7.5rem] flex-1 font-mono disabled:opacity-40`}
          />
        </label>
      </div>
      <div className="mt-md flex flex-wrap items-end gap-sm">
        <label className="flex flex-col gap-xs text-body-sm">
          <span className="text-label uppercase tracking-label text-muted">Source (optional)</span>
          <input
            value={source}
            maxLength={80}
            onChange={(event) => setSource(event.target.value)}
            placeholder="Where these came from"
            className={`${input} w-64`}
          />
        </label>
        <button type="button" className={primaryButton} disabled={Boolean(busy) || (!file && !text.trim())} onClick={submit}>
          Submit
        </button>
        <button type="button" className={secondaryButton} disabled={Boolean(busy)} onClick={check}>
          Check Database
        </button>
      </div>
      {health ? (
        <dl className="mt-md grid grid-cols-2 gap-x-lg gap-y-xs rounded-card border border-border bg-surface px-lg py-md text-body-sm sm:grid-cols-4">
          {(
            [
              ["Records", `${n(health.health.records)}${health.health.records === health.expected ? "" : ` (version says ${n(health.expected)})`}`, health.health.records === health.expected],
              ["Columns", health.health.missingColumns.length ? `Missing: ${health.health.missingColumns.join(", ")}` : n(health.health.columns), health.health.missingColumns.length === 0],
              ["Duplicate emails", n(health.health.duplicateEmails), health.health.duplicateEmails === 0],
              ["Firms", n(health.health.firms), true],
              ...(health.health.overviews > 0
                ? ([
                    ["Contacts", n(health.health.contacts), true],
                    ["Fund overview rows", n(health.health.overviews), true],
                    ["Firms without an Overview row", n(health.health.firmsWithoutOverview), health.health.firmsWithoutOverview === 0],
                  ] as [string, string, boolean][])
                : []),
              ["No email", n(health.health.noEmail), health.health.noEmail === 0],
              ["No first name", n(health.health.noFirstName), health.health.noFirstName === 0],
              ["Firms missing required", n(health.health.firmsMissingRequired), health.health.firmsMissingRequired === 0],
              ["Blocked contacts", n(health.health.blocked), true],
            ] as [string, string, boolean][]
          ).map(([label, value, good]) => (
            <div key={label}>
              <dt className="text-label uppercase tracking-label text-muted">{label}</dt>
              <dd className={good ? "text-heading" : "text-warning"}>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );
}

function Review({
  update,
  busy,
  setBusy,
  run,
  setMessage,
}: {
  update: UpdateView;
  busy: string | null;
  setBusy: (value: string | null) => void;
  run: Run;
  setMessage: (message: Message | null) => void;
}) {
  const router = useRouter();
  const [showAll, setShowAll] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<"add" | "discard" | null>(null);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number | null } | null>(null);
  const [aiResult, setAiResult] = useState<{ kind: "ok" | "error"; text: string; details?: string[] } | null>(null);
  const { counts } = update;
  const lines = showAll ? update.lines : update.lines.slice(0, SHOWN);

  async function enrich(scope: EnrichScope) {
    setMessage(null);
    setAiResult(null);
    let filled = 0;
    let failed = 0;
    let total: number | null = null;
    const notes: string[] = [];
    const label = scope === "all" ? "Enrich All with AI" : "Enrich Required Fields Only with AI";
    setBusy(`${label}: working…`);
    setProgress({ label, done: 0, total: null });
    try {
      // A few firms per request, until none is left. Failed firms are stepped over, not asked again in this run.
      for (let round = 0; round < 200; round += 1) {
        const step = await enrichUpdateStep(update.id, scope, failed);
        if (!step.ok) {
          setAiResult({ kind: "error", text: `Stopped: ${step.error}` });
          return;
        }
        filled += step.filled;
        failed += step.failed;
        notes.push(...step.failedNotes);
        if (total === null) total = filled + failed + step.remaining;
        setProgress({ label, done: filled + failed, total });
        router.refresh();
        if (step.remaining === 0) break;
      }
      setAiResult(
        filled + failed === 0
          ? { kind: "ok", text: "Done. Nothing was left for AI to fill." }
          : {
              kind: failed > 0 ? "error" : "ok",
              text:
                `Done. AI filled ${n(filled)} of ${n(filled + failed)} firm${filled + failed === 1 ? "" : "s"}` +
                (failed > 0 ? `; ${n(failed)} failed (run it again to retry them).` : ".") +
                " Check the values before adding.",
              details: notes.slice(0, 5),
            },
      );
    } catch (err) {
      setAiResult({ kind: "error", text: `Stopped: ${errorText(err)}` });
    } finally {
      setProgress(null);
      setBusy(null);
      router.refresh();
    }
  }

  async function add() {
    setConfirming(null);
    const result = await run(`Adding ${n(counts.toAdd)} records as v${update.next.label}… this takes about a minute.`, () => applyUpdate(update.id));
    if (result?.ok) setMessage({ kind: "ok", text: `Added ${n(result.added)} records. v${result.label} is stored.` });
  }

  return (
    <>
      <div className="rounded-card border border-border bg-surface px-lg py-md text-body-sm">
        <p className="text-heading">
          {update.inputName} <span className="text-muted">· source “{update.source}” · read against v{update.baseLabel}</span>
        </p>
        <p className="mt-xs text-muted">
          {update.map.reader === "ai"
            ? "No header row: read by AI."
            : `Columns read: ${update.map.used.map((item) => `${item.header} → ${item.column === "name" ? "First Name + Last Name" : item.column}${item.by === "ai" ? " (AI)" : ""}`).join(", ")}.`}
          {update.map.ignored.length > 0 ? ` Not read: ${update.map.ignored.join(", ")}.` : ""}
        </p>
        <p className="mt-sm flex flex-wrap gap-x-lg gap-y-xs">
          <span className="text-success">{n(counts.ready)} ready</span>
          <span className={counts.missing > 0 ? "text-error" : "text-muted"}>{n(counts.missing)} missing required fields</span>
          <span className="text-muted">{n(counts.inDb)} already in the database</span>
          <span className="text-muted">{n(counts.repeated)} repeated</span>
        </p>
        <div className="mt-md flex flex-wrap items-center gap-sm">
          <button type="button" className={secondaryButton} disabled={Boolean(busy) || !update.ai.configured || update.ai.all === 0} onClick={() => enrich("all")}>
            Enrich All with AI
          </button>
          <button
            type="button"
            className={secondaryButton}
            disabled={Boolean(busy) || !update.ai.configured || update.ai.required === 0}
            onClick={() => enrich("required")}
          >
            Enrich Required Fields Only with AI
          </button>
          {confirming === "add" ? (
            <>
              <span className="text-heading">
                Add {n(counts.toAdd)} as v{update.next.label}?
              </span>
              <button type="button" className={primaryButton} disabled={Boolean(busy)} onClick={add}>
                Yes, Add
              </button>
              <button type="button" className={secondaryButton} onClick={() => setConfirming(null)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className={primaryButton} disabled={Boolean(busy) || counts.toAdd === 0} onClick={() => setConfirming("add")}>
              Add {n(counts.toAdd)} to the DB
            </button>
          )}
          {confirming === "discard" ? (
            <>
              <button
                type="button"
                className={secondaryButton}
                disabled={Boolean(busy)}
                onClick={async () => {
                  setConfirming(null);
                  await run("Discarding…", () => discardUpdate(update.id));
                }}
              >
                Yes, Discard
              </button>
              <button type="button" className={secondaryButton} onClick={() => setConfirming(null)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="text-body-sm text-muted underline disabled:opacity-40" disabled={Boolean(busy)} onClick={() => setConfirming("discard")}>
              Discard
            </button>
          )}
        </div>
        {progress ? (
          <div role="status" aria-live="polite" className="mt-md flex items-center gap-sm rounded-card border border-border bg-background px-md py-sm">
            <span aria-hidden className="inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-muted border-t-transparent" />
            <span className="text-heading">
              {progress.label}:{" "}
              {progress.total === null
                ? "looking up the first firms…"
                : `${n(progress.done)} of ${n(progress.total)} firm${progress.total === 1 ? "" : "s"} done`}
            </span>
            {progress.total ? (
              <span className="ml-auto h-1.5 w-40 overflow-hidden rounded-full bg-border">
                <span className="block h-full bg-success transition-all" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
              </span>
            ) : null}
          </div>
        ) : aiResult ? (
          <div role={aiResult.kind === "error" ? "alert" : "status"} className={`mt-md rounded-card border px-md py-sm ${aiResult.kind === "ok" ? "border-success text-success" : "border-error text-error"}`}>
            <p>{aiResult.text}</p>
            {aiResult.details?.length ? (
              <ul className="mt-xs list-disc pl-lg text-muted">
                {aiResult.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <p className="mt-sm text-muted">
          {counts.toAdd > 0
            ? `Adding makes v${update.next.label} (${update.next.kind.toLowerCase()}: ${counts.toAdd >= 10 ? "10 or more records" : "under 10 records"})${counts.newFirms > 0 ? `, with ${n(counts.newFirms)} new firm${counts.newFirms === 1 ? "" : "s"}` : ""}. Lines that are not ready stay out.`
            : "No line is ready to add yet."}
          {update.ai.configured ? ` AI covers up to ${UPDATE_AI_LINES} lines per update.` : " AI is not configured."}
          {update.ai.failed > 0 ? ` ${n(update.ai.failed)} firm lookups failed.` : ""}
        </p>
      </div>

      <div className="mt-md overflow-x-auto rounded-card border border-border bg-surface">
        <table className="w-full min-w-[920px] text-left text-body-sm">
          <thead>
            <tr className="border-b border-border text-label uppercase tracking-label text-muted">
              <th className="px-lg py-sm font-medium">Person</th>
              <th className="px-md py-sm font-medium">Firm</th>
              <th className="px-md py-sm font-medium">Email</th>
              <th className="px-md py-sm font-medium">Required Fields</th>
              <th className="px-md py-sm font-medium">Additional Fields</th>
              <th className="px-md py-sm font-medium">Status</th>
              <th className="px-lg py-sm" />
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <Line
                key={line.index}
                line={line}
                updateId={update.id}
                layered={update.layered}
                open={editing === line.index}
                busy={Boolean(busy)}
                onToggle={() => setEditing(editing === line.index ? null : line.index)}
                run={run}
              />
            ))}
          </tbody>
        </table>
      </div>
      {update.lines.length > SHOWN ? (
        <button type="button" className="mt-sm text-body-sm text-muted underline" onClick={() => setShowAll(!showAll)}>
          {showAll ? `Show the first ${SHOWN}` : `Show All ${n(update.lines.length)} Lines`}
        </button>
      ) : null}
    </>
  );
}

function Line({
  line,
  updateId,
  layered,
  open,
  busy,
  onToggle,
  run,
}: {
  line: LineView;
  updateId: string;
  layered: boolean;
  open: boolean;
  busy: boolean;
  onToggle: () => void;
  run: Run;
}) {
  const person = `${line.resolved["First Name"] ?? ""} ${line.resolved["Last Name"] ?? ""}`.trim();
  const duplicate = line.status === "in_db" || line.status === "repeated";
  const requiredOk = line.missingRequired.length === 0;
  const aiCount = Object.keys(line.ai).length;
  return (
    <>
      <tr className={`border-b border-border align-top ${duplicate ? "text-muted" : ""}`}>
        <td className="px-lg py-sm text-heading">{person || "—"}</td>
        <td className="px-md py-sm">
          {line.resolved["Firm Name"] || "—"}
          <span className="block text-muted">
            {line.firmId ? `In the database · ${line.firmId}` : `New firm${line.values.FirmID ? ` · ${line.values.FirmID}` : ""}`}
          </span>
          {line.firmNote ? <span className="block text-warning">{line.firmNote}</span> : null}
        </td>
        <td className="px-md py-sm font-mono">{line.resolved["Work Email"] || "—"}</td>
        <td className={`px-md py-sm ${requiredOk ? "text-success" : "text-error"}`}>
          {requiredOk ? "✓ All there" : `Missing: ${line.missingRequired.join(", ")}`}
          {line.unknown.length > 0 ? <span className="block text-warning">Not a database value: {line.unknown.join("; ")}</span> : null}
        </td>
        <td
          className={`px-md py-sm ${line.missingAdditional.length === 0 ? "text-success" : "text-warning"}`}
          title={line.missingAdditional.join(", ")}
        >
          {line.missingAdditional.length === 0 ? "✓ All there" : `Missing ${line.missingAdditional.length}`}
        </td>
        <td className="px-md py-sm">
          <span className={line.status === "ready" ? "text-success" : line.status === "missing" ? "text-error" : ""}>{STATUS[line.status]}</span>
          {line.possibleDuplicate ? <span className="block text-warning">Same name is already at this firm</span> : null}
          {line.status === "ready" && !line.included ? <span className="block text-muted">Left out</span> : null}
          {aiCount > 0 ? <span className="block text-muted">{aiCount} filled by AI</span> : null}
        </td>
        <td className="whitespace-nowrap px-lg py-sm text-right">
          {line.status === "ready" ? (
            <button
              type="button"
              disabled={busy}
              className="mr-sm text-muted underline disabled:opacity-40"
              onClick={() => run("Saving…", () => saveUpdateLine(updateId, line.index, { include: !line.included }))}
            >
              {line.included ? "Leave Out" : "Include"}
            </button>
          ) : null}
          {duplicate ? null : (
            <button type="button" disabled={busy} className="text-muted underline disabled:opacity-40" onClick={onToggle}>
              {open ? "Close" : "Edit"}
            </button>
          )}
        </td>
      </tr>
      {open ? (
        <tr className="border-b border-border bg-background">
          <td colSpan={7} className="px-lg py-md">
            <LineEditor key={JSON.stringify(line.values)} line={line} updateId={updateId} layered={layered} busy={busy} run={run} onDone={onToggle} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Every field of a line. A firm already in the database keeps its own fields, so only the person's are shown. */
function LineEditor({
  line,
  updateId,
  layered,
  busy,
  run,
  onDone,
}: {
  line: LineView;
  updateId: string;
  layered: boolean;
  busy: boolean;
  run: Run;
  onDone: () => void;
}) {
  // A new firm's own fields (v11 on) are entered here and stored on its Overview row. The app's checks are not typed.
  const fund: DbColumn[] = layered ? FUND_COLUMNS.filter((column) => !APP_COLUMNS.includes(column)) : [];
  const person: DbColumn[] = layered ? [...PERSON_COLUMNS] : PERSON_COLUMNS.filter((column) => column !== "Contact LinkedIn");
  const columns: DbColumn[] = line.firmId
    ? ["FirmID", ...person, ...CARRIED_COLUMNS]
    : ["FirmID", ...FIRM_COLUMNS, ...fund, ...person, ...CARRIED_COLUMNS];
  const [values, setValues] = useState<Record<string, string>>(() => {
    const start: Record<string, string> = {};
    // The standardized value where there is one, so what is shown is what would be stored.
    for (const column of columns) start[column] = line.resolved[column] ?? line.values[column] ?? "";
    // The firm the line was matched to stays its firm through an edit, unless the FirmID is changed here.
    start.FirmID = line.firmId ?? line.values.FirmID ?? "";
    return start;
  });
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        // Fields not shown (the firm's, for a firm in the database) are kept as they were.
        const kept: Record<string, string> = { ...(line.values as Record<string, string>), ...values };
        const result = await run("Saving…", () => saveUpdateLine(updateId, line.index, { values: kept }));
        if (result?.ok) onDone();
      }}
    >
      <div className="grid gap-sm sm:grid-cols-2 lg:grid-cols-4">
        {columns.map((column) => (
          <label key={column} className="flex flex-col gap-xs text-body-sm">
            <span className="text-muted">
              {column === "FirmID" ? "FirmID (in the database, or new)" : column}
              {line.ai[column] ? <span className="text-primary"> · {line.ai[column]}</span> : null}
            </span>
            <input className={input} value={values[column]} onChange={(event) => setValues({ ...values, [column]: event.target.value })} />
          </label>
        ))}
      </div>
      <div className="mt-md flex gap-sm">
        <button type="submit" className={primaryButton} disabled={busy}>
          Save Line
        </button>
        <button type="button" className={secondaryButton} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
