// An email body in the HTML Instantly's sequence editor keeps: one <div> per line, an empty line as
// <div><br /></div>, real lists (<ul>/<ol> with <li>), bold, italic, underline and links. Pure module,
// safe on the server and in the browser (no DOM): it reads whatever a browser editor, Instantly or a
// paste produced and writes ONE form of it (the canonical form), so that
//   - the portal stores and sends exactly what its editor shows,
//   - two bodies are "identical" exactly when their canonical forms are equal (attributes Instantly
//     adds, like dir="ltr", <b> for <strong>, or a <div> inside an <li>, don't count as a difference).

export type Inline = { text: string; bold?: boolean; italic?: boolean; underline?: boolean; href?: string };
export type Block =
  | { type: "line"; inlines: Inline[]; /** Came from a <p> (which has its own spacing in mail clients). */ p?: boolean }
  | { type: "list"; ordered: boolean; items: Inline[][] };

const ENTITIES: Record<string, string> = {
  nbsp: "\u00a0", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", sbquo: "‚", bdquo: "„",
  hellip: "…", mdash: "—", ndash: "–", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", deg: "°", plusmn: "±", times: "×", divide: "÷",
  pound: "£", euro: "€", yen: "¥", cent: "¢", sect: "§", para: "¶", laquo: "«", raquo: "»", iexcl: "¡", iquest: "¿", frac12: "½", frac14: "¼", frac34: "¾",
  larr: "←", rarr: "→", uarr: "↑", darr: "↓", prime: "′", Prime: "″", micro: "µ", shy: "", zwnj: "", zwj: "", ensp: " ", emsp: " ", thinsp: " ",
  agrave: "à", aacute: "á", acirc: "â", atilde: "ã", auml: "ä", aring: "å", aelig: "æ", ccedil: "ç", egrave: "è", eacute: "é", ecirc: "ê", euml: "ë",
  igrave: "ì", iacute: "í", icirc: "î", iuml: "ï", ntilde: "ñ", ograve: "ò", oacute: "ó", ocirc: "ô", otilde: "õ", ouml: "ö", oslash: "ø",
  ugrave: "ù", uacute: "ú", ucirc: "û", uuml: "ü", yacute: "ý", yuml: "ÿ", szlig: "ß",
  Agrave: "À", Aacute: "Á", Acirc: "Â", Atilde: "Ã", Auml: "Ä", Aring: "Å", AElig: "Æ", Ccedil: "Ç", Egrave: "È", Eacute: "É", Ecirc: "Ê", Euml: "Ë",
  Igrave: "Ì", Iacute: "Í", Icirc: "Î", Iuml: "Ï", Ntilde: "Ñ", Ograve: "Ò", Oacute: "Ó", Ocirc: "Ô", Otilde: "Õ", Ouml: "Ö", Oslash: "Ø",
  Ugrave: "Ù", Uacute: "Ú", Ucirc: "Û", Uuml: "Ü", Yacute: "Ý",
};

/** One pass: "&#38;lt;" is the text "&lt;", not "<". */
function decode(text: string) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/gi, (match, hex?: string, dec?: string, name?: string) => {
    if (hex) return safeCodePoint(parseInt(hex, 16), match);
    if (dec) return safeCodePoint(Number(dec), match);
    return ENTITIES[name!] ?? ENTITIES[name!.toLowerCase()] ?? match;
  });
}
function safeCodePoint(n: number, fallback: string) {
  return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : fallback;
}

