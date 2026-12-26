// Reads one page of a fund's website for the LinkedIn lookup. The address checks are the
// newsletter reader's (lib/newsletter/fetch-page.ts): http(s) only, no local or private address by
// name or number, checked again on the address actually connected to and on every redirect.
// No cookies, no login, no retry when a site turns us away.

import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import { MAX_REDIRECTS, charsetOf, checkUrl, contentKind, guardedLookup, readCapped, redirectTarget } from "../newsletter/fetch-page.ts";
import type { Fetched } from "./lookup.ts";

const TIMEOUT_MS = 10_000;
/** Team pages of site builders run to a megabyte or more. */
const MAX_BYTES = 2_000_000;
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

function request(url: URL, signal: AbortSignal): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "GET",
        lookup: guardedLookup() as never,
        signal,
        agent: false,
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", "Accept-Language": "en", "Accept-Encoding": "gzip, deflate, br" },
      },
      resolve,
    );
    req.on("error", reject);
    req.end();
  });
}

/** The body, decompressed; the size cap applies to what comes out. */
function bodyOf(res: http.IncomingMessage): Readable {
  const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
  const decoder = /gzip/.test(encoding) ? zlib.createGunzip() : encoding === "deflate" ? zlib.createInflate() : encoding === "br" ? zlib.createBrotliDecompress() : null;
  if (!decoder) return res;
  // pipe() doesn't pass on a cut-off response: without these the reader would wait for ever.
  res.on("error", (err) => decoder.destroy(err));
  res.on("close", () => {
    if (!res.complete && !decoder.destroyed) decoder.destroy(new Error("The response ended early."));
  });
  return res.pipe(decoder);
}

function reasonOf(err: unknown, timedOut: boolean) {
  const code = (err as NodeJS.ErrnoException)?.code ?? "";
  if (timedOut) return "The site took too long to answer.";
  if (code === "ENOTPUBLIC") return "That address is not a public website.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "The site's name could not be found.";
  return "The site could not be reached.";
}

/** Never throws. */
export async function fetchSitePage(raw: string): Promise<Fetched> {
  const first = checkUrl(raw);
  if (!first.ok) return first;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  try {
    let at = first.url;
    for (let hop = 0; ; hop += 1) {
      const res = await request(at, controller.signal);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.destroy();
        if (hop >= MAX_REDIRECTS) return { ok: false, reason: "The site redirects too many times." };
        const next = redirectTarget(at, res.headers.location);
        if (!next.ok) return next;
        at = next.url;
        continue;
      }
      if (status < 200 || status >= 300) {
        res.destroy();
        return { ok: false, reason: status === 404 ? "The page was not found." : [401, 403, 429].includes(status) ? `The site turned the reader away (${status}).` : `The site answered with an error (${status}).` };
      }
      if (contentKind(res.headers["content-type"]) !== "html") {
        res.destroy();
        return { ok: false, reason: "That address is not a web page." };
      }
      const body = bodyOf(res);
      const stop = () => body.destroy(new Error("The request was stopped."));
      if (controller.signal.aborted) stop();
      else controller.signal.addEventListener("abort", stop, { once: true });
      const { data } = await readCapped(body, MAX_BYTES).finally(() => {
        controller.signal.removeEventListener("abort", stop);
        res.destroy();
      });
      // A read cut off by the clock can end quietly: half a page must not pass for a page without the person.
      if (timedOut) return { ok: false, reason: reasonOf(null, true) };
      let html: string;
      try {
        html = new TextDecoder(charsetOf(res.headers["content-type"])).decode(data);
      } catch {
        html = new TextDecoder("utf-8").decode(data);
      }
      return { ok: true, html, finalUrl: at.toString() };
    }
  } catch (err) {
    return { ok: false, reason: reasonOf(err, timedOut) };
  } finally {
    clearTimeout(timer);
  }
}
