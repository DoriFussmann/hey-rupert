// A small, tolerant HTML reader for the LinkedIn lookup: enough structure to say which card, row or
// list item a link and a name share. Pure module, linear, never throws on broken HTML.

import { attribute, decodeEntities } from "../newsletter/fetch-page.ts";

export type HtmlNode = {
  /** Lower-case tag name; "#text" for a piece of text. */
  tag: string;
  /** The opening tag as written (attributes are read from it on demand). */
  raw: string;
  /** A "#text" node's own text, entities decoded and spaces squeezed. */
  text: string;
  parent: HtmlNode | null;
  children: HtmlNode[];
  /** Place in the page: every node inside this one has a `start` from `start` to `end`. */
  start: number;
  end: number;
};

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Their content is not page text. */
const OPAQUE = new Set(["script", "style", "noscript", "template", "textarea", "iframe"]);
/** An opening tag that ends the open one of the same kind, as browsers do. */
const CLOSES: Record<string, string[]> = { li: ["li"], p: ["p"], tr: ["tr", "td", "th"], td: ["td", "th"], th: ["td", "th"], dt: ["dt", "dd"], dd: ["dt", "dd"], option: ["option"] };
/** An implied end never reaches past these. */
const BOUNDARY = new Set(["ul", "ol", "table", "dl", "div", "section", "article", "main", "body", "select"]);
const MAX_DEPTH = 250;
const MAX_NODES = 120_000;
const MAX_TAG = 64_000;

/** Where the tag that opens at `from` ends: the first ">" outside quotes. -1 when it never does. */
function tagEnd(html: string, from: number): number {
  let quote = "";
  // A stray quote must not swallow the page.
  const limit = Math.min(html.length, from + 5_000);
  for (let i = from; i < limit; i += 1) {
    const c = html[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if ((c === '"' || c === "'") && /[=\s]/.test(html[i - 1] ?? "")) quote = c;
    else if (c === ">") return i;
  }
  return html.indexOf(">", from);
}

export function parseHtml(html: string): HtmlNode {
  let count = 0;
  const make = (tag: string, raw: string, parent: HtmlNode | null, text = ""): HtmlNode => {
    const node: HtmlNode = { tag, raw, text, parent, children: [], start: count, end: count };
    count += 1;
    parent?.children.push(node);
    return node;
  };
  const root = make("#root", "", null);
  const stack: HtmlNode[] = [root];
  const top = () => stack[stack.length - 1];
  const pop = () => {
    const node = stack.pop()!;
    node.end = count - 1;
  };
  // Letter by letter, so both texts keep the same length ("İ".toLowerCase() is longer).
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  /** Kinds of element with no closing tag further on: looked for once, not at every opening tag. */
  const neverClosed = new Set<string>();
  let i = 0;
  const addText = (piece: string) => {
    const text = decodeEntities(piece).replace(/[\s\u00a0\u200b]+/g, " ").trim();
    if (text) make("#text", "", top(), text);
  };
  while (i < html.length && count < MAX_NODES) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      addText(html.slice(i));
      break;
    }
    if (lt > i) addText(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    const name = /^<(\/?)([a-z][a-z0-9:-]*)/i.exec(html.slice(lt, lt + 60));
    if (!name) {
      // "<!doctype", or a "<" in the text.
      const end = html[lt + 1] === "!" || html[lt + 1] === "?" ? html.indexOf(">", lt) : lt;
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    const gt = tagEnd(html, lt + name[0].length);
    if (gt === -1) break;
    const tag = name[2].toLowerCase();
    i = gt + 1;
    if (name[1]) {
      let at = stack.length - 1;
      while (at > 0 && stack[at].tag !== tag) at -= 1;
      if (at > 0) while (stack.length > at) pop();
      continue;
    }
    // An attribute can be megabytes long and is read more than once: a tag's start is enough.
    const raw = html.slice(lt, Math.min(gt + 1, lt + MAX_TAG));
    if (OPAQUE.has(tag)) {
      const close = neverClosed.has(tag) ? -1 : lower.indexOf(`</${tag}`, i);
      if (close === -1) {
        neverClosed.add(tag); // read on, rather than lose the page
        continue;
      }
      const end = html.indexOf(">", close);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    const closes = CLOSES[tag];
    if (closes) {
      let at = stack.length - 1;
      while (at > 0 && !closes.includes(stack[at].tag) && !BOUNDARY.has(stack[at].tag)) at -= 1;
      if (at > 0 && closes.includes(stack[at].tag)) {
        while (tag === "tr" && at > 0 && stack[at].tag !== "tr" && closes.includes(stack[at - 1].tag)) at -= 1;
        while (stack.length > at) pop();
      }
    }
    const node = make(tag, raw, top());
    // "/>" closes only what is inside a drawing (svg); on an HTML tag browsers ignore it.
    if (VOID.has(tag) || (raw.endsWith("/>") && stack.some((n) => n.tag === "svg"))) continue;
    if (stack.length < MAX_DEPTH) stack.push(node);
  }
  while (stack.length) pop();
  return root;
}

/** An attribute's value, decoded; "" when absent. Unquoted values are read too. */
export function attr(node: HtmlNode, name: string): string {
  if (!node.raw) return "";
  const quoted = attribute(node.raw, name);
  if (quoted) return decodeEntities(quoted).trim();
  const bare = new RegExp(`\\s${name}\\s*=\\s*([^\\s"'>]+)`, "i").exec(node.raw);
  return bare ? decodeEntities(bare[1]).trim() : "";
}

/** Every node, in page order. */
export function allNodes(root: HtmlNode): HtmlNode[] {
  const out: HtmlNode[] = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]);
  }
  return out;
}

/** The text inside a node, pieces joined by a space. */
export function textOf(node: HtmlNode): string {
  return allNodes(node).filter((n) => n.tag === "#text").map((n) => n.text).join(" ");
}

export const contains = (outer: HtmlNode, inner: HtmlNode) => inner.start >= outer.start && inner.start <= outer.end;

/** Same tag and same classes: the cards of a grid, the names on them. */
export function signature(node: HtmlNode): string {
  let known = signatures.get(node);
  if (known === undefined) {
    known = `${node.tag}.${attr(node, "class").slice(0, 2000).split(/\s+/).filter(Boolean).sort().join(".")}`;
    signatures.set(node, known);
  }
  return known;
}
const signatures = new WeakMap<HtmlNode, string>();
