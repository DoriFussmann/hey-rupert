import test from "node:test";
import assert from "node:assert/strict";
import { maskAddresses } from "./admin-email-text.ts";

test("maskAddresses: no address a mail tool can read, still readable", () => {
  assert.equal(
    maskAddresses("- Mr. Alexander Kudlich <alexander@468cap.com>, 468 Capital: Left the fund."),
    "- Mr. Alexander Kudlich <alexander at 468cap.com>, 468 Capital: Left the fund.",
  );
  assert.equal(maskAddresses("team@heyrupert.com wrote in the thread"), "team at heyrupert.com wrote in the thread");
  assert.equal(maskAddresses("a.b+c@sub.fund.vc and x@y.co"), "a.b+c at sub.fund.vc and x at y.co");
  assert.doesNotMatch(maskAddresses("Reply from steven@25madison.com (25madison)"), /@/);
});

test("maskAddresses: links and plain text are left as they are", () => {
  const link = "https://www.heyrupert.com/admin/clients/ba2c82ff/analytics#who-we-sent-to";
  assert.equal(maskAddresses(link), link);
  assert.equal(maskAddresses("mailto:dori@heyrupert.com"), "mailto:dori@heyrupert.com");
  assert.equal(maskAddresses("Open: https://x.com/?email=a@b.com"), "Open: https://x.com/?email=a@b.com");
  assert.equal(maskAddresses("13 of 15 sent @ 5pm"), "13 of 15 sent @ 5pm");
});
