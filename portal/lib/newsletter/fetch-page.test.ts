import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { test } from "node:test";
import zlib from "node:zlib";
import {
  blockedAddress,
  checkUrl,
  contentKind,
  decodeEntities,
  fetchPublic,
  guardedLookup,
  htmlToText,
  mainRegion,
  pageFromBody,
  pageTitle,
  parseFeedItems,
  parseIPv6,
  readCapped,
  readPage,
  redirectTarget,
} from "./fetch-page.ts";

test("blockedAddress: private, loopback, link-local, CGNAT and metadata IPv4", () => {
  for (const ip of ["0.0.0.0", "10.1.2.3", "127.0.0.1", "127.255.0.9", "100.64.0.1", "100.127.255.255", "169.254.169.254", "172.16.0.1", "172.31.9.9", "192.168.1.1", "192.0.0.8", "192.0.2.5", "198.18.0.1", "198.51.100.4", "203.0.113.9", "224.0.0.1", "255.255.255.255", "240.0.0.1"]) {
    assert.equal(blockedAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "93.184.216.34", "192.0.1.1"]) {
    assert.equal(blockedAddress(ip), false, ip);
  }
});

test("blockedAddress: IPv6 ranges, including IPv4-mapped forms", () => {
  for (const ip of ["::", "::1", "[::1]", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:a9fe:a9fe", "::ffff:10.0.0.1", "::127.0.0.1", "fc00::1", "fd00:ec2::254", "fe80::1", "fe80::1%eth0", "fec0::1", "ff02::1", "64:ff9b::7f00:1", "2001:db8::1", "2001:0:4136:e378::1", "2002:7f00:1::1", "100::1"]) {
    assert.equal(blockedAddress(ip), true, ip);
  }
  for (const ip of ["2606:4700:4700::1111", "2a00:1450:4001:80e::200e", "::ffff:8.8.8.8", "2002:808:808::1"]) {
    assert.equal(blockedAddress(ip), false, ip);
  }
  assert.deepEqual(parseIPv6("::ffff:1.2.3.4"), [0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
  assert.deepEqual(parseIPv6("1:2:3:4:5:6:7:8"), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(parseIPv6("1::2::3"), null);
  assert.equal(parseIPv6("12345::"), null);
  assert.equal(parseIPv6("1:2:3:4:5:6:7:8:9"), null);
});

test("blockedAddress: anything that is not an address is blocked", () => {
  for (const ip of ["", "localhost", "example.com", "1.2.3", "999.1.1.1", "01.2.3.4x"]) assert.equal(blockedAddress(ip), true, ip);
});

test("checkUrl: odd schemes, credentials and bad input are refused", () => {
  for (const raw of ["javascript:alert(1)", "file:///etc/passwd", "ftp://example.com/x", "data:text/html,hi", "gopher://example.com", "mailto:a@b.com", "", "   ", "not a url", "//example.com/x", "http://user:pw@example.com/", null, 5, "http://" + "a".repeat(2100) + ".com"]) {
    assert.equal(checkUrl(raw).ok, false, String(raw).slice(0, 40));
  }
});

test("checkUrl: localhost, local names and IP literals in every form", () => {
  for (const raw of [
    "http://localhost/",
    "http://LOCALHOST:3000/",
    "http://localhost./",
    "http://app.localhost/",
    "http://printer.local/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://metadata/",
    "http://intranet/",
    "http://127.0.0.1/",
    "http://127.0.0.1./",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0x7f.1/",
    "http://0177.0.0.1/",
    "http://127.1/",
    "http://0/",
    "http://%31%32%37.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[0:0:0:0:0:ffff:a9fe:a9fe]/",
    "http://[fd00:ec2::254]/",
    "http://10.0.0.1:8080/x",
    "http://router.home.arpa/",
  ]) {
    assert.equal(checkUrl(raw).ok, false, raw);
  }
});

test("checkUrl: public addresses pass, cleaned", () => {
  const a = checkUrl(" https://www.ycombinator.com/blog/x?y=1#top ");
  assert.ok(a.ok);
  if (a.ok) assert.equal(a.url.toString(), "https://www.ycombinator.com/blog/x?y=1");
  const b = checkUrl("https://example.com./path");
  assert.ok(b.ok);
  if (b.ok) assert.equal(b.url.hostname, "example.com");
  assert.ok(checkUrl("http://8.8.8.8/").ok);
  assert.ok(checkUrl("http://[2606:4700:4700::1111]/").ok);
});

test("redirectTarget: re-checks every hop", () => {
  const from = new URL("https://example.com/a/b");
  const rel = redirectTarget(from, "/c");
  assert.ok(rel.ok);
  if (rel.ok) assert.equal(rel.url.toString(), "https://example.com/c");
  assert.equal(redirectTarget(from, "http://127.0.0.1/admin").ok, false);
  assert.equal(redirectTarget(from, "http://169.254.169.254/").ok, false);
  assert.equal(redirectTarget(from, "http://localhost./").ok, false);
  assert.equal(redirectTarget(from, "file:///etc/passwd").ok, false);
  assert.equal(redirectTarget(from, "javascript:alert(1)").ok, false);
  assert.equal(redirectTarget(from, null).ok, false);
  assert.equal(redirectTarget(from, "//[::1]/").ok, false);
});

test("guardedLookup refuses a name that resolves to a private address, even once among public ones", async () => {
  const resolve = async (host: string) => (host === "mixed.test" ? ["93.184.216.34", "10.0.0.5"] : host === "public.test" ? ["93.184.216.34"] : []);
  const lookup = guardedLookup(resolve);
  const run = (host: string, all: boolean) =>
    new Promise<{ err: string | null; value: unknown }>((done) => lookup(host, { all }, (err, value) => done({ err: err?.code ?? null, value })));
  assert.equal((await run("mixed.test", false)).err, "ENOTPUBLIC");
  assert.equal((await run("nothing.test", true)).err, "ENOTPUBLIC");
  const ok = await run("public.test", false);
  assert.equal(ok.err, null);
  assert.equal(ok.value, "93.184.216.34");
  const all = await run("public.test", true);
  assert.deepEqual(all.value, [{ address: "93.184.216.34", family: 4 }]);
});

test("contentKind: only pages, plain text and XML", () => {
  assert.equal(contentKind("text/html; charset=utf-8"), "html");
  assert.equal(contentKind("application/xhtml+xml"), "html");
  assert.equal(contentKind("TEXT/PLAIN"), "text");
  assert.equal(contentKind("application/rss+xml"), "xml");
  assert.equal(contentKind("application/atom+xml"), "xml");
  assert.equal(contentKind("application/xml"), "xml");
  for (const ct of ["application/pdf", "image/png", "application/json", "application/octet-stream", "", null, "text/javascript"]) assert.equal(contentKind(ct), null, String(ct));
});

test("htmlToText drops script, style, nav and footer and keeps headings", () => {
  const html = `<html><head><title>T</title><style>.a{}</style></head><body>
    <nav><a href="/">Home</a> Menu</nav>
    <article><h1>Big &amp; Bold</h1><p>First paragraph.</p><script>alert("x")</script>
    <!-- hidden comment --><h2>Second</h2><ul><li>One</li><li>Two</li></ul></article>
    <footer>Copyright</footer></body></html>`;
  const text = htmlToText(html);
  assert.match(text, /# Big & Bold/);
  assert.match(text, /First paragraph\./);
  assert.match(text, /## Second/);
  assert.match(text, /- One\n- Two/);
  for (const gone of ["alert", "Menu", "Copyright", "hidden comment", ".a{}"]) assert.ok(!text.includes(gone), gone);
});

test("htmlToText is linear on hostile input", () => {
  const nasty = ["<".repeat(200_000), "<script".repeat(50_000), "<a ".repeat(100_000), "<!--".repeat(100_000), " ".repeat(300_000) + "x", "<nav>".repeat(80_000)];
  for (const html of nasty) {
    const started = Date.now();
    htmlToText(html);
    assert.ok(Date.now() - started < 1500, `slow on ${html.slice(0, 10)}`);
  }
});

test("htmlToText caps its output", () => {
  assert.equal(htmlToText(`<p>${"word ".repeat(10_000)}</p>`, 1000).length, 1000);
});

test("pageTitle and decodeEntities", () => {
  assert.equal(pageTitle("<html><head><title data-x='1'>  The YC &#8217;26 Batch &amp; You </title>"), "The YC ’26 Batch & You");
  assert.equal(pageTitle("<titles>no</titles>"), "");
  assert.equal(decodeEntities("&lt;b&gt; &#x41; &#0; &#xD800; &bogus;"), "<b> A     &bogus;");
});

test("pageFromBody: short pages fail, long ones are shortened", () => {
  const short = pageFromBody("<p>Hi</p>", "html");
  assert.equal(short.ok, false);
  const long = pageFromBody(`<title>X</title><p>${"Some sentence here. ".repeat(3000)}</p>`, "html", 20_000);
  assert.ok(long.ok);
  if (long.ok) {
    assert.equal(long.text.length, 20_000);
    assert.equal(long.shortened, true);
    assert.equal(long.title, "X");
  }
  assert.equal(pageFromBody("<?xml version='1.0'?><svg></svg>", "xml").ok, false);
});

const RSS = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Rupert</title>
<item><title>How to Find Investors</title><link>https://www.heyrupert.com/articles/how-to-find-investors/</link><description>&lt;p&gt;x&lt;/p&gt;</description></item>
<item><title><![CDATA[Seed vs. Series A & More]]></title><link>https://www.heyrupert.com/articles/seed-vs-series-a/</link></item>
<item><title>Bad link</title><link>javascript:alert(1)</link></item>
<item><title>Cut off</title><link>https://www.heyrupert.com/articles/cut/</link>`;

test("parseFeedItems reads RSS items and tolerates a cut-off feed", () => {
  assert.deepEqual(parseFeedItems(RSS), [
    { title: "How to Find Investors", link: "https://www.heyrupert.com/articles/how-to-find-investors/" },
    { title: "Seed vs. Series A & More", link: "https://www.heyrupert.com/articles/seed-vs-series-a/" },
  ]);
});

test("parseFeedItems reads Atom entries", () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
    <entry><title type="html">One &amp; Two</title><link rel="self" href="https://x.com/self"/><link rel="alternate" href="https://x.com/one"/></entry>
    <entry><title>Three</title><link href='https://x.com/three'/></entry></feed>`;
  assert.deepEqual(parseFeedItems(atom), [
    { title: "One & Two", link: "https://x.com/one" },
    { title: "Three", link: "https://x.com/three" },
  ]);
  const page = pageFromBody(atom, "xml");
  assert.ok(page.ok);
  if (page.ok) assert.match(page.text, /- Three \(https:\/\/x\.com\/three\)/);
});

test("parseFeedItems is linear on hostile input", () => {
  const started = Date.now();
  parseFeedItems("<item>".repeat(100_000));
  parseFeedItems("<item><title>".repeat(50_000) + "</item>");
  assert.ok(Date.now() - started < 1500);
});

test("readCapped stops at the cap and says so", async () => {
  const big = Readable.from([Buffer.alloc(300_000, 97), Buffer.alloc(300_000, 98)]);
  const capped = await readCapped(big, 500_000);
  assert.equal(capped.data.length, 500_000);
  assert.equal(capped.truncated, true);
  const small = await readCapped(Readable.from([Buffer.from("hello")]), 500_000);
  assert.equal(small.data.toString(), "hello");
  assert.equal(small.truncated, false);
});

// ---------------------------------------------------------------------------
// End to end against a local server. The server is on 127.0.0.1, which the
// real checks refuse; the hooks let only that one address through, by the
// made-up name "public.test", so the rest of the checks still apply.

const PAGE = `<html><head><title>Batch Notes</title></head><body><nav>menu</nav><p>${"Founders raised more in this batch than the last. ".repeat(20)}</p></body></html>`;

function startServer() {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    const headerSeen = req.headers.cookie || req.headers.authorization ? "yes" : "no";
    if (req.url === "/page") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-credentials-seen": headerSeen });
      res.end(PAGE);
    } else if (req.url === "/gzip") {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.end(zlib.gzipSync(PAGE));
    } else if (req.url === "/hop") {
      res.writeHead(302, { location: "/page" });
      res.end();
    } else if (req.url === "/to-private") {
      res.writeHead(302, { location: "http://inside.test/secret" });
      res.end();
    } else if (req.url === "/to-literal") {
      res.writeHead(301, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    } else if (req.url === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
    } else if (req.url === "/big") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("x".repeat(2_000_000));
    } else if (req.url === "/pdf") {
      res.writeHead(200, { "content-type": "application/pdf" });
      res.end("%PDF-1.4");
    } else if (req.url === "/gzip-slow") {
      // A compressed body that starts and never finishes.
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.write(zlib.gzipSync(PAGE).subarray(0, 10));
    } else if (req.url === "/gzip-cut") {
      // A compressed body cut off by the server part-way.
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.write(zlib.gzipSync(PAGE).subarray(0, 10));
      setTimeout(() => res.socket?.destroy(), 100);
    } else if (req.url === "/br-slow") {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "br" });
      res.write(zlib.brotliCompressSync(PAGE).subarray(0, 5));
    } else if (req.url === "/forbidden") {
      res.writeHead(403, { "content-type": "text/html" });
      res.end("<p>Just a moment...</p>");
    } else if (req.url === "/slow") {
      res.writeHead(200, { "content-type": "text/html" });
      res.write("<p>");
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise<{ base: string; hits: string[]; close: () => void }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        base: `http://public.test:${port}`,
        hits,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      });
    });
  });
}

