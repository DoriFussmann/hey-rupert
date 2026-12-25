"use client";
import { askConfirm } from "@/components/confirm-dialog";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  archiveServiceOrder,
  generateServiceOrder,
  previewServiceOrderSend,
  sendServiceOrder,
  type ServiceOrderPreview,
} from "@/app/admin/actions";
import { FlowLayout, FlowPanel } from "@/components/flow/flow-layout";
import { InfoButton, ModalButton } from "@/components/flow/modal-button";
import { MarkdownBody } from "@/components/markdown-body";
import { formatDate, formatDateAtTime } from "@/lib/format";
import {
  STRIPE_INVOICE_LINK_ERROR,
  SETUP_FEE_LABEL,
  feeCents,
  feeLabelFromInput,
  monthlyFeeOf,
  setServiceOrderFees,
  setupFeeLabel,
  setupFeeOf,
  isStripeInvoiceLink,
  mergeServiceOrder,
} from "@/lib/service-order";
import { PACKAGE_LABELS, expectedMonthlyFee, monthlyFeeProblem } from "@/lib/package";
import type { ServiceOrderSend } from "@/lib/types";
import { StripeInvoicePicker } from "@/app/admin/stripe-invoice-picker";

const inputClass =
  "mt-sm w-full rounded-md border bg-background px-sm py-sm text-body-sm normal-case tracking-normal text-body outline-none focus:border-primary";
const primaryButton =
  "w-full rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondaryButton =
  "w-full rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

function sendStatus(send: ServiceOrderSend) {
  if (send.archived_at) return send.signature ? "Void (was signed)" : "Archived";
  if (send.signature) return `Signed ${formatDate(send.signature.signed_at)}`;
  return "Awaiting signature";
}

