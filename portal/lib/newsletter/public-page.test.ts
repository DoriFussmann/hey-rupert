import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { MAX_SUBSCRIBE_BODY, PAGE_HEADERS, isOneClick, parseSubscribeBody, publicPage, readLimited, subscribeOriginAllowed } from "./public-page.ts";

test("publicPage escapes every value and loads nothing from elsewhere", () => {
  const html = publicPage({ title: "<script>x</script>", message: 'a "b" <i>', form: { action: '/api/newsletter/unsubscribe?t=a"><script>', button: "<b>Go</b>" }, note: "<img>" });
  assert.ok(!/<script|<img|<i>|<b>/.test(html), html);
  assert.ok(html.includes('action="/api/newsletter/unsubscribe?t=a&quot;&gt;&lt;script&gt;"'));
  assert.ok(!/src=|href=|<link|@import|url\(/i.test(html), "no external files");
  assert.match(html, /method="post"/);
  assert.match(PAGE_HEADERS["Content-Security-Policy"], /default-src 'none'/);
  assert.equal(PAGE_HEADERS["Referrer-Policy"], "no-referrer");
});

test("parseSubscribeBody reads JSON and forms; anything else is empty", () => {
  assert.deepEqual(parseSubscribeBody(JSON.stringify({ email: " a@b.co ", name: "Ann", website: "" }), "application/json; charset=utf-8"), { email: "a@b.co", name: "Ann", website: "" });
  assert.deepEqual(parseSubscribeBody("email=a%40b.co&website=spam", "application/x-www-form-urlencoded"), { email: "a@b.co", name: "", website: "spam" });
  assert.deepEqual(parseSubscribeBody("{not json", "application/json"), { email: "", name: "", website: "" });
  assert.deepEqual(parseSubscribeBody("[1,2]", "application/json"), { email: "", name: "", website: "" });
  assert.deepEqual(parseSubscribeBody(JSON.stringify({ email: ["a@b.co"] }), "application/json"), { email: "", name: "", website: "" });
  assert.equal(parseSubscribeBody(JSON.stringify({ email: "a@b.co", name: "n".repeat(500) }), "application/json").name.length, 100);
});

test("isOneClick recognises the RFC 8058 body only", () => {
  assert.equal(isOneClick("List-Unsubscribe=One-Click"), true);
  assert.equal(isOneClick(""), false);
  assert.equal(isOneClick("List-Unsubscribe=Other"), false);
});

test("readLimited stops at the cap", async () => {
  const stream = (text: string) => new Response(text).body;
  assert.equal(await readLimited(stream("hello"), 10), "hello");
  assert.equal(await readLimited(stream("x".repeat(MAX_SUBSCRIBE_BODY + 1)), MAX_SUBSCRIBE_BODY), null);
  assert.equal(await readLimited(null, 10), "");
});

test("subscribe acts only for our own origins, or a JSON request with no Origin", () => {
  const portal = "https://hey-rupert-portal.vercel.app";
  for (const origin of ["https://www.heyrupert.com", "https://heyrupert.com", "https://hey-rupert-portal.vercel.app", "https://WWW.heyrupert.com/"]) {
    assert.equal(subscribeOriginAllowed(origin, "application/x-www-form-urlencoded", portal), true, origin);
  }
  for (const origin of ["https://evil.com", "http://www.heyrupert.com", "https://www.heyrupert.com.evil.com", "null"]) {
    assert.equal(subscribeOriginAllowed(origin, "application/json", portal), false, origin);
  }
  assert.equal(subscribeOriginAllowed(null, "application/json", portal), true, "a script or server with JSON");
  assert.equal(subscribeOriginAllowed(null, "application/x-www-form-urlencoded", portal), false, "a plain form needs our Origin");
  assert.equal(subscribeOriginAllowed("", null, portal), false);
  assert.equal(subscribeOriginAllowed("https://www.heyrupert.com", "application/json", "not a url"), true);
});

/** The source of one route handler function, from its export to the next export. */
function handler(file: string, method: "GET" | "POST") {
  const source = readFileSync(file, "utf8");
  const start = source.indexOf(`export async function ${method}(`);
  assert.ok(start >= 0, `${file} has no ${method}`);
  const next = source.indexOf("export async function", start + 10);
  return source.slice(start, next < 0 ? undefined : next);
}

test("opening a confirm, unsubscribe or feedback link changes nothing: only the POST acts", () => {
  for (const [file, action] of [
    ["app/api/newsletter/confirm/route.ts", "handleConfirm"],
    ["app/api/newsletter/unsubscribe/route.ts", "handleUnsubscribe"],
    ["app/api/newsletter/feedback/route.ts", "handleFeedback"],
  ]) {
    const get = handler(file, "GET");
    assert.ok(!get.includes(action) && !get.includes("createServiceClient"), `${file}: the GET must not touch the database`);
    assert.match(get, /form: \{ action: `\/api\/newsletter\//, `${file}: the GET shows a button that posts`);
    assert.ok(handler(file, "POST").includes(action), `${file}: the POST acts`);
  }
  assert.match(handler("app/api/newsletter/confirm/route.ts", "GET"), /Confirm My Subscription/);
  assert.match(readFileSync("lib/newsletter/send-server.ts", "utf8"), /Open the link and press Confirm/);
});

test("the subscribe route checks the origin before doing anything", () => {
  const post = handler("app/api/newsletter/subscribe/route.ts", "POST");
  const check = post.indexOf("subscribeOriginAllowed(");
  assert.ok(check > 0);
  assert.ok(check < post.indexOf("handleSubscribe("), "the origin is checked first");
});
