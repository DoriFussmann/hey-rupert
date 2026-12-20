import { test } from "node:test";
import assert from "node:assert/strict";
import { readSimilar } from "./exa.ts";

test("similar companies: one per domain, own domain out, names from titles", () => {
  const out = readSimilar({ results: [
    { url: "https://www.upflow.io/en", title: "Upflow | Accounts receivable software" },
    { url: "https://upflow.io/pricing", title: "Pricing" },
    { url: "https://client.com/x", title: "Client" },
    { url: "https://tesorio.com", title: "Tesorio: Cash flow performance" },
  ] }, "client.com");
  assert.deepEqual(out.map((c) => [c.name, c.domain]), [["Upflow", "upflow.io"], ["Tesorio", "tesorio.com"]]);
});
