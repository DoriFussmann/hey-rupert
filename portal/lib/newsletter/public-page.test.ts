import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_SUBSCRIBE_BODY, PAGE_HEADERS, isOneClick, parseSubscribeBody, publicPage, readLimited } from "./public-page.ts";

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
