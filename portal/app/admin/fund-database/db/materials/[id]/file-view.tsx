"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { archiveMaterial, auditMaterial, discardMaterialSend, removeMaterialRows, saveMaterialMapping, saveMaterialOptions, sendMaterial, tickMaterialTask } from "@/app/admin/fund-database/db/materials/actions";
import { StatusPill, day } from "@/app/admin/fund-database/db/materials/materials-panel";
import { uploadMaterial } from "@/app/admin/fund-database/db/materials/upload";
import { Section, buttonClass, card, inputClass, n, primaryClass, td, th } from "@/app/admin/fund-database/db/ui";
import { ALL_FIELDS, CONTACT_ENRICH, FIRM_ENRICH, contentWorthALook, verdictLine, type Rules } from "@/lib/fdb/intake";
import { sendLine } from "@/lib/fdb/intake-send";
import type { FileRow, TaskRow, VersionRow } from "@/lib/fdb/intake-server";

// One material. The page shows what the last scan stored; every button that
// changes the file (a new version, the columns, the options) audits it again.

const KIND_TEXT = { firms: "Firms (one row per firm)", contacts: "Contacts (one row per person, with their firm)", deals: "Deals (one row per round)" } as const;
const UNIT = { rows: ["row", "rows"], firms: ["firm", "firms"], columns: ["column", "columns"] } as const;

function count(value: number, unit: TaskRow["unit"]) {
  return `${n(value)} ${UNIT[unit][value === 1 ? 0 : 1]}`;
}

function downloadHref(fileId: string, versionId: string, check = false) {
  return `/admin/fund-database/db/materials/file?file=${fileId}&version=${versionId}${check ? "&check=1" : ""}`;
}