const escapeText = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (value: string) => escapeText(value).replace(/"/g, "&quot;");

const BLOCK = new Set(["div", "p", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table", "tbody", "thead", "tr", "td", "th", "section", "article", "pre", "hr", "header", "footer"]);
const DROPPED = new Set(["script", "style", "head", "title", "iframe", "object", "embed", "template", "noscript"]);
const VOID = new Set(["br", "hr", "img", "input", "meta", "link"]);

/** Whether a body is HTML (has a tag) rather than plain text. */
export const isEmailHtml = (body: string) => /<[a-z!/]/i.test(body);

/** A link a body may keep: http(s) or mailto. Anything else (javascript:, data:) is dropped. */
function safeHref(raw: string | undefined) {
  const url = decode(raw ?? "").trim();
  return /^(?:https?:\/\/|mailto:)/i.test(url) ? url.slice(0, 2000) : "";
}

function attr(attrs: string, name: string) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : undefined;
}

type Marks = { bold?: boolean; italic?: boolean; underline?: boolean; href?: string };

function marksOf(tag: string, attrs: string): Marks {
  const marks: Marks = {};
  if (tag === "b" || tag === "strong") marks.bold = true;
  if (tag === "i" || tag === "em") marks.italic = true;
  if (tag === "u") marks.underline = true;
  if (tag === "a") {
    const href = safeHref(attr(attrs, "href"));
    if (href) marks.href = href;
  }
  const style = attr(attrs, "style");
  if (style) {
    if (/font-weight\s*:\s*(?:bold|bolder|[6-9]00)/i.test(style)) marks.bold = true;
    // Google Docs wraps a whole paste in <b style="font-weight:normal">.
    else if (/font-weight\s*:\s*(?:normal|[1-5]00)/i.test(style)) delete marks.bold;
    if (/font-style\s*:\s*italic/i.test(style)) marks.italic = true;
    if (/text-decoration[^;]*:\s*[^;]*underline/i.test(style) && tag !== "a") marks.underline = true;
  }
  return marks;
}

/** Joins neighbours with the same marks, collapses spaces as HTML does, trims the line's ends. Writing its result again changes nothing. */
function tidyLine(inlines: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const piece of inlines) {
    let text = piece.text.replace(/[\s\u00a0]+/g, " ");
    const last = out[out.length - 1];
    if (last ? last.text.endsWith(" ") : true) text = text.replace(/^ /, "");
    if (!text) continue;
    const same = last && Boolean(last.bold) === Boolean(piece.bold) && Boolean(last.italic) === Boolean(piece.italic) && Boolean(last.underline) === Boolean(piece.underline) && (last.href ?? "") === (piece.href ?? "");
    if (same) last.text += text;
    else out.push({ ...piece, text });
  }
  while (out.length) {
    const last = out[out.length - 1];
    last.text = last.text.replace(/ +$/, "");
    if (last.text) break;
    out.pop();
  }
  return out;
}

function linesOfText(text: string): Block[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => ({ type: "line" as const, inlines: tidyLine([{ text: line }]) }));
}

/** No empty lines before the first text or after the last. */
function trimBlocks(blocks: Block[]) {
  const empty = (b: Block | undefined) => Boolean(b) && b!.type === "line" && b!.inlines.length === 0;
  let from = 0;
  let to = blocks.length;
  while (from < to && empty(blocks[from])) from += 1;
  while (to > from && empty(blocks[to - 1])) to -= 1;
  return blocks.slice(from, to);
}

/** Reads a body (HTML from an editor, from Instantly or a paste; or plain text) as lines and lists. */
export function parseEmailHtml(body: string): Block[] {
  return readEmailHtml(body).blocks;
}

/**
 * What the canonical form cannot keep of a body, named ("an image", "a heading"…); empty when it
 * keeps everything. A body with a loss is never "identical" to another: what was dropped could be
 * the difference.
 */
export function emailHtmlLoss(body: string): string[] {
  return readEmailHtml(body).lossy;
}

const KEPT_INLINE = new Set(["b", "strong", "i", "em", "u", "a", "span", "font", "html", "body", "meta", "head", "title", "tbody", "wbr"]);
const LOSSY_BLOCK: Record<string, string> = { h1: "a heading", h2: "a heading", h3: "a heading", h4: "a heading", h5: "a heading", h6: "a heading", blockquote: "a quote block", table: "a table", pre: "preformatted text", hr: "a rule" };

