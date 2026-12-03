import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_AUDIENCE, DEFAULT_ENDING, DEFAULT_FROM_NAME, DEFAULT_VOICE } from "./defaults.ts";
import { asIdeaSources, asSettings, ideaProblems, normalizeUrl, sortIdeas, sourceProblems } from "./core.ts";

test("asSettings falls back to the defaults for anything empty", () => {
  assert.deepEqual(asSettings(null), { audience: DEFAULT_AUDIENCE, voice: DEFAULT_VOICE, ending: DEFAULT_ENDING, from_name: DEFAULT_FROM_NAME, postal_address: "" });
  assert.deepEqual(asSettings({ audience: { text: "  " }, voice: { text: 5 }, ending: {} }), asSettings({}));
});

test("asSettings keeps saved text, trimmed, and accepts a bare string", () => {
  const s = asSettings({ audience: { text: " Seed founders " }, voice: "Plain.", ending: { text: "Bye" } });
  assert.deepEqual(s, { audience: "Seed founders", voice: "Plain.", ending: "Bye", from_name: DEFAULT_FROM_NAME, postal_address: "" });
  assert.equal(asSettings({ postal_address: { text: " 1 Main St\nSF " } }).postal_address, "1 Main St\nSF");
});

test("asSettings caps each field", () => {
  const s = asSettings({ audience: { text: "a".repeat(500) }, voice: { text: "b".repeat(20000) }, ending: { text: "c".repeat(9000) } });
  assert.equal(s.audience.length, 200);
  assert.equal(s.voice.length, 12000);
  assert.equal(s.ending.length, 4000);
});

test("asIdeaSources keeps good links and text, drops the rest", () => {
  const out = asIdeaSources([
    { kind: "link", url: " https://a.com/x ", title: "A" },
    { kind: "link", url: "ftp://a.com" },
    { kind: "link", url: "not a url" },
    { kind: "link" },
    { kind: "text", text: "  Some quote " },
    { kind: "text", text: "   " },
    { kind: "other", text: "x" },
    "junk",
    null,
  ]);
  assert.deepEqual(out, [
    { kind: "link", url: "https://a.com/x", title: "A" },
    { kind: "text", text: "Some quote" },
  ]);
});

test("asIdeaSources enforces its limits", () => {
  assert.deepEqual(asIdeaSources("nope"), []);
  const many = Array.from({ length: 20 }, (_, i) => ({ kind: "link", url: `https://a.com/${i}` }));
  assert.equal(asIdeaSources(many).length, 12);
  assert.equal(asIdeaSources([{ kind: "link", url: `https://a.com/${"x".repeat(2000)}` }]).length, 0);
  assert.equal(asIdeaSources([{ kind: "text", text: "x".repeat(20001) }]).length, 0);
  assert.equal(asIdeaSources([{ kind: "text", text: "x".repeat(20000) }]).length, 1);
});

test("ideaProblems: a valid idea has none", () => {
  assert.deepEqual(ideaProblems({ title: "Term sheets", notes: "n", sources: [{ kind: "link", url: "https://a.com" }, { kind: "text", text: "q" }] }), []);
});

test("ideaProblems reports each problem in words", () => {
  assert.equal(ideaProblems({ title: "  " }).length, 1);
  assert.equal(ideaProblems(null).length, 1);
  assert.ok(ideaProblems({ title: "x".repeat(201) })[0].includes("200"));
  assert.ok(ideaProblems({ title: "t", notes: "n".repeat(10001) })[0].includes("notes"));
  const sources = ideaProblems({
    title: "t",
    sources: [{ kind: "link", url: "" }, { kind: "link", url: "ftp://x.com" }, { kind: "text", text: "" }, { kind: "pdf" }],
  });
  assert.equal(sources.length, 4);
  assert.ok(sources[0].includes("Source 1"));
  assert.ok(ideaProblems({ title: "t", sources: Array.from({ length: 13 }, () => ({ kind: "text", text: "x" })) }).some((p) => p.includes("12")));
});

test("sourceProblems", () => {
  assert.deepEqual(sourceProblems({ name: "TC", url: "https://techcrunch.com" }), []);
  assert.equal(sourceProblems({ name: "", url: "https://a.com" }).length, 1);
  assert.equal(sourceProblems({ name: "A", url: "" }).length, 1);
  assert.equal(sourceProblems({ name: "A", url: "a.com" }).length, 1);
  assert.equal(sourceProblems({ name: "A", url: "javascript:alert(1)" }).length, 1);
  assert.equal(sourceProblems({}).length, 2);
});

test("normalizeUrl lowercases the host and drops the hash and trailing slash", () => {
  assert.equal(normalizeUrl("https://Example.COM/"), "https://example.com");
  assert.equal(normalizeUrl(" https://Example.com/Blog/#top "), "https://example.com/Blog");
  assert.equal(normalizeUrl("https://example.com/a?x=1#h"), "https://example.com/a?x=1");
  assert.equal(normalizeUrl("https://example.com"), normalizeUrl("https://EXAMPLE.com/"));
  assert.equal(normalizeUrl("Not A Url/"), "not a url");
});

test("sortIdeas: open first, then score high to low with nulls last, then newest", () => {
  const idea = (id: string, status: "open" | "used" | "dismissed", score: number | null, created_at: string) => ({ id, status, score, created_at });
  const list = [
    idea("used", "used", 99, "2026-01-05"),
    idea("old-null", "open", null, "2026-01-01"),
    idea("new-null", "open", null, "2026-01-03"),
    idea("low", "open", 10, "2026-01-04"),
    idea("high", "open", 80, "2026-01-02"),
    idea("dismissed", "dismissed", 50, "2026-01-06"),
    idea("zero", "open", 0, "2026-01-07"),
  ];
  const copy = [...list];
  assert.deepEqual(sortIdeas(list).map((i) => i.id), ["high", "low", "zero", "new-null", "old-null", "used", "dismissed"]);
  assert.deepEqual(list, copy);
});

test("isHttpUrl lets only http and https through", async () => {
  const { isHttpUrl } = await import("./core.ts");
  assert.equal(isHttpUrl("https://www.ycombinator.com/blog"), true);
  assert.equal(isHttpUrl("http://example.com"), true);
  assert.equal(isHttpUrl("javascript:alert(1)"), false);
  assert.equal(isHttpUrl("ftp://example.com"), false);
  assert.equal(isHttpUrl(""), false);
  assert.equal(isHttpUrl(null), false);
});