const hooks = {
  resolve: async (host: string) => (host === "public.test" ? ["127.0.0.1"] : host === "inside.test" ? ["10.1.2.3"] : []),
  blocked: (ip: string) => (ip === "127.0.0.1" ? false : blockedAddress(ip)),
};

test("readPage end to end: reads, follows a redirect, refuses private hops, caps and times out", async () => {
  const s = await startServer();
  try {
    const page = await readPage(`${s.base}/page`, { testHooks: hooks });
    assert.ok(page.ok);
    if (page.ok) {
      assert.equal(page.title, "Batch Notes");
      assert.ok(!page.text.includes("menu"));
      assert.equal(page.shortened, false);
    }

    const gz = await readPage(`${s.base}/gzip`, { testHooks: hooks });
    assert.ok(gz.ok);

    const hop = await readPage(`${s.base}/hop`, { testHooks: hooks });
    assert.ok(hop.ok);
    if (hop.ok) assert.equal(hop.finalUrl, `${s.base}/page`);

    const priv = await readPage(`${s.base}/to-private`, { testHooks: hooks });
    assert.equal(priv.ok, false);
    if (!priv.ok) assert.match(priv.reason, /not a public website/);

    const literal = await readPage(`${s.base}/to-literal`, { testHooks: hooks });
    assert.equal(literal.ok, false);
    if (!literal.ok) assert.match(literal.reason, /redirects somewhere that cannot be read/);

    const loop = await readPage(`${s.base}/loop`, { testHooks: hooks });
    assert.equal(loop.ok, false);
    if (!loop.ok) assert.match(loop.reason, /too many times/);
    assert.equal(s.hits.filter((h) => h === "/loop").length, 4, "the first request and three redirects");

    const big = await fetchPublic(`${s.base}/big`, { testHooks: hooks });
    assert.ok(big.ok);
    if (big.ok) {
      assert.equal(big.body.length, 500_000);
      assert.equal(big.truncated, true);
    }

    const pdf = await readPage(`${s.base}/pdf`, { testHooks: hooks });
    assert.equal(pdf.ok, false);

    const missing = await readPage(`${s.base}/nope`, { testHooks: hooks });
    assert.equal(missing.ok, false);

    const slow = await readPage(`${s.base}/slow`, { testHooks: hooks, timeoutMs: 300 });
    assert.equal(slow.ok, false);
    if (!slow.ok) assert.match(slow.reason, /too long/);

    // A stalled or cut-off compressed body ends too: it must not wait for ever.
    for (const path of ["/gzip-slow", "/br-slow", "/gzip-cut"]) {
      const started = Date.now();
      const stalled = await readPage(`${s.base}${path}`, { testHooks: hooks, timeoutMs: 400 });
      assert.equal(stalled.ok, false, path);
      assert.ok(Date.now() - started < 3000, `${path} took ${Date.now() - started} ms`);
    }

    // A site that turns the reader away is marked, so the caller can try another way; a missing page is not.
    const forbidden = await readPage(`${s.base}/forbidden`, { testHooks: hooks });
    assert.ok(!forbidden.ok && forbidden.refused === true);
    // The status comes back with the failure, so the live check can tell "not found" from "could not check".
    const refusedRaw = await fetchPublic(`${s.base}/forbidden`, { testHooks: hooks });
    assert.ok(!refusedRaw.ok && refusedRaw.status === 403);
    const absent = await fetchPublic(`${s.base}/no-such-page`, { testHooks: hooks });
    assert.ok(!absent.ok && absent.status === 404);
    const notFound = await readPage(`${s.base}/nothing-here`, { testHooks: hooks });
    assert.ok(!notFound.ok && !notFound.refused);

    const unknown = await readPage("http://nowhere.test/", { testHooks: hooks });
    assert.equal(unknown.ok, false);
  } finally {
    s.close();
  }
});

