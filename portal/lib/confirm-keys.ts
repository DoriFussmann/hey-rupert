// What a key or click does in the in-page confirm dialog (components/confirm-dialog.ts).
// Pure, so a test holds the rules. A cautious dialog (the final send and schedule
// confirmations) starts with Cancel focused, ignores Enter, Space and clicks on the
// confirm button for its first CAUTIOUS_DELAY_MS (measured with performance.now(),
// which a clock change cannot move), ignores auto-repeated Enter key presses
// altogether, and takes a bare Enter as yes only while the confirm button itself
// has focus.

export const CAUTIOUS_DELAY_MS = 800;

export type DialogFocus = "ok" | "cancel" | "other";
/** yes / no answer the dialog; ignore swallows the key; focus-next moves focus between the two buttons; pass lets the browser handle it. */
export type KeyAction = "yes" | "no" | "ignore" | "focus-next" | "pass";

export function confirmKeyAction(input: { key: string; cautious: boolean; elapsedMs: number; focus: DialogFocus; repeat?: boolean }): KeyAction {
  const { key, cautious, elapsedMs, focus } = input;
  if (key === "Escape") return "no";
  if (key === "Tab") return "focus-next";
  const early = cautious && elapsedMs < CAUTIOUS_DELAY_MS;
  if (key === "Enter") {
    if (!cautious) return focus === "cancel" ? "no" : "yes";
    // A held key's auto-repeat never answers a cautious dialog, however long it is held.
    if (early || input.repeat) return "ignore";
    return focus === "ok" ? "yes" : focus === "cancel" ? "no" : "ignore";
  }
  if (key === " " || key === "Spacebar") return early ? "ignore" : "pass";
  return "pass";
}

/** Whether a click on the confirm button counts. */
export function confirmClickCounts(cautious: boolean, elapsedMs: number): boolean {
  return !cautious || elapsedMs >= CAUTIOUS_DELAY_MS;
}

/** The button focused when the dialog opens. */
export function initialFocus(cautious: boolean): "ok" | "cancel" {
  return cautious ? "cancel" : "ok";
}