function readEmailHtml(body: string): { blocks: Block[]; lossy: string[] } {
  if (!isEmailHtml(body)) return { blocks: trimBlocks(linesOfText(decode(body).replace(/\u00a0/g, " "))), lossy: [] };
  const lossy = new Set<string>();
  let liLines = 0;
  const blocks: Block[] = [];
  let cur: Inline[] = [];
  let pendingBr = false;
  let list: Extract<Block, { type: "list" }> | null = null;
  let listDepth = 0;
  let dropUntil: string | null = null;
  const blockStack: string[] = [];
  const inlineStack: { tag: string; marks: Marks }[] = [];

  const hasContent = () => cur.some((piece) => /[^\s\u00a0]/.test(piece.text));
  // A block holding only a non-breaking space is a blank line in a mail client.
  const hasNbsp = () => cur.some((piece) => piece.text.includes("\u00a0"));
  const pushLine = (inlines: Inline[]) => {
    if (inlines.some((piece) => /[\s\u00a0]\u00a0|\u00a0[\s\u00a0]/.test(piece.text))) lossy.add("several spaces in a row");
    const line = tidyLine(inlines);
    if (listDepth > 0 && list) {
      if (line.length) {
        list.items.push(line);
        liLines += 1;
        if (liLines > 1) lossy.add("a list item with several lines");
      }
      return;
    }
    blocks.push({ type: "line", inlines: line, ...(line.length && blockStack[blockStack.length - 1] === "p" ? { p: true } : {}) });
  };
  const boundary = () => {
    if (hasContent()) pushLine(cur);
    else if (pendingBr || hasNbsp()) pushLine([]);
    cur = [];
    pendingBr = false;
  };
  const marksNow = (): Marks => {
    const m: Marks = {};
    for (const entry of inlineStack) {
      if (entry.marks.bold) m.bold = true;
      if (entry.marks.italic) m.italic = true;
      if (entry.marks.underline) m.underline = true;
      if (entry.marks.href) m.href = entry.marks.href;
    }
    return m;
  };

  const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)|(<)/g;
  for (const m of Array.from(body.matchAll(TOKEN))) {
    const [whole, closing, rawTag, attrs = "", text, stray] = m;
    if (rawTag === undefined) {
      if (dropUntil || whole.startsWith("<!--")) continue;
      const value = decode(text ?? stray ?? "");
      if (pendingBr && /[^\s\u00a0]/.test(value)) {
        pushLine(cur);
        cur = [];
        pendingBr = false;
      }
      cur.push({ text: value.replace(/[\t\n\r]+/g, " "), ...marksNow() });
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (dropUntil) {
      if (closing && tag === dropUntil) dropUntil = null;
      continue;
    }
    if (DROPPED.has(tag)) {
      if (tag !== "head" && tag !== "title" && tag !== "noscript") lossy.add(tag === "style" ? "its own styles" : "embedded content");
      if (!closing && !/\/\s*$/.test(attrs)) dropUntil = tag;
      continue;
    }
    if (!closing) {
      // Anything that changes the look and has no place in the canonical form.
      if (LOSSY_BLOCK[tag]) lossy.add(LOSSY_BLOCK[tag]);
      else if (tag === "img") lossy.add("an image");
      else if (!BLOCK.has(tag) && !KEPT_INLINE.has(tag) && tag !== "br") lossy.add(`<${tag}>`);
      const style = attr(attrs, "style");
      if (style && style.split(";").some((d) => d.trim() && !/^(?:font-weight|font-style|text-decoration(?:-line)?)\s*:/i.test(d.trim()))) lossy.add("styling (colour, size or alignment)");
      if (/(?:^|\s)(?:align|color|bgcolor|size|face|start|type)\s*=/i.test(attrs)) lossy.add("styling (colour, size or alignment)");
      if (tag === "a" && attr(attrs, "href") !== undefined && !safeHref(attr(attrs, "href"))) lossy.add("a link with an address that isn't a web address");
      if ((tag === "ul" || tag === "ol") && listDepth > 0) lossy.add("a list inside a list");
      if (tag === "li") liLines = 0;
    }
    if (tag === "br") {
      if (pendingBr) {
        pushLine(cur);
        cur = [];
      }
      pendingBr = true;
      continue;
    }
    if (BLOCK.has(tag)) {
      boundary();
      if (tag === "ul" || tag === "ol") {
        if (!closing) {
          if (listDepth === 0) {
            list = { type: "list", ordered: tag === "ol", items: [] };
            blocks.push(list);
          }
          listDepth += 1;
        } else if (listDepth > 0) {
          listDepth -= 1;
          if (listDepth === 0) {
            if (list && list.items.length === 0) blocks.splice(blocks.indexOf(list), 1);
            list = null;
          }
        }
      }
      if (VOID.has(tag)) continue;
      if (!closing) blockStack.push(tag);
      else {
        const at = blockStack.lastIndexOf(tag);
        if (at >= 0) blockStack.length = at;
      }
      continue;
    }
    if (VOID.has(tag)) continue;
    if (!closing) {
      if (!/\/\s*$/.test(attrs)) inlineStack.push({ tag, marks: marksOf(tag, attrs) });
    } else {
      for (let i = inlineStack.length - 1; i >= 0; i -= 1) {
        if (inlineStack[i].tag === tag) {
          inlineStack.splice(i, 1);
          break;
        }
      }
    }
  }
  boundary();
  if (list && list.items.length === 0) blocks.splice(blocks.indexOf(list), 1);
  return { blocks: trimBlocks(blocks), lossy: Array.from(lossy) };
}

function inlineHtml(inlines: Inline[]) {
  return inlines
    .map((piece) => {
      let html = escapeText(piece.text);
      if (piece.underline) html = `<u>${html}</u>`;
      if (piece.italic) html = `<em>${html}</em>`;
      if (piece.bold) html = `<strong>${html}</strong>`;
      if (piece.href) html = `<a href="${escapeAttr(piece.href)}">${html}</a>`;
      return html;
    })
    .join("");
}

/** The one written form of a body: <div> lines, <div><br /></div> for an empty one, <ul>/<ol> lists. */
export function blocksToHtml(blocks: Block[], options: { keepP?: boolean } = {}) {
  return blocks
    .map((block) => {
      if (block.type === "list") {
        const tag = block.ordered ? "ol" : "ul";
        return `<${tag}>${block.items.map((item) => `<li>${inlineHtml(item)}</li>`).join("")}</${tag}>`;
      }
      if (block.inlines.length === 0) return "<div><br /></div>";
      const tag = options.keepP && block.p ? "p" : "div";
      return `<${tag}>${inlineHtml(block.inlines)}</${tag}>`;
    })
    .join("");
}