test("fetchPublic never connects to a loopback address with the real checks", async () => {
  const s = await startServer();
  try {
    const port = new URL(s.base).port;
    const direct = await fetchPublic(`http://127.0.0.1:${port}/page`);
    assert.equal(direct.ok, false);
    const byName = await fetchPublic(`${s.base}/page`, { testHooks: { resolve: hooks.resolve } });
    assert.equal(byName.ok, false);
    if (!byName.ok) assert.match(byName.reason, /not a public website/);
    assert.equal(s.hits.length, 0);
  } finally {
    s.close();
  }
});

test("a page's article is read without the menus and promotions around it", () => {
  const story = "Investors at Demo Day looked at hardware, defense and health care. ".repeat(40);
  const html = `<html><head><title>Five Companies</title></head><body><div class="promo">Best Workplaces. Early-Rate Deadline.</div><ul><li>Is Your Phone Snitching on You?</li></ul><article><h1>Five Companies</h1><p>${story}</p></article><aside>Newsletters SUBSCRIBE</aside></body></html>`;
  assert.ok(mainRegion(html)?.startsWith("<article>"));
  const page = pageFromBody(html, "html");
  assert.ok(page.ok);
  if (page.ok) {
    assert.match(page.text, /Investors at Demo Day/);
    assert.doesNotMatch(page.text, /Best Workplaces|Snitching|SUBSCRIBE/);
  }
  // A short <article> (a teaser card) is not taken for the whole page.
  const teaser = `<html><body><article><p>Short teaser.</p></article><div><p>${story}</p></div></body></html>`;
  const whole = pageFromBody(teaser, "html");
  assert.ok(whole.ok && whole.text.includes("Investors at Demo Day"));
  assert.equal(mainRegion("<p>No marked region</p>"), null);
  assert.equal(mainRegion("<articles>not the tag</articles>"), null);
});