export function GenerateServiceOrder({
  clientId,
  sends,
  paymentReceivedAt,
  testPilot,
}: {
  clientId: string;
  sends: ServiceOrderSend[];
  paymentReceivedAt: string | null;
  /** Test pilot clients have no Setup Fee invoice. */
  testPilot: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [paymentLink, setPaymentLink] = useState("");
  const [linkTouched, setLinkTouched] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [view, setView] = useState<"active" | "archived">("active");
  const [source, setSource] = useState<"client" | "template" | null>(null);
  const [preview, setPreview] = useState<ServiceOrderPreview | null>(null);
  const [overrideMismatch, setOverrideMismatch] = useState(false);
  // Terms for this client: the fees typed here rewrite this copy of the
  // Service Order only. The Forms template is not changed.
  const [setupInput, setSetupInput] = useState("");
  const [monthlyInput, setMonthlyInput] = useState("");
  const [termsMessage, setTermsMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [editingText, setEditingText] = useState(false);
  const [templateFees, setTemplateFees] = useState<{ setup: string | null; monthly: string | null }>({
    setup: null,
    monthly: null,
  });

  function fillTermInputs(content: string) {
    setSetupInput((setupFeeOf(content) ?? "").replace("$", ""));
    setMonthlyInput((monthlyFeeOf(content) ?? "").replace("$", ""));
  }

  function changeDraft(next: string) {
    setDraft(next);
    setPreview(null);
    setOverrideMismatch(false);
  }

  function applyTerms(setupRaw: string, monthlyRaw: string) {
    setTermsMessage(null);
    const setup = setupRaw.trim() ? feeLabelFromInput(setupRaw) : null;
    const monthly = monthlyRaw.trim() ? feeLabelFromInput(monthlyRaw) : null;
    if (setupRaw.trim() && !setup) {
      setTermsMessage({ kind: "error", text: "Setup Fee: enter an amount, e.g. 200." });
      return;
    }
    if (monthlyRaw.trim() && !monthly) {
      setTermsMessage({ kind: "error", text: "Monthly Campaign Fee: enter an amount, e.g. 600." });
      return;
    }
    if (!setup && !monthly) {
      setTermsMessage({ kind: "error", text: "Enter at least one fee." });
      return;
    }
    const out = setServiceOrderFees(draft, { setup, monthly });
    const missing: string[] = [];
    if (setup && out.setupCount === 0) missing.push("Setup Fee");
    if (monthly && out.monthlyCount === 0) missing.push("Monthly Campaign Fee");
    if (missing.length > 0) {
      setTermsMessage({
        kind: "error",
        text: `Couldn't find the ${missing.join(" or ")} in the text. Change it with Edit Text.`,
      });
      return;
    }
    changeDraft(out.content);
    fillTermInputs(out.content);
    const parts = [
      setup ? `Setup Fee ${setup} (${out.setupCount} places)` : null,
      monthly ? `Monthly Campaign Fee ${monthly} (${out.monthlyCount} places)` : null,
    ].filter(Boolean);
    setTermsMessage({
      kind: "ok",
      text: `Updated in this client's copy: ${parts.join(", ")}. The template is unchanged.`,
    });
  }

  const activeSend = sends.find((send) => !send.archived_at) ?? null;
  const hasDraft = Boolean(draft.trim());
  // Test pilots have no invoice. Everyone else needs a hosted invoice link.
  const linkValid = testPilot
    ? true
    : isStripeInvoiceLink(paymentLink);
  const canReview = hasDraft && linkValid && !activeSend && pending === null;
  // Custom terms for this client (fees set with Update Terms, or the client's
  // own Service Order): a different fee from the Statement of Work is on
  // purpose, since the Service Order replaces it. Shown, not blocking.
  const customTerms =
    source === "client" ||
    (hasDraft &&
      (setupFeeOf(draft) !== templateFees.setup || monthlyFeeOf(draft) !== templateFees.monthly));
  const mismatches = preview ? previewMismatches(preview, testPilot, customTerms) : [];
  const canSend =
    canReview && preview !== null && (mismatches.length === 0 || overrideMismatch);
  const archivedCount = sends.filter((send) => send.archived_at).length;

  const status = hasDraft
    ? linkValid
      ? "Ready to send"
      : "Add invoice link"
    : activeSend
      ? sendStatus(activeSend)
      : "Not generated";

  const visibleSends = useMemo(
    () =>
      sends.filter((send) =>
        view === "archived" ? Boolean(send.archived_at) : !send.archived_at,
      ),
    [sends, view],
  );

  const tabClass = (active: boolean) =>
    `rounded-md px-md py-sm text-body-sm transition-colors duration-hover ${
      active
        ? "bg-primary text-white"
        : "border border-border bg-surface text-secondary hover:text-heading"
    }`;

  async function onGenerate() {
    setPending("generate");
    setError(null);
    setSuccess(null);

    try {
      const result = await generateServiceOrder(clientId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!result.content) {
        setError("Unable to generate.");
        return;
      }
      setDraft(result.content);
      setSource(result.source ?? "template");
      setPreview(null);
      fillTermInputs(result.content);
      setTemplateFees({ setup: setupFeeOf(result.content), monthly: monthlyFeeOf(result.content) });
      setTermsMessage(null);
      setEditingText(false);
      const from =
        result.source === "client"
          ? "Loaded this client's own Service Order (custom terms)."
          : "Generated from the Forms Service Order template.";
      setSuccess(
        testPilot
          ? `${from} Test pilot: no invoice is needed. Review, then push.`
          : `${from} Add the Stripe invoice link, review, then push.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to generate.");
    } finally {
      setPending(null);
    }
  }

  async function onReview() {
    setLinkTouched(true);
    if (!canReview) return;
    setPending("review");
    setError(null);
    setSuccess(null);
    setOverrideMismatch(false);
    try {
      const result = await previewServiceOrderSend(clientId, draft, paymentLink);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPreview(result.preview ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to build the preview.");
    } finally {
      setPending(null);
    }
  }

  // Push without opening the review: the same checks run first, and the
  // review opens only when the Service Order doesn't match the client.
  async function onPushDirect() {
    setLinkTouched(true);
    if (!canReview) return;
    if (!(await askConfirm(testPilot ? "Push the Service Order to the client portal?" : "Push the Service Order and Setup Fee invoice to the client portal and email the client?"))) return;
    setPending("send");
    setError(null);
    setSuccess(null);
    setOverrideMismatch(false);
    try {
      const checked = await previewServiceOrderSend(clientId, draft, paymentLink);
      if (!checked.ok) {
        setError(checked.error);
        setPending(null);
        return;
      }
      const found = checked.preview ? previewMismatches(checked.preview, testPilot, customTerms) : [];
      if (!checked.preview || found.length > 0) {
        setPreview(checked.preview ?? null);
        setError("Not pushed: the Service Order doesn't match the client record. Check the review below.");
        setPending(null);
        return;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to check the Service Order.");
      setPending(null);
      return;
    }
    setPending(null);
    await onSend(true);
  }

  async function onSend(checked: boolean = false) {
    setLinkTouched(true);
    if (checked !== true && !canSend) return;
    setPending("send");
    setError(null);
    setSuccess(null);

    try {
      const result = await sendServiceOrder(clientId, draft, paymentLink);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const pushed = testPilot
        ? "Service Order pushed to the client portal."
        : "Service Order and Setup Fee invoice pushed to the client portal.";
      if (result.clientEmail.ok) {
        setSuccess(`${pushed.slice(0, -1)}, and the client was emailed.`);
      } else {
        setSuccess(pushed);
        if (!testPilot) setError(`The client was not emailed. ${result.clientEmail.reason}`);
      }
      setDraft("");
      setEditingText(false);
      setTermsMessage(null);
      setPaymentLink("");
      setLinkTouched(false);
      setPreview(null);
      setSource(null);
      setView("active");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to send.");
    } finally {
      setPending(null);
    }
  }

  async function onArchive(send: ServiceOrderSend) {
    const message = send.signature
      ? "This Service Order is signed. Archiving voids it: the signature is removed from the client's portal and they will need to sign a new one. The stage and payment status are not changed. Continue?"
      : "Archive this Service Order? It will be removed from the client's portal so you can issue a new one.";
    if (!(await askConfirm(message))) return;

    setPending(send.id);
    setError(null);
    setSuccess(null);

    try {
      const result = await archiveServiceOrder(clientId, send.id);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSuccess(send.signature ? "Service Order voided." : "Archived.");
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to update that record.",
      );
    } finally {
      setPending(null);
    }
  }

  const showLinkError = linkTouched && hasDraft && !linkValid;

  const showReview = Boolean(preview && hasDraft && !activeSend);

  return (
    <section className="mt-lg">
      <FlowLayout
        left={
          <>
            <FlowPanel
              title="Service Order"
              tone="mine"
              actions={
                <InfoButton title="Service Order & Setup Fee">
                  <p>
                    {testPilot
                      ? "Generate from the Forms template and push. A test pilot has no Setup Fee invoice."
                      : `Generate (uses the client's own Service Order if it has one, else the Forms template), add the Stripe invoice link for the ${setupFeeLabel(draft)} Setup Fee, review, then push both to the client.`}{" "}
                    One active Service Order at a time; archive it to issue a new one.
                  </p>
                </InfoButton>
              }
            >
              <button
                type="button"
                onClick={onGenerate}
                disabled={pending !== null || Boolean(activeSend)}
                title={
                  activeSend
                    ? "Archive the current Service Order to generate a new one."
                    : undefined
                }
                className={primaryButton}
              >
                {pending === "generate" ? "Generating…" : "Generate Service Order"}
              </button>
              <p className="text-body-sm">
                <span className="text-muted">Status:</span> {status}
              </p>
              {activeSend ? (
                <p className="text-body-sm text-muted">
                  Sent {formatDateAtTime(activeSend.sent_at)}
                  {activeSend.signature
                    ? ` · Signed ${formatDateAtTime(activeSend.signature.signed_at)}`
                    : ""}
                </p>
              ) : null}
            </FlowPanel>

            {hasDraft && !activeSend ? (
              <FlowPanel
                title="Terms for This Client"
                actions={
                  <InfoButton title="Terms for This Client">
                    <p>
                      Change the fees for this client only. Update Terms rewrites them in the
                      Commercial Summary and in Sections 5.1 and 5.2 of this copy. The Forms
                      template stays as it is. Use Edit Text (next to the Service Order text) for
                      any other change.
                    </p>
                  </InfoButton>
                }
              >
                <div className="grid gap-sm sm:grid-cols-2">
                  <label className="block text-label uppercase tracking-label text-muted">
                    Setup Fee ($)
                    <input
                      type="text"
                      inputMode="decimal"
                      value={setupInput}
                      onChange={(event) => {
                        setSetupInput(event.target.value);
                        setTermsMessage(null);
                      }}
                      placeholder={(templateFees.setup ?? SETUP_FEE_LABEL).replace("$", "")}
                      className={`${inputClass} border-border`}
                    />
                  </label>
                  <label className="block text-label uppercase tracking-label text-muted">
                    Monthly Fee ($)
                    <input
                      type="text"
                      inputMode="decimal"
                      value={monthlyInput}
                      onChange={(event) => {
                        setMonthlyInput(event.target.value);
                        setTermsMessage(null);
                      }}
                      placeholder={(templateFees.monthly ?? "").replace("$", "")}
                      className={`${inputClass} border-border`}
                    />
                  </label>
                </div>
                {templateFees.setup || templateFees.monthly ? (
                  <p className="text-body-sm text-muted">
                    {source === "client" ? "Loaded with" : "Default"}: {templateFees.setup ?? "—"} setup ·{" "}
                    {templateFees.monthly ?? "—"} / month
                  </p>
                ) : null}
                <button
                  type="button"
                  onClick={() => applyTerms(setupInput, monthlyInput)}
                  disabled={pending !== null}
                  className={secondaryButton}
                >
                  Update Terms
                </button>
                {termsMessage ? (
                  <p
                    role={termsMessage.kind === "error" ? "alert" : undefined}
                    className={`text-body-sm ${termsMessage.kind === "error" ? "text-error" : "text-success"}`}
                  >
                    {termsMessage.text}
                  </p>
                ) : null}
              </FlowPanel>
            ) : null}

            <FlowPanel title="Setup Fee">
              {!testPilot && !activeSend ? (
                <div>
                  <label className="block text-label uppercase tracking-label text-muted">
                    Stripe invoice link
                    <input
                      type="url"
                      inputMode="url"
                      placeholder="https://invoice.stripe.com/i/…"
                      value={paymentLink}
                      onChange={(event) => {
                        setPaymentLink(event.target.value);
                        setPreview(null);
                        setError(null);
                      }}
                      onBlur={() => setLinkTouched(true)}
                      aria-invalid={showLinkError}
                      aria-describedby="payment-link-help"
                      className={`${inputClass} ${
                        showLinkError ? "border-error" : "border-border"
                      }`}
                    />
                    <span
                      id="payment-link-help"
                      className={`mt-xs block text-body-sm normal-case tracking-normal ${
                        showLinkError ? "text-error" : "text-muted"
                      }`}
                    >
                      {showLinkError
                        ? paymentLink.trim()
                          ? STRIPE_INVOICE_LINK_ERROR
                          : "Add the Stripe invoice link for the Setup Fee invoice."
                        : "Required. The client sees a Pay button that opens this link."}
                    </span>
                  </label>
                  <StripeInvoicePicker
                    clientId={clientId}
                    kind="setup_fee"
                    disabled={pending !== null}
                    onCreated={(url) => {
                      setPaymentLink(url);
                      setLinkTouched(true);
                    }}
                  />
                </div>
              ) : null}
              <p className="text-body-sm">
                <span className="text-muted">Setup Fee:</span>{" "}
                {paymentReceivedAt
                  ? `Received ${formatDate(paymentReceivedAt)}`
                  : activeSend
                    ? "Awaiting payment"
                    : "—"}
              </p>
            </FlowPanel>

            <FlowPanel tone="mine">
              <button
                type="button"
                onClick={onReview}
                disabled={!canReview}
                className={secondaryButton}
              >
                {pending === "review"
                  ? "Building Preview…"
                  : preview
                    ? "Refresh Preview"
                    : "Review What the Client Gets"}
              </button>
              <button
                type="button"
                onClick={() => void onPushDirect()}
                disabled={!canReview}
                className={primaryButton}
              >
                {pending === "send" ? "Pushing…" : "Push to Client"}
              </button>
              {showReview && preview ? (
                <ReviewControls
                  invoiceFeeFix={
                    !testPilot &&
                    preview.invoice.ok &&
                    feeCents(preview.invoice.amount) !== feeCents(preview.setupFee)
                      ? preview.invoice.amount
                      : null
                  }
                  onUseInvoiceFee={(amount) => applyTerms(amount, "")}
                  mismatches={mismatches}
                  overrideMismatch={overrideMismatch}
                  onOverride={setOverrideMismatch}
                  canSend={canSend}
                  pending={pending}
                  onSend={() => void onSend()}
                />
              ) : null}
              {error ? (
                <p role="alert" className="text-body-sm text-error">
                  {error}
                </p>
              ) : null}
              {success ? (
                <p className="text-body-sm text-success">{success}</p>
              ) : null}
              <ModalButton label="History" title="Send Log" size="lg">
{/* Archive and Restore are in this dialog: their result shows here too. */}
{error ? (
  <p role="alert" className="mb-md text-body-sm text-error">
    {error}
  </p>
) : null}
{success ? <p className="mb-md text-body-sm text-success">{success}</p> : null}
                <div className="flex flex-wrap items-end justify-between gap-md">
                  <p className="text-body-sm text-muted">
                    Archiving the active Service Order removes it from the portal.
                  </p>
                  <div className="flex gap-sm">
                    <button
                      type="button"
                      className={tabClass(view === "active")}
                      onClick={() => setView("active")}
                    >
                      Active
                    </button>
                    <button
                      type="button"
                      className={tabClass(view === "archived")}
                      onClick={() => setView("archived")}
                    >
                      Archived{archivedCount > 0 ? ` (${archivedCount})` : ""}
                    </button>
                  </div>
                </div>
                {visibleSends.length === 0 ? (
                  <p className="mt-md text-body-sm text-muted">
                    {view === "archived"
                      ? "No archived Service Orders."
                      : "No Service Order sent yet."}
                  </p>
                ) : (
                  <div className="mt-md overflow-x-auto">
                    <table className="w-full text-left text-body-sm">
                      <thead>
                        <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                          <th className="py-sm pr-md font-medium">Sent</th>
                          <th className="py-sm pr-md font-medium">Status</th>
                          <th className="py-sm font-medium">
                            <span className="sr-only">Action</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleSends.map((send) => (
                          <tr key={send.id} className="border-t border-border first:border-t-0">
                            <td className="py-md pr-md text-muted">
                              {formatDateAtTime(send.sent_at)}
                            </td>
                            <td className="py-md pr-md">{sendStatus(send)}</td>
                            <td className="py-md text-right">
                              {send.archived_at ? null : (
                                <button
                                  type="button"
                                  onClick={() => onArchive(send)}
                                  disabled={pending !== null}
                                  className={secondaryButton}
                                >
                                  {pending === send.id ? "Archiving…" : "Archive"}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </ModalButton>
            </FlowPanel>
          </>
        }
        right={
          <>
            {showReview && preview ? (
              <ReviewPanel
                preview={preview}
                draft={draft}
                paymentLink={paymentLink}
                testPilot={testPilot}
                source={source}
                customTerms={customTerms}
              />
            ) : null}

            {activeSend ? (
              <FlowPanel title="Where It Stands">
                <dl className="grid gap-x-lg gap-y-sm text-body-sm sm:grid-cols-[auto_1fr]">
                  <dt className="text-muted">Sent</dt>
                  <dd className="text-heading">{formatDateAtTime(activeSend.sent_at)}</dd>
                  <dt className="text-muted">Invoice Link</dt>
                  <dd className="min-w-0 break-all">
                    <a
                      href={activeSend.payment_link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary no-underline hover:text-primary-hover"
                    >
                      {activeSend.payment_link}
                    </a>
                  </dd>
                  {activeSend.signature ? (
                    <>
                      <dt className="text-muted">Signed By</dt>
                      <dd className="text-heading">
                        {activeSend.signature.signer_name},{" "}
                        {activeSend.signature.signer_title} ·{" "}
                        {activeSend.signature.company_name}
                      </dd>
                      <dt className="text-muted">Signer Email</dt>
                      <dd className="text-heading">
                        {activeSend.signature.signer_email}
                      </dd>
                      <dt className="text-muted">Signed At</dt>
                      <dd className="text-heading">
                        {formatDateAtTime(activeSend.signature.signed_at)}
                        {activeSend.signed_ip ? (
                          <span className="text-muted"> · IP {activeSend.signed_ip}</span>
                        ) : null}
                      </dd>
                    </>
                  ) : null}
                </dl>
              </FlowPanel>
            ) : null}

            {hasDraft ? (
              <FlowPanel
                title={
                  source === "client"
                    ? "Service Order Text — This Client's Custom Version"
                    : "Service Order Text — Template from Forms"
                }
                actions={
                  <button
                    type="button"
                    onClick={() => {
                      if (editingText) fillTermInputs(draft);
                      setEditingText((value) => !value);
                    }}
                    className="rounded-md border border-border bg-surface px-md py-xs text-body-sm text-secondary hover:text-heading"
                  >
                    {editingText ? "Done Editing" : "Edit Text"}
                  </button>
                }
              >
                {editingText ? (
                  <>
                    <p className="text-body-sm text-muted">
                      Edits apply to this client&apos;s copy only, not the Forms template. Markdown:
                      **bold**, ## headings, - lists. Leave [CLIENT_COMPANY_NAME] and [CLIENT_EMAIL]
                      as they are; they are filled in when the client signs.
                    </p>
                    <textarea
                      value={draft}
                      onChange={(event) => changeDraft(event.target.value)}
                      rows={32}
                      spellCheck
                      aria-label="Service Order text"
                      className="w-full rounded-md border border-border bg-background p-sm font-mono text-body-sm text-body outline-none focus:border-primary"
                    />
                  </>
                ) : (
                  <>
                    <p className="text-body-sm text-muted">
                      Client fields are filled in when they sign.
                    </p>
                    <MarkdownBody
                      content={mergeServiceOrder(draft, {})}
                      emptyLabel="Nothing generated yet."
                    />
                  </>
                )}
              </FlowPanel>
            ) : activeSend ? (
              <FlowPanel
                title={
                  activeSend.signature
                    ? "Service Order Text — Signed Copy"
                    : "Service Order Text — Sent to Client"
                }
              >
                <MarkdownBody
                  content={
                    activeSend.signed_content ??
                    mergeServiceOrder(activeSend.content, {})
                  }
                  emptyLabel="Nothing sent yet."
                />
              </FlowPanel>
            ) : (
              <FlowPanel title="Service Order Text">
                <p className="text-body-sm text-muted">Not generated yet.</p>
              </FlowPanel>
            )}
          </>
        }
      />
    </section>
  );
}

/** The monthly fee against the client's package (or their own fee in the Statement of Work). */
function monthlyProblem(preview: ServiceOrderPreview, customTerms: boolean) {
  return monthlyFeeProblem({
    orderFee: preview.monthlyFee,
    sowFee: preview.sowMonthlyFee,
    package: preview.package,
    customTerms,
  });
}

function previewMismatches(
  preview: ServiceOrderPreview,
  testPilot: boolean,
  customTerms: boolean,
) {
  const out: string[] = [];
  if (!preview.setupFee) out.push("The Service Order doesn't state a Setup Fee.");
  if (!customTerms && preview.sowSetupFee && preview.setupFee && preview.sowSetupFee !== preview.setupFee) {
    out.push(`Setup Fee is ${preview.setupFee} here but ${preview.sowSetupFee} in the Statement of Work.`);
  }
  const monthly = monthlyProblem(preview, customTerms);
  if (monthly) out.push(monthly);
  if (!testPilot && preview.invoice.ok) {
    if (feeCents(preview.invoice.amount) !== feeCents(preview.setupFee)) {
      out.push(`The Stripe invoice is for ${preview.invoice.amount}, not ${preview.setupFee ?? "the Setup Fee"}.`);
    }
    if (preview.invoice.status !== "open") {
      out.push(`The Stripe invoice status is "${preview.invoice.status}", not open.`);
    }
  }
  return out;
}

function ReviewControls({
  invoiceFeeFix,
  onUseInvoiceFee,
  mismatches,
  overrideMismatch,
  onOverride,
  canSend,
  pending,
  onSend,
}: {
  invoiceFeeFix: string | null;
  onUseInvoiceFee: (amount: string) => void;
  mismatches: string[];
  overrideMismatch: boolean;
  onOverride: (value: boolean) => void;
  canSend: boolean;
  pending: string | null;
  onSend: () => void;
}) {
  return (
    <>
      {mismatches.length > 0 ? (
        <div role="alert" className="rounded-card border border-error/40 p-md text-body-sm text-error">
          <ul className="list-disc pl-lg">
            {mismatches.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          {invoiceFeeFix ? (
            <button
              type="button"
              onClick={() => onUseInvoiceFee(invoiceFeeFix)}
              className="mt-sm rounded-md border border-border bg-surface px-md py-xs text-body-sm text-heading hover:text-primary"
            >
              Set the Setup Fee in the text to {invoiceFeeFix}
            </button>
          ) : null}
          <label className="mt-sm flex items-center gap-sm text-body">
            <input
              type="checkbox"
              checked={overrideMismatch}
              onChange={(e) => onOverride(e.target.checked)}
            />
            I&apos;ve checked this and want to push anyway
          </label>
        </div>
      ) : null}
      <button type="button" onClick={onSend} disabled={!canSend} className={primaryButton}>
        {pending === "send" ? "Pushing…" : "Push to Client Portal"}
      </button>
    </>
  );
}

function ReviewPanel({
  preview,
  draft,
  paymentLink,
  testPilot,
  source,
  customTerms,
}: {
  preview: ServiceOrderPreview;
  draft: string;
  paymentLink: string;
  testPilot: boolean;
  source: "client" | "template" | null;
  customTerms: boolean;
}) {
  const row = "grid gap-x-lg gap-y-xs sm:grid-cols-[12rem_1fr]";
  const ok = (good: boolean) => (good ? "text-success" : "text-error");
  const setupMatchesSow =
    customTerms || !preview.sowSetupFee || preview.sowSetupFee === preview.setupFee;
  // The package's fee replaced the one in the Statement of Work, as it should.
  const monthlyFromPackage =
    !customTerms &&
    preview.monthlyFee !== preview.sowMonthlyFee &&
    preview.monthlyFee === expectedMonthlyFee(preview.sowMonthlyFee, preview.package);
  const sowNote = (fee: string | null, sowFee: string | null) =>
    !sowFee
      ? ""
      : customTerms && fee && sowFee !== fee
        ? ` · SOW said ${sowFee}; this Service Order sets ${fee} (replaces the SOW)`
        : ` · SOW: ${sowFee}`;

  return (
    <FlowPanel title="Review Before Pushing">
      <p className="text-body-sm text-muted">
        This is exactly what goes to the client portal and inbox. Nothing has been sent yet.
        {source === "client" ? " Using this client's custom Service Order." : " Using the Forms template."}
      </p>

      <div className="space-y-sm text-body-sm">
        <div className={row}>
          <span className="text-muted">Setup Fee</span>
          <span className={ok(Boolean(preview.setupFee) && setupMatchesSow)}>
            {preview.setupFee ?? "not stated"}
            {sowNote(preview.setupFee, preview.sowSetupFee)}
          </span>
        </div>
        <div className={row}>
          <span className="text-muted">Monthly Campaign Fee</span>
          <span className={ok(!monthlyProblem(preview, customTerms))}>
            {preview.monthlyFee ?? "not stated"}
            {monthlyFromPackage
              ? ` · ${PACKAGE_LABELS[preview.package]} package; SOW said ${preview.sowMonthlyFee}`
              : sowNote(preview.monthlyFee, preview.sowMonthlyFee)}
          </span>
        </div>
        {!testPilot ? (
          <div className={row}>
            <span className="text-muted">Stripe invoice</span>
            <span className="min-w-0 break-all">
              {preview.invoice.ok ? (
                <span
                  className={ok(
                    feeCents(preview.invoice.amount) === feeCents(preview.setupFee) &&
                      preview.invoice.status === "open",
                  )}
                >
                  {preview.invoice.amount} · {preview.invoice.status}
                  {preview.invoice.number ? ` · ${preview.invoice.number}` : ""}
                  {preview.invoice.customerEmail ? ` · ${preview.invoice.customerEmail}` : ""}
                </span>
              ) : (
                <span className="text-error">
                  Couldn&apos;t verify the amount: {preview.invoice.reason} Open the link to check it.
                </span>
              )}{" "}
              <a
                href={paymentLink}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary no-underline hover:text-primary-hover"
              >
                Open invoice ↗
              </a>
            </span>
          </div>
        ) : null}
        <div className={row}>
          <span className="text-muted">Client sees</span>
          <span>Pay {setupFeeLabel(draft)} with Stripe</span>
        </div>
      </div>

      <div className="mt-lg rounded-card border border-border bg-surface p-md">
        <p className="text-label uppercase tracking-label text-muted">Email</p>
        {preview.email.ok ? (
          <div className="mt-sm text-body-sm">
            <p>
              <span className="text-muted">To:</span> {preview.email.to}
            </p>
            <p>
              <span className="text-muted">Subject:</span> {preview.email.subject}
            </p>
            <pre className="mt-sm whitespace-pre-wrap font-sans text-body">{preview.email.body}</pre>
          </div>
        ) : (
          <p className="mt-sm text-body-sm text-error">
            No email will be sent: {preview.email.reason}
          </p>
        )}
      </div>

      <div className="mt-lg rounded-card border border-border bg-surface p-md">
        <p className="mb-sm text-label uppercase tracking-label text-muted">
          Service Order, as the client will see it
        </p>
        <MarkdownBody content={mergeServiceOrder(draft, {})} emptyLabel="Nothing generated yet." />
      </div>
    </FlowPanel>
  );
}
