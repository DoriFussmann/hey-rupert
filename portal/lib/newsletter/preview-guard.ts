// Guards for drawing the draft's Markdown in the admin (the draft editor's
// Preview and "As on the Site", and step 4's preview). The markdown renderer
// can take minutes or overflow the stack on pathological text (thousands of
// ">" or of "*a**b"), so the text is capped at the saved limit and refused,
// with a plain message, before it reaches the renderer. Pure and linear, so a
// test holds the rules.
import { LIMITS } from "./write.ts";

/** The most characters a preview draws: the body's saved limit. */
export const PREVIEW_MAX_CHARS = LIMITS.body_md;
/** More ">" than this at the start of a line is refused. */
export const MAX_QUOTE_DEPTH = 20;
/** More emphasis markers ("*" or "_") than this in one paragraph is refused. */
export const MAX_EMPHASIS_RUN = 2000;

export const TOO_NESTED = "This text is too deeply nested to preview.";
export const PREVIEW_FAILED = "The preview could not be drawn. Your text is unchanged.";

/** The text the preview may draw, or `refused` with the message to show instead. One pass over the text. */
export function previewText(raw: string): { ok: true; text: string; cut: boolean } | { ok: false; message: string } {
  const text = raw.length > PREVIEW_MAX_CHARS ? raw.slice(0, PREVIEW_MAX_CHARS) : raw;
  let lineStart = true;
  let depth = 0;
  let markers = 0;
  let blankLine = true;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "\n") {
      // A blank line ends the paragraph.
      if (blankLine) markers = 0;
      lineStart = true;
      blankLine = true;
      depth = 0;
      continue;
    }
    if (c !== " " && c !== "\t" && c !== "\r") blankLine = false;
    if (lineStart) {
      if (c === ">") {
        depth += 1;
        if (depth > MAX_QUOTE_DEPTH) return { ok: false, message: TOO_NESTED };
      } else if (c !== " " && c !== "\t") lineStart = false;
    }
    if (c === "*" || c === "_") {
      markers += 1;
      if (markers > MAX_EMPHASIS_RUN) return { ok: false, message: TOO_NESTED };
    }
  }
  return { ok: true, text, cut: text.length < raw.length };
}