/** Any body (HTML or plain text) in the canonical form the portal stores and sends. Empty when it has no text. */
export function canonicalEmailHtml(body: string) {
  return blocksToHtml(parseEmailHtml(body));
}

/**
 * The form two bodies are compared in: the canonical form, <p> kept apart from <div> (they are spaced
 * differently in a mail client). Equal strings = the same email, formatting and spacing included.
 */
export function comparableEmailHtml(body: string) {
  return blocksToHtml(parseEmailHtml(body), { keepP: true });
}

/**
 * A paste (from Instantly, Gmail, Docs, Word) in the canonical form. A <p> is spaced from the next
 * one in the place it came from, so an empty line is put between two paragraphs that had none.
 */
export function pastedEmailHtml(html: string) {
  return blocksToHtml(spacedParagraphs(parseEmailHtml(html)));
}

/** Blocks with an empty line after each <p> that has none: the spacing a <p> has by itself. */
export function spacedParagraphs(blocks: Block[]): Block[] {
  const out: Block[] = [];
  blocks.forEach((block, i) => {
    out.push(block);
    const next = blocks[i + 1];
    if (block.type === "line" && block.p && next && !(next.type === "line" && next.inlines.length === 0)) out.push({ type: "line", inlines: [] });
  });
  return out.map((block) => (block.type === "line" && block.p ? { type: "line", inlines: block.inlines } : block));
}

/** The body as plain text: a line per line, a list item as "• item" (or "1. item"). */
export function blocksToText(blocks: Block[]) {
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.type === "line") lines.push(block.inlines.map((piece) => piece.text).join(""));
    else block.items.forEach((item, i) => lines.push(`${block.ordered ? `${i + 1}.` : "•"} ${item.map((piece) => piece.text).join("")}`));
  }
  return lines.join("\n");
}

export function emailHtmlToText(body: string) {
  return blocksToText(parseEmailHtml(body));
}

/** Plain text (a footer, or copy written before the formatted editor) as canonical HTML lines: never read as HTML, nothing decoded. */
export function textLinesHtml(text: string) {
  return blocksToHtml(trimBlocks(linesOfText(text)));
}

/** A body with a footer under it, one empty line between, as the plain-text copy always had it. */
export function withFooterHtml(html: string, footer: string) {
  const foot = footer.trim();
  if (!foot) return html;
  return `${html}<div><br /></div>${textLinesHtml(foot)}`;
}

/**
 * A canonical body with its {{fields}} filled in. A value is escaped; `mark` wraps a filled value in
 * <mark> and a field with no value in <mark data-missing>, for a preview. Fields are only ever in
 * text (the canonical form has no attribute but a link's href).
 */
export function fillEmailHtml(html: string, values: Record<string, string | null | undefined>, options: { mark?: boolean; missing?: (field: string) => string } = {}) {
  const FIELD = /\{\{\s*([^{}<>]*?)\s*\}\}/g;
  // Text and tags apart: a field inside a tag (a link's address) is filled without a <mark>, quotes escaped.
  return html
    .split(/(<[^>]*>)/)
    .map((part) => {
      if (part.startsWith("<")) return part.replace(FIELD, (whole, field: string) => ((values[field] ?? "").trim() ? escapeAttr((values[field] ?? "").trim()) : whole));
      return part.replace(FIELD, (whole, field: string) => {
        const value = (values[field] ?? "").trim();
        if (value) return options.mark ? `<mark>${escapeText(value)}</mark>` : escapeText(value);
        if (!options.mark) return whole;
        return `<mark data-missing="">${escapeText(options.missing?.(field) ?? whole)}</mark>`;
      });
    })
    .join("");
}

/** A canonical body with each {{field}} in its text wrapped in <mark>, to show the fields in colour. */
export function markEmailFields(html: string) {
  return html
    .split(/(<[^>]*>)/)
    .map((part) => (part.startsWith("<") ? part : part.replace(/\{\{\s*[^{}<>]*?\s*\}\}/g, (field) => `<mark>${field}</mark>`)))
    .join("");
}

/** Instantly's own variables back to Rupert's fields (the reverse of group-campaign.ts toInstantlyVariables). */
const FROM_INSTANTLY: Record<string, string> = { firstName: "first_name", companyName: "fund_name" };
export function fromInstantlyVariables(text: string) {
  return text.replace(/\{\{\s*([A-Za-z_]+)\s*\}\}/g, (match, field: string) => (FROM_INSTANTLY[field] ? `{{${FROM_INSTANTLY[field]}}}` : match));
}