export function FileView({ file, versions, tasks }: { file: FileRow; versions: VersionRow[]; tasks: TaskRow[] }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [versionNote, setVersionNote] = useState("");
  // To-dos picked for one combined download (not the done ticks).
  const [picked, setPicked] = useState<string[]>([]);
  const pick = (key: string) => setPicked((list) => (list.includes(key) ? list.filter((entry) => entry !== key) : [...list, key]));
  const latest = versions[0] ?? null;
  const scan = latest?.scan ?? null;
  const verdict = scan?.verdict ?? null;
  const send = file.send;
  // Being sent (staged, not yet published): the file must not change under it.
  const midSend = send?.state === "staging" || send?.state === "staged";
  const locked = file.status === "sent" || midSend;

  /** Runs the send step by step until it is published or stops with an error. */
  async function runSend(start: boolean) {
    setError(null);
    setNotice(null);
    setBusy(start ? "Auditing once more and preparing what goes in…" : "Picking up where it stopped…");
    try {
      let step = await sendMaterial({ fileId: file.id, start });
      while (step.ok && !step.error && (step.state !== "published" || step.leftoverDue)) {
        setBusy(`Sending to the database: ${step.line} Keep this page open.`);
        step = await sendMaterial({ fileId: file.id });
      }
      if (!step.ok) setError(step.error);
      else if (step.error) setError(step.state === "published" ? step.error : `Staged, but not published: ${step.error}`);
      else setNotice(`In the database${step.version ? ` as version ${step.version}` : ""}. ${step.line}`);
    } catch {
      setError("That took too long or the connection dropped. Reload the page: what was staged is kept, and Continue Sending picks it up.");
    }
    setBusy(null);
    router.refresh();
  }

  function confirmSend() {
    if (!verdict) return;
    const parts = [
      verdict.kind === "deals" ? `${n(verdict.deals.new + verdict.deals.existing)} rounds` : `${n(verdict.firms.new)} new firms, ${n(verdict.firms.existing)} firms already in the database (only their empty fields are filled${file.rules.conflicts === "review" ? "; values that differ go to Review" : "; where the file differs, the database's value is kept"})`,
      verdict.kind === "contacts" ? `${n(verdict.contacts.new)} new contacts, ${n(verdict.contacts.existing)} already there` : "",
      verdict.fail ? `${n(verdict.fail)} rows that don't pass stay behind as a leftover material` : "every row passes",
    ].filter(Boolean);
    if (window.confirm(`Send “${file.title}” version ${latest?.n} to the database?\n\n${parts.join("\n")}\n\nIt is staged and published as its own database version. Records can't be deleted from the database afterwards.`)) void runSend(true);
  }

  async function act<T extends { ok: boolean; error?: string }>(label: string, work: () => Promise<T>, done?: (result: Extract<T, { ok: true }>) => string | null) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const result = await work();
      if (!result.ok) setError(result.error ?? "Something went wrong.");
      else if (done) setNotice(done(result as Extract<T, { ok: true }>));
    } catch {
      setError("That took too long or the connection dropped. Reload the page to see where it got to.");
    }
    setBusy(null);
    router.refresh();
  }

  // Open to-dos first, in the audit's order; the done and cleared ones after them.
  const blocking = tasks.filter((task) => task.blocking && (task.openCount > 0 || task.done)).sort((a, b) => Number(a.openCount === 0) - Number(b.openCount === 0));
  const delta = scan?.delta ?? null;
  const optional = tasks.filter((task) => !task.blocking && task.openCount > 0);
  const cleared = tasks.filter((task) => task.blocking && task.openCount === 0 && !task.done);
  const mappedColumns = scan?.profile.columns.filter((column) => column.field) ?? [];

  return (
    <>
      <div className="mb-md rounded-card border border-primary/30 bg-primary/5 px-lg py-md text-body-sm">
        <p className="font-medium text-heading">
          Material: {file.title} <span className="font-normal text-muted">· ID {file.id.slice(0, 8)} · added {day(file.createdAt)}</span>
        </p>
        <p className="mt-xs text-secondary">
          Everything on this page belongs to this one file: its versions, its to-do list, its options and its columns. No other material shares or changes any of it.
        </p>
      </div>
      <div className={`${card} p-lg`}>
        <div className="flex flex-wrap items-center gap-sm">
          <StatusPill status={file.status} />
          <p className={`text-body ${verdict?.ready ? "text-success" : "text-heading"}`}>{verdict ? verdictLine(verdict) : "Not scanned yet."}</p>
        </div>
        {latest ? (
          <p className="mt-xs text-body-sm text-muted">
            Version {latest.n} · {latest.fileName} · uploaded {day(latest.createdAt)}
            {scan ? ` · audited ${day(scan.at)}` : ""}
          </p>
        ) : null}
        <div className="mt-md flex flex-wrap items-end gap-sm">
          <button type="button" className={primaryClass} disabled={!!busy || !latest || locked} onClick={() => void act("Auditing every row against the database…", () => auditMaterial({ fileId: file.id }), (result) => result.line)}>
            Audit Now
          </button>
          {latest ? (
            <>
              <a className={buttonClass} href={downloadHref(file.id, latest.id, true)}>
                Download With Check Column
              </a>
              <a className={buttonClass} href={downloadHref(file.id, latest.id)}>
                Download as Uploaded
              </a>
            </>
          ) : null}
          {!locked ? (
            <button type="button" className={buttonClass} disabled={!!busy} onClick={() => void act(file.status === "archived" ? "Restoring…" : "Archiving…", () => archiveMaterial({ fileId: file.id, archived: file.status !== "archived" }))}>
              {file.status === "archived" ? "Restore" : "Archive"}
            </button>
          ) : null}
        </div>
        {!locked ? (
          <div className="mt-md flex flex-wrap items-end gap-sm border-t border-border pt-md">
            <label className="text-body-sm text-secondary">
              <span className="mb-xs block">Next version of this file only: what changed (optional)</span>
              <input className={`${inputClass} w-80`} value={versionNote} onChange={(event) => setVersionNote(event.target.value)} placeholder="e.g. filled Stage for all firms" maxLength={500} />
            </label>
            <input
              ref={input}
              type="file"
              accept=".xlsx,.csv,.tsv"
              className="hidden"
              onChange={(event) => {
                const picked = event.target.files?.[0];
                if (!picked) return;
                const send = async () => {
                  const first = await uploadMaterial(picked, { fileId: file.id, note: versionNote });
                  if (first.ok || !first.differentFile) return first;
                  // Mostly other columns: probably another file, which belongs in a material of its own.
                  const sure = window.confirm(`${first.error}\n\nIf this is a different file, press Cancel and add it under Materials › Add a Material, so the two don't mix.\n\nPress OK only if it is the same file with its columns renamed.`);
                  if (!sure) return { ok: false as const, error: `Not saved: ${first.error} Add it as its own material if it is a different file.` };
                  return uploadMaterial(picked, { fileId: file.id, note: versionNote, allowReshape: true });
                };
                void act(`Uploading and auditing ${picked.name} as version ${file.latest + 1} of ${file.title}…`, send, (result) => {
                  setVersionNote("");
                  return `Version ${file.latest + 1} saved. ${result.line}`;
                }).then(() => {
                  if (input.current) input.current.value = "";
                });
              }}
            />
            <button type="button" className={buttonClass} disabled={!!busy} onClick={() => input.current?.click()}>
              Upload Version {file.latest + 1}
            </button>
            <p className="basis-full text-muted">A different file goes under Materials › Add a Material and gets its own page and to-do list.</p>
          </div>
        ) : null}
        <div className="mt-md border-t border-border pt-md">
          {file.status === "sent" && send ? (
            <div className="text-body-sm">
              <p className="font-medium text-success">In the Database{send.version ? ` · version ${send.version}` : ""}</p>
              <p className="mt-xs text-secondary">
                Version {send.n} of this file was sent. {sendLine(send.counts, send.left)}
              </p>
              {send.leftoverId ? (
                <p className="mt-xs">
                  <a className="text-primary hover:underline" href={`/admin/fund-database/db/materials/${send.leftoverId}`}>
                    Open the leftover material
                  </a>
                </p>
              ) : null}
              {send.left > 0 && !send.leftoverReady ? (
                <p className="mt-xs">
                  <span className="text-warning">The leftover file with the {n(send.left)} rows that stayed behind has not been made yet. </span>
                  <button type="button" className={buttonClass} disabled={!!busy} onClick={() => void runSend(false)}>
                    Make the Leftover File
                  </button>
                </p>
              ) : null}
              {send.error ? <p className="mt-xs text-error">{send.error}</p> : null}
              {send.notes.length ? (
                <ul className="mt-xs list-disc pl-lg text-muted">
                  {send.notes.slice(0, 12).map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : midSend && send ? (
            <div className="text-body-sm">
              <p className="font-medium text-warning">
                {send.state === "staged" ? "Staged, Not Yet Published" : `Sending Stopped Part Way: ${n(send.next)} of ${n(send.total)} Staged`}
              </p>
              {send.error ? <p className="mt-xs text-error">{send.error}</p> : null}
              <p className="mt-xs max-w-prose text-muted">Nothing is in the database until it is published. The file is locked meanwhile. Discarding drops what was staged and unlocks it.</p>
              <div className="mt-sm flex flex-wrap gap-sm">
                <button type="button" className={primaryClass} disabled={!!busy} onClick={() => void runSend(false)}>
                  {send.state === "staged" ? "Publish Again" : "Continue Sending"}
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={!!busy}
                  onClick={() => {
                    if (window.confirm("Discard what was staged for this file? Nothing was published; the file goes back to its to-do list.")) void act("Discarding what was staged…", () => discardMaterialSend({ fileId: file.id }), (result) => `Discarded. The file is unlocked.${result.warning ? ` ${result.warning}` : ""}`);
                  }}
                >
                  Discard What Was Staged
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-sm text-body-sm">
              <button type="button" className={primaryClass} disabled={!!busy || !verdict || verdict.ok === 0 || file.status === "archived" || file.status === "sent"} onClick={confirmSend}>
                Send to Database
              </button>
              <p className="max-w-prose text-muted">
                {!verdict || verdict.ok === 0
                  ? "No row passes yet."
                  : verdict.ready
                    ? `Ready: all ${n(verdict.ok)} rows go in, staged and published as one database version.`
                    : `${n(verdict.ok)} rows pass and can go in now; the ${n(verdict.fail)} that don't stay behind as a leftover material with their own to-do list.`}
              </p>
            </div>
          )}
        </div>
        {busy ? <p className="mt-sm text-body-sm text-secondary" role="status">{busy}</p> : null}
        {notice ? <p className="mt-sm text-body-sm text-success" role="status">{notice}</p> : null}
        {error ? <p className="mt-sm text-body-sm text-error" role="alert">{error}</p> : null}
      </div>

      {delta ? (
        <Section title="What This Version Changed" note={`Version ${latest?.n} against version ${delta.from}, as the audit sees it. To-dos it finds done are ticked for you.`}>
          <div className={`${card} p-lg text-body-sm`}>
            <p className="text-heading">
              Rows passing: {n(delta.pass.before)} → {n(delta.pass.after)} of {n(delta.pass.total)}
            </p>
            <ul className="mt-sm space-y-xs">
              {delta.cleared.map((title) => (
                <li key={`c-${title}`} className="text-success">
                  Done: {title}
                </li>
              ))}
              {(delta.unchecked ?? []).map((title) => (
                <li key={`x-${title}`} className="text-warning">
                  No longer checked (a column is read differently, see Columns): {title}
                </li>
              ))}
              {delta.down.map((item) => (
                <li key={`d-${item.title}`} className="text-heading">
                  Partly done: {item.title} ({n(item.before)} → {n(item.after)} left)
                </li>
              ))}
              {delta.up.map((item) => (
                <li key={`u-${item.title}`} className="text-warning">
                  Grew: {item.title} ({n(item.before)} → {n(item.after)})
                </li>
              ))}
              {delta.added.map((item) => (
                <li key={`a-${item.title}`} className="text-warning">
                  New: {item.title} ({n(item.count)})
                </li>
              ))}
              {delta.same ? <li className="text-muted">Unchanged: {delta.same} to-do{delta.same === 1 ? "" : "s"}</li> : null}
            </ul>
            {delta.up.length || delta.added.length ? (
              <p className="mt-sm max-w-prose text-muted">A to-do can grow or appear after a fix: a firm that was stopped at an earlier step (for example, the same name as a firm in the database) is now checked for everything a new firm needs.</p>
            ) : null}
            {delta.content && contentWorthALook(delta.content) ? (
              <div className="mt-md border-t border-border pt-md">
                <p className="font-medium text-heading">Also Changed in the File</p>
                <p className="mt-xs max-w-prose text-muted">
                  Compared record by record with version {delta.from}, in the columns the database reads, whatever the to-dos asked. Check these were meant. Rows: {n(delta.content.rows.before)} → {n(delta.content.rows.after)}.
                </p>
                <ul className="mt-sm space-y-xs">
                  {delta.content.removed.count ? (
                    <li className="text-warning">
                      {n(delta.content.removed.count)} record{delta.content.removed.count === 1 ? "" : "s"} no longer in the file: {delta.content.removed.sample.join(", ")}
                      {delta.content.removed.count > delta.content.removed.sample.length ? ", …" : ""}
                    </li>
                  ) : null}
                  {delta.content.changed.map((entry) => (
                    <li key={`v-${entry.field}`} className="text-warning">
                      {entry.field}: {n(entry.count)} existing value{entry.count === 1 ? "" : "s"} replaced (e.g. {entry.sample})
                    </li>
                  ))}
                  {delta.content.emptied.map((entry) => (
                    <li key={`e-${entry.field}`} className="text-warning">
                      {entry.field}: {n(entry.count)} value{entry.count === 1 ? "" : "s"} emptied
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </Section>
      ) : null}

      <Section title="Summary">
        <div className={`${card} p-lg text-body-sm`}>
          {file.summary ? (
            <>
              <p className="text-heading">{file.summary.what}</p>
              <p className="mt-xs text-secondary">{file.summary.fits}</p>
              {file.summary.notes.length ? (
                <ul className="mt-sm list-disc pl-lg text-secondary">
                  {file.summary.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : (
            <p className="text-muted">No AI reading yet: the columns were matched by their names. Use Scan Again With AI under Columns.</p>
          )}
          {scan && verdict ? (
            <dl className="mt-md grid gap-x-lg gap-y-xs border-t border-border pt-md sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted">Holds</dt>
              <dd>{verdict.kind ? KIND_TEXT[verdict.kind] : "Not recognised"}</dd>
              <dt className="text-muted">Rows</dt>
              <dd>
                {n(scan.profile.rows)} in tab “{scan.profile.sheet}”
                {scan.profile.otherSheets.length ? ` · not read: ${scan.profile.otherSheets.map((sheet) => `${sheet.name} (${n(sheet.rows)})`).join(", ")}` : ""}
              </dd>
              {verdict.kind === "deals" ? (
                <>
                  <dt className="text-muted">Passing rows</dt>
                  <dd>{n(verdict.deals.new)} rounds of companies new to the database · {n(verdict.deals.existing)} of companies already there</dd>
                </>
              ) : verdict.kind ? (
                <>
                  <dt className="text-muted">Passing rows</dt>
                  <dd>
                    Firms: {n(verdict.firms.new)} new, {n(verdict.firms.existing)} already in the database
                    {verdict.kind === "contacts" ? ` · Contacts: ${n(verdict.contacts.new)} new, ${n(verdict.contacts.existing)} already there` : ""}
                  </dd>
                </>
              ) : null}
              <dt className="text-muted">Fields in the file</dt>
              <dd>{mappedColumns.length ? mappedColumns.map((column) => `${column.field} (${Math.round((column.filled / Math.max(1, scan.profile.rows)) * 100)}%)`).join(" · ") : "None recognised"}</dd>
            </dl>
          ) : null}
        </div>
      </Section>

      <Section
        title="To Do"
        action={
          latest ? (
            <span className="flex flex-wrap items-center gap-sm">
              <span className="text-body-sm text-muted">To work on it in a chat, give it both:</span>
              <a className={buttonClass} href={downloadHref(file.id, latest.id, true)}>
                1. Latest File With Check Column
              </a>
              <a className={buttonClass} href={`/admin/fund-database/db/materials/todo?file=${file.id}`}>
                2. All To-Dos as .md
              </a>
              {picked.length ? (
                <a className={primaryClass} href={`/admin/fund-database/db/materials/todo?file=${file.id}${picked.map((key) => `&task=${encodeURIComponent(key)}`).join("")}`}>
                  or the {picked.length} Picked as One .md
                </a>
              ) : null}
            </span>
          ) : undefined
        }
        note={`For ${file.title}, version ${latest?.n ?? 1}, and for no other file. What stands between it and the database, in the order to do it. With every new version the audit ticks what it finds done and updates each count; you can also tick a box yourself. Click a to-do's title for its rows and how to fix it. To hand a chat only some of them, tick Pick on those and download them as one file.`}
      >
        {blocking.length ? (
          <ul className={`${card} divide-y divide-border`}>
            {blocking.map((task) => (
              <TaskItem key={task.id} task={task} fileId={file.id} open={open === task.key} onToggle={() => setOpen(open === task.key ? null : task.key)} busy={!!busy || locked} act={act} picked={picked.includes(task.key)} onPick={() => pick(task.key)} />
            ))}
          </ul>
        ) : (
          <p className={`${card} p-lg text-body-sm ${verdict?.ready ? "text-success" : "text-muted"}`}>{verdict?.ready ? "Nothing left to do: every row passes." : "Nothing listed yet."}</p>
        )}
        {cleared.length ? <p className="mt-sm text-body-sm text-muted">Cleared by an earlier version: {cleared.map((task) => task.title).join(" · ")}.</p> : null}
        {optional.length ? (
          <>
            <h3 className="mb-sm mt-lg text-body-sm font-medium text-heading">Worth Knowing (Nothing Here Stops the File)</h3>
            <ul className={`${card} divide-y divide-border`}>
              {optional.map((task) => (
                <TaskItem key={task.id} task={task} fileId={file.id} open={open === task.key} onToggle={() => setOpen(open === task.key ? null : task.key)} busy={!!busy || locked} act={act} picked={picked.includes(task.key)} onPick={() => pick(task.key)} />
              ))}
            </ul>
          </>
        ) : null}
      </Section>

      <OptionsForm key={`${file.updatedAt}-options`} file={file} disabled={!!busy || locked} act={act} />
      {scan ? <ColumnsForm key={`${scan.at}-columns`} file={file} columns={scan.profile.columns} sheet={scan.profile.sheet} disabled={!!busy || locked} act={act} /> : null}

      <Section title="Versions" note="Every upload is kept. Removing rows from the to-do list also saves a version.">
        <div className={`${card} overflow-x-auto`}>
          <table className="w-full text-body-sm">
            <thead className="border-b border-border text-muted">
              <tr>
                <th className={th}>Version</th>
                <th className={th}>File</th>
                <th className={th}>What Changed</th>
                <th className={th}>Audit</th>
                <th className={th}>Uploaded</th>
                <th className={th}>Download</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => (
                <tr key={version.id} className="border-b border-border last:border-0">
                  <td className={td}>v{version.n}</td>
                  <td className={td}>{version.fileName}</td>
                  <td className={td}>{version.note || (version.n === 1 ? "As found" : "")}</td>
                  <td className={td}>{version.scan ? `${n(version.scan.verdict.ok)} of ${n(version.scan.verdict.total)} rows pass` : "Not scanned"}</td>
                  <td className={`${td} whitespace-nowrap`}>{day(version.createdAt)}</td>
                  <td className={`${td} whitespace-nowrap`}>
                    <a className="text-primary hover:underline" href={downloadHref(file.id, version.id)}>
                      As uploaded
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

type Act = <T extends { ok: boolean; error?: string }>(label: string, work: () => Promise<T>, done?: (result: Extract<T, { ok: true }>) => string | null) => Promise<void>;

function TaskItem({ task, fileId, open, onToggle, busy, act, picked, onPick }: { task: TaskRow; fileId: string; open: boolean; onToggle: () => void; busy: boolean; act: Act; picked: boolean; onPick: () => void }) {
  const stillOpen = task.openCount > 0;
  return (
    <li className="p-md">
      <div className="flex items-start gap-md">
        {task.blocking ? (
          <input
            type="checkbox"
            className="mt-[3px] h-4 w-4"
            checked={task.done}
            disabled={busy}
            aria-label={`Done: ${task.title}`}
            onChange={(event) => void act("Saving…", () => tickMaterialTask({ fileId, taskId: task.id, done: event.target.checked }))}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <button type="button" className="text-left text-body-sm font-medium text-heading hover:underline" aria-expanded={open} onClick={onToggle}>
            {task.title}
          </button>
          <p className="text-body-sm text-muted">
            {stillOpen ? `Audit: ${count(task.openCount, task.unit)}` : "Audit: clear"}
            {task.firstCount > task.openCount ? ` (was ${n(task.firstCount)})` : ""}
            {task.done && stillOpen && task.blocking ? " · ticked, but the latest version still has it" : ""}
            {task.done && !stillOpen && task.doneBy === "audit" ? " · ticked by the audit" : ""}
          </p>
        </div>
        {stillOpen ? (
          <label className="flex items-center gap-xs whitespace-nowrap text-body-sm text-muted">
            <input type="checkbox" checked={picked} onChange={onPick} aria-label={`Pick for a combined download: ${task.title}`} />
            Pick
          </label>
        ) : null}
        <a className={`${buttonClass} whitespace-nowrap`} href={`/admin/fund-database/db/materials/todo?file=${fileId}&task=${encodeURIComponent(task.key)}`} aria-label={`Download as .md: ${task.title}`}>
          Download .md
        </a>
      </div>
      {open ? (
        <div className="mt-md border-t border-border pt-md text-body-sm">
          <p className="max-w-prose text-secondary">{task.how}</p>
          {task.removable && stillOpen ? (
            <button
              type="button"
              className={`${buttonClass} mt-sm`}
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Remove these ${count(task.openCount, task.unit)} from the file? It is saved as a new version; the version before it is kept.`)) return;
                void act("Removing the rows and auditing the new version…", () => removeMaterialRows({ fileId, key: task.key }), (result) => `${n(result.removed)} rows removed, saved as a new version.`);
              }}
            >
              Remove These Rows
            </button>
          ) : null}
          {task.rows.length && stillOpen ? (
            <div className="mt-md max-h-80 overflow-auto rounded-md border border-border">
              <table className="w-full">
                <thead className="sticky top-0 border-b border-border bg-surface text-muted">
                  <tr>
                    <th className={th}>Row</th>
                    <th className={th}>What</th>
                    <th className={th}>Found</th>
                  </tr>
                </thead>
                <tbody>
                  {task.rows.map((row) => (
                    <tr key={row.row} className="border-b border-border last:border-0">
                      <td className={td}>{row.row}</td>
                      <td className={td}>{row.label}</td>
                      <td className={td}>{row.note ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {task.rows.length && stillOpen && task.openCount > task.rows.length ? (
            <p className="mt-xs text-muted">First {n(task.rows.length)} shown. Download With Check Column lists every row.</p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function OptionsForm({ file, disabled, act }: { file: FileRow; disabled: boolean; act: Act }) {
  const [title, setTitle] = useState(file.title);
  const [source, setSource] = useState(file.source);
  const [note, setNote] = useState(file.note);
  const [rules, setRules] = useState<Rules>(file.rules);
  const toggle = (list: "extraFirm" | "extraContact", field: string) =>
    setRules({ ...rules, [list]: rules[list].includes(field) ? rules[list].filter((entry) => entry !== field) : [...rules[list], field] });
  return (
    <Section title="Options" note="What this file must meet before it can go in, on top of the database's own required fields. Saving audits the file again.">
      <div className={`${card} grid gap-md p-lg text-body-sm md:grid-cols-2`}>
        <label className="text-secondary">
          <span className="mb-xs block">Name</span>
          <input className={`${inputClass} w-full`} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} />
        </label>
        <label className="text-secondary">
          <span className="mb-xs block">Source (stored on every record the file adds)</span>
          <input className={`${inputClass} w-full`} value={source} onChange={(event) => setSource(event.target.value)} maxLength={300} />
        </label>
        <label className="text-secondary md:col-span-2">
          <span className="mb-xs block">Notes to yourself</span>
          <textarea className={`${inputClass} w-full`} rows={2} value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} />
        </label>
        <label className="text-secondary">
          <span className="mb-xs block">Contacts each firm needs (those already in the database count)</span>
          <select className={inputClass} value={rules.minContacts} onChange={(event) => setRules({ ...rules, minContacts: Number(event.target.value) })}>
            {[0, 1, 2, 3, 4, 5].map((value) => (
              <option key={value} value={value}>
                {value === 0 ? "0 (firms go to Needs Contacts)" : value}
              </option>
            ))}
          </select>
        </label>
        <label className="text-secondary">
          <span className="mb-xs block">Rows already in the database</span>
          <select className={inputClass} value={rules.existing} onChange={(event) => setRules({ ...rules, existing: event.target.value === "skip" ? "skip" : "fill" })}>
            <option value="fill">Fill their empty fields</option>
            <option value="skip">Leave out</option>
          </select>
        </label>
        <label className="text-secondary">
          <span className="mb-xs block">Where the file and the database disagree</span>
          <select className={inputClass} value={rules.conflicts} onChange={(event) => setRules({ ...rules, conflicts: event.target.value === "review" ? "review" : "keep" })}>
            <option value="keep">Keep the database&apos;s value</option>
            <option value="review">Send the file&apos;s value to Review</option>
          </select>
        </label>
        <fieldset className="md:col-span-2">
          <legend className="mb-xs text-secondary">Also Require on Every New Firm</legend>
          <div className="flex flex-wrap gap-x-lg gap-y-xs">
            {FIRM_ENRICH.map((field) => (
              <label key={field} className="flex items-center gap-xs text-heading">
                <input type="checkbox" checked={rules.extraFirm.includes(field)} onChange={() => toggle("extraFirm", field)} />
                {field}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="md:col-span-2">
          <legend className="mb-xs text-secondary">Also Require on Every New Contact</legend>
          <div className="flex flex-wrap gap-x-lg gap-y-xs">
            {CONTACT_ENRICH.map((field) => (
              <label key={field} className="flex items-center gap-xs text-heading">
                <input type="checkbox" checked={rules.extraContact.includes(field)} onChange={() => toggle("extraContact", field)} />
                {field}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="md:col-span-2">
          <button type="button" className={primaryClass} disabled={disabled} onClick={() => void act("Saving and auditing…", () => saveMaterialOptions({ fileId: file.id, title, source, note, rules }), (result) => `Saved. ${result.line}`)}>
            Save and Audit
          </button>
        </div>
      </div>
    </Section>
  );
}

function ColumnsForm({ file, columns, sheet, disabled, act }: { file: FileRow; columns: { header: string; field: string | null; filled: number; sample: string[] }[]; sheet: string; disabled: boolean; act: Act }) {
  const [picked, setPicked] = useState<Record<string, string | null>>(Object.fromEntries(columns.map((column) => [column.header, column.field])));
  return (
    <Section
      title="Columns"
      note="How the file's columns are read. Correct one when it points at the wrong field; a column set to Not Used is ignored. Use the database's own headers in your next version and they are recognised without help."
      action={
        <button type="button" className={buttonClass} disabled={disabled} onClick={() => void act("Reading the file with AI and auditing…", () => auditMaterial({ fileId: file.id, ai: true }), (result) => result.aiNote ?? `Columns read again. ${result.line}`)}>
          Scan Again With AI
        </button>
      }
    >
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-body-sm">
          <thead className="border-b border-border text-muted">
            <tr>
              <th className={th}>Column in the File</th>
              <th className={th}>Database Field</th>
              <th className={th}>Filled</th>
              <th className={th}>Examples</th>
            </tr>
          </thead>
          <tbody>
            {columns.map((column) => (
              <tr key={column.header} className="border-b border-border last:border-0">
                <td className={td}>{column.header}</td>
                <td className={td}>
                  <select className={inputClass} aria-label={`Field for ${column.header}`} value={picked[column.header] ?? ""} onChange={(event) => setPicked({ ...picked, [column.header]: event.target.value || null })}>
                    <option value="">Not Used</option>
                    {ALL_FIELDS.map((field) => (
                      <option key={field} value={field}>
                        {field}
                      </option>
                    ))}
                  </select>
                </td>
                <td className={td}>{n(column.filled)}</td>
                <td className={`${td} text-muted`}>{column.sample.join(" · ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className={`${primaryClass} mt-md`} disabled={disabled} onClick={() => void act("Saving the columns and auditing…", () => saveMaterialMapping({ fileId: file.id, mapping: { sheet, columns: picked } }), (result) => `Columns saved. ${result.line}`)}>
        Save Columns and Audit
      </button>
    </Section>
  );
}
