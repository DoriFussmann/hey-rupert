"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  findByUrl,
  listChats,
  listConnections,
  listProfileViews,
  listMessages,
  listSentRequests,
  openProfile,
  searchPeople,
  sendConnectionRequest,
  sendMessage,
  withdrawRequest,
} from "@/app/admin/linkedin-trial/actions";
import { NOTE_LIMIT, asObject, asText, listOf, messagesOf, noteProblem, personOf, type Person } from "@/lib/linkedin/core";
import type { ApiResult } from "@/lib/linkedin/unipile";

const inputClass = "w-full rounded-md border border-border bg-background px-md py-sm text-body-sm text-heading";
const buttonClass =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

/** One call at a time per section, with its last result. */
function useCall() {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ApiResult | null>(null);
  async function call(run: () => Promise<ApiResult>) {
    setPending(true);
    setResult(null);
    let outcome: ApiResult;
    try {
      outcome = await run();
    } catch {
      outcome = { ok: false, error: "The request failed before an answer came back. Check on LinkedIn before repeating a send.", raw: null };
    }
    setResult(outcome);
    setPending(false);
    return outcome;
  }
  return { pending, result, call, clear: () => setResult(null) };
}

function Raw({ value }: { value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <details className="mt-sm text-body-sm text-muted">
      <summary className="cursor-pointer">Raw response</summary>
      <pre className="mt-xs max-h-96 overflow-auto rounded-md border border-border bg-background p-sm text-[12px]">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}

function Outcome({ result, success }: { result: ApiResult | null; success: string }) {
  if (!result) return null;
  return (
    <div className="mt-sm">
      <p role={result.ok ? "status" : "alert"} className={`text-body-sm ${result.ok ? "text-success" : "text-error"}`}>
        {result.ok ? success : result.error}
      </p>
      <Raw value={result.raw} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-lg rounded-card border border-border bg-surface p-lg">
      <h2 className="mb-md text-h3 font-light">{title}</h2>
      {children}
    </section>
  );
}

function Confirm({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-sm text-body-sm text-body">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}

export function LinkedInTrial({ accounts }: { accounts: ApiResult }) {
  const router = useRouter();
  const rows = accounts.ok ? listOf(accounts.raw) : [];
  const linkedIn = rows.filter((a) => a.provider === "linkedin");
  const [chosen, setChosen] = useState("");
  const accountId =
    chosen || asText((linkedIn.find((a) => a.status === "running") ?? linkedIn[0])?.id);
  const [person, setPerson] = useState<Person | null>(null);

  return (
    <>
      <Section title="Accounts">
        {!accounts.ok ? (
          <p role="alert" className="text-body-sm text-error">
            {accounts.error}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-body-sm text-muted">No accounts are linked in Unipile for this API key.</p>
        ) : (
          <ul className="space-y-sm text-body-sm">
            {rows.map((a) => {
              const id = asText(a.id);
              const products = Object.entries(asObject(asObject(a.metadata).products_connection_status));
              return (
                <li key={id} className="flex items-start gap-sm">
                  <input
                    type="radio"
                    name="account"
                    aria-label={`Use ${asText(a.name) || id}`}
                    disabled={a.provider !== "linkedin"}
                    checked={id === accountId}
                    onChange={() => {
                      setChosen(id);
                      setPerson(null);
                    }}
                  />
                  <span>
                    <span className="text-heading">{asText(a.name) || "(no name)"}</span> · {asText(a.provider)} · {id} ·{" "}
                    <span className={a.status === "running" ? "text-success" : "text-error"}>{asText(a.status)}</span>
                    {a.is_locked === true ? <span className="text-error"> · locked (no active subscription)</span> : null}
                    {products.length > 0 ? (
                      <span className="block text-muted">{products.map(([k, v]) => `${k}: ${asText(v)}`).join(", ")}</span>
                    ) : null}
                    {a.status !== "running" ? (
                      <span className="block text-muted">
                        The account list gives no error reason. See the status in the Unipile dashboard, or run a search below to
                        see the error the API returns.
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <button type="button" className={`${buttonClass} mt-md`} onClick={() => router.refresh()}>
          Reload Accounts
        </button>
        <Raw value={accounts.raw} />
      </Section>

      {accountId ? (
        // Keyed by account: nothing found or typed for one account carries to another.
        <div key={accountId}>
          <FindPerson accountId={accountId} person={person} onPerson={setPerson} />
          <ConnectionRequest key={`request-${person?.id}`} accountId={accountId} person={person} />
          <PendingRequests accountId={accountId} />
          <Message key={`message-${person?.id}`} accountId={accountId} person={person} />
          <RecentConnections accountId={accountId} />
          <Replies accountId={accountId} />
          <ProfileViews accountId={accountId} />
        </div>
      ) : (
        <p className="text-body-sm text-muted">The other checks appear once a LinkedIn account is listed.</p>
      )}
    </>
  );
}

function FindPerson({
  accountId,
  person,
  onPerson,
}: {
  accountId: string;
  person: Person | null;
  onPerson: (p: Person | null) => void;
}) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const profile = useCall();
  const search = useCall();
  const matches = search.result?.ok ? listOf(search.result.raw).map(personOf) : [];

  async function show(run: () => Promise<ApiResult>) {
    onPerson(null);
    const r = await profile.call(run);
    if (r.ok) {
      const found = personOf(r.raw);
      if (found.id) onPerson(found);
    }
  }

  return (
    <Section title="Find a Person">
      <form
        className="flex gap-sm"
        onSubmit={(e) => {
          e.preventDefault();
          show(() => findByUrl(accountId, url));
        }}
      >
        <input className={inputClass} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.linkedin.com/in/…" aria-label="Profile URL" />
        <button type="submit" className={buttonClass} disabled={profile.pending || !url.trim()}>
          Find
        </button>
      </form>
      <form
        className="mt-sm flex gap-sm"
        onSubmit={(e) => {
          e.preventDefault();
          search.call(() => searchPeople(accountId, name, company));
        }}
      >
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name" />
        <input className={inputClass} value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Company" aria-label="Company" />
        <button type="submit" className={buttonClass} disabled={search.pending || !name.trim()}>
          Search
        </button>
      </form>

      <Outcome result={search.result} success={matches.length ? `${matches.length} found. Open one to use it below.` : "No one found."} />
      {matches.length > 0 ? (
        <ul className="mt-sm space-y-xs text-body-sm">
          {matches.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-md border-t border-border pt-xs">
              <span>
                <span className="text-heading">{m.name}</span> · {m.headline || "no headline"} · {m.degree}
              </span>
              <button type="button" className={buttonClass} disabled={profile.pending} onClick={() => show(() => openProfile(accountId, m.id))}>
                Open
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <Outcome result={profile.result} success="Profile loaded." />
      {person ? (
        <dl className="mt-md grid grid-cols-[max-content_1fr] gap-x-md gap-y-xs text-body-sm">
          {[
            ["Name", person.name],
            ["Headline", person.headline],
            ["Current Company", person.company],
            ["Profile Identifier", person.identifier],
            ["Unipile User ID", person.id],
            ["Connection", person.degree],
            ["Request Status", person.requestStatus],
          ].map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="text-heading">{value || "Not given"}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </Section>
  );
}

function ConnectionRequest({ accountId, person }: { accountId: string; person: Person | null }) {
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const send = useCall();
  const problem = noteProblem(note);

  return (
    <Section title="Send a Connection Request">
      {!person ? (
        <p className="text-body-sm text-muted">Find a person first.</p>
      ) : person.connected ? (
        <p className="text-body-sm text-muted">You are already connected to {person.name}.</p>
      ) : (
        <div className="space-y-sm">
          <textarea className={inputClass} rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" aria-label="Note" />
          <p className={`text-body-sm ${problem ? "text-error" : "text-muted"}`}>
            {problem ?? `${note.trim().length} of ${NOTE_LIMIT} characters. Free LinkedIn accounts get few requests with a note each month.`}
          </p>
          <Confirm checked={confirmed} onChange={setConfirmed}>
            I want to send this to {person.name}
          </Confirm>
          <button
            type="button"
            className={buttonClass}
            disabled={!confirmed || send.pending || Boolean(problem)}
            onClick={() => {
              setConfirmed(false);
              send.call(() => sendConnectionRequest(accountId, person.id, note, true));
            }}
          >
            {send.pending ? "Sending…" : "Send Request"}
          </button>
          <Outcome result={send.result} success={`Request sent to ${person.name}.`} />
        </div>
      )}
    </Section>
  );
}

function PendingRequests({ accountId }: { accountId: string }) {
  const list = useCall();
  const withdraw = useCall();
  const [ticked, setTicked] = useState("");
  const requests = list.result?.ok ? listOf(list.result.raw) : [];
  const more = list.result?.ok && Boolean(asObject(list.result.raw).next_cursor);
  const load = () => {
    setTicked("");
    return list.call(() => listSentRequests(accountId));
  };

  return (
    <Section title="Pending Requests">
      <button type="button" className={buttonClass} disabled={list.pending} onClick={() => { withdraw.clear(); load(); }}>
        {list.pending ? "Loading…" : "Load Sent Requests"}
      </button>
      <Outcome
        result={list.result}
        success={`${requests.length} pending${more ? " (first page only)" : ""}.`}
      />
      <ul className="mt-sm space-y-sm text-body-sm">
        {requests.map((r) => {
          const id = asText(r.id);
          const name = asText(asObject(r.user).display_name) || id;
          return (
            <li key={id} className="flex flex-wrap items-center justify-between gap-md border-t border-border pt-sm">
              <span>
                <span className="text-heading">{name}</span> · {asText(r.created_at) || "date not given"}
                {r.message ? <span className="block text-muted">{asText(r.message)}</span> : null}
              </span>
              <span className="flex items-center gap-sm">
                <Confirm checked={ticked === id} onChange={(v) => setTicked(v ? id : "")}>
                  I want to withdraw the request to {name}
                </Confirm>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={ticked !== id || withdraw.pending}
                  onClick={async () => {
                    setTicked("");
                    const done = await withdraw.call(() => withdrawRequest(accountId, id, true));
                    if (done.ok) await load();
                  }}
                >
                  Withdraw
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      <Outcome result={withdraw.result} success="Request withdrawn." />
    </Section>
  );
}

function Message({ accountId, person }: { accountId: string; person: Person | null }) {
  const [text, setText] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const send = useCall();

  return (
    <Section title="Send a Message">
      {!person ? (
        <p className="text-body-sm text-muted">Find a person first.</p>
      ) : person.connected === false ? (
        <p className="text-body-sm text-muted">{person.name} is not a connection, so messaging is off.</p>
      ) : (
        <div className="space-y-sm">
          {person.connected === null ? (
            <p className="text-body-sm text-warning">Unipile did not say whether {person.name} is a connection.</p>
          ) : null}
          <textarea className={inputClass} rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Message" aria-label="Message" />
          <Confirm checked={confirmed} onChange={setConfirmed}>
            I want to send this to {person.name}
          </Confirm>
          <button
            type="button"
            className={buttonClass}
            disabled={!confirmed || send.pending || !text.trim()}
            onClick={() => {
              setConfirmed(false);
              send.call(() => sendMessage(accountId, person.id, text, true));
            }}
          >
            {send.pending ? "Sending…" : "Send Message"}
          </button>
          <Outcome result={send.result} success={`Message sent to ${person.name}.`} />
        </div>
      )}
    </Section>
  );
}

function ProfileViews({ accountId }: { accountId: string }) {
  const list = useCall();
  const body = list.result?.ok ? asObject(asObject(list.result.raw).response) : {};
  const rows = list.result?.ok ? (Array.isArray(body.entities) ? body.entities : listOf(body)) : [];
  const total = asObject(body.analytics).views_count;

  return (
    <Section title="Who Viewed My Profile">
      <p className="text-body-sm text-muted">
        The LinkedIn counterpart of an email open. How many viewers LinkedIn names depends on the plan of this account, and private viewers stay anonymous.
      </p>
      <button type="button" className={buttonClass} disabled={list.pending} onClick={() => list.call(() => listProfileViews(accountId))}>
        {list.pending ? "Loading…" : "Load Profile Views"}
      </button>
      <Outcome result={list.result} success={`${rows.length} viewers named${typeof total === "number" ? `, ${total} views in the last 90 days` : ""}.`} />
      <ul className="mt-sm space-y-xs text-body-sm">
        {rows.map((r, i) => {
          const user = asObject(r.user);
          const viewer = asObject(r.viewer);
          const name =
            asText(r.display_name) || asText(user.display_name) || asText(viewer.display_name) || asText(r.name) || "Viewer not named";
          const when = asText(r.viewed_at) || asText(r.created_at) || asText(r.date);
          const headline = asText(r.headline) || asText(user.headline) || asText(viewer.headline);
          return (
            <li key={asText(r.id) || String(i)} className="border-t border-border pt-xs">
              <span className="text-heading">{name}</span>
              {when ? ` · ${when}` : ""}
              {headline ? <span className="block text-muted">{headline}</span> : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function RecentConnections({ accountId }: { accountId: string }) {
  const list = useCall();
  const rows = list.result?.ok ? listOf(list.result.raw) : [];

  return (
    <Section title="Recent Connections">
      <p className="text-body-sm text-muted">
        The connections of this account, as Unipile lists them. A request someone accepted, or one you accepted, should appear here.
      </p>
      <button type="button" className={buttonClass} disabled={list.pending} onClick={() => list.call(() => listConnections(accountId))}>
        {list.pending ? "Loading…" : "Load Connections"}
      </button>
      <Outcome result={list.result} success={`${rows.length} connections shown (first page only).`} />
      <ul className="mt-sm space-y-xs text-body-sm">
        {rows.map((r, i) => {
          const user = asObject(r.user);
          const name = asText(r.display_name) || asText(user.display_name) || asText(r.name) || asText(r.id);
          const when = asText(r.connected_at) || asText(r.created_at);
          return (
            <li key={asText(r.id) || String(i)} className="border-t border-border pt-xs">
              <span className="text-heading">{name || "Name not given"}</span>
              {when ? ` · ${when}` : ""}
              {r.headline ? <span className="block text-muted">{asText(r.headline)}</span> : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const FROM = { us: "You", them: "Them", unknown: "Sender not given" } as const;

function Replies({ accountId }: { accountId: string }) {
  const chats = useCall();
  const thread = useCall();
  const [open, setOpen] = useState("");
  const rows = chats.result?.ok ? listOf(chats.result.raw) : [];
  const messages = thread.result?.ok ? messagesOf(thread.result.raw) : [];
  const theirs = messages.filter((m) => m.from === "them" && !m.event).length;

  return (
    <Section title="Replies">
      <button
        type="button"
        className={buttonClass}
        disabled={chats.pending}
        onClick={() => {
          setOpen("");
          thread.clear();
          chats.call(() => listChats(accountId));
        }}
      >
        {chats.pending ? "Loading…" : "Load Recent Chats"}
      </button>
      <Outcome result={chats.result} success={`${rows.length} recent chats.`} />
      <ul className="mt-sm space-y-xs text-body-sm">
        {rows.map((c) => {
          const id = asText(c.id);
          return (
            <li key={id} className="flex items-center justify-between gap-md border-t border-border pt-xs">
              <span>
                <span className="text-heading">{asText(c.name) || id}</span> · {asText(c.last_message_timestamp) || "no date"}
                {Number(c.unread_count) > 0 ? ` · ${asText(c.unread_count)} unread` : ""}
              </span>
              <button
                type="button"
                className={buttonClass}
                disabled={thread.pending}
                aria-pressed={open === id}
                onClick={() => {
                  setOpen(id);
                  thread.call(() => listMessages(accountId, id));
                }}
              >
                Show Messages
              </button>
            </li>
          );
        })}
      </ul>
      <Outcome
        result={thread.result}
        success={`${messages.length} latest messages in ${asText(rows.find((c) => c.id === open)?.name) || "this chat"}, ${theirs} from the other person.`}
      />
      <ul className="mt-sm space-y-xs text-body-sm">
        {messages.map((m) => (
          <li key={m.id} className="border-t border-border pt-xs">
            <span className={m.from === "them" ? "font-medium text-primary" : "text-muted"}>{FROM[m.from]}</span>{" "}
            <span className="text-muted">{m.at}</span>
            <span className="block whitespace-pre-wrap text-heading">{m.text || (m.event ? "(event)" : "(no text)")}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
