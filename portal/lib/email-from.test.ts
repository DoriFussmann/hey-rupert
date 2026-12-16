import test from "node:test";
import assert from "node:assert/strict";
import { addressOf, replyToFor, senderFor } from "./email-from.ts";

const base = {
  admins: ["dori@thenightventures.com"],
  from: "Dori <dori@heyrupert.com>",
  trackedFrom: "Dori <dori@updates.heyrupert.com>",
  adminFrom: "Rupert <admin@updates.heyrupert.com>",
};

test("without an admin sender, senders are what they were", () => {
  const old = { ...base, adminFrom: "" };
  assert.equal(senderFor({ ...old, recipients: ["dori@thenightventures.com"], tracked: false }), base.from);
  assert.equal(senderFor({ ...old, recipients: ["dori@thenightventures.com"], tracked: true }), base.trackedFrom);
  assert.equal(senderFor({ ...old, recipients: ["a@client.com"], tracked: true }), base.trackedFrom);
  assert.equal(senderFor({ ...old, recipients: ["a@client.com"], tracked: false }), base.from);
  assert.equal(senderFor({ ...old, trackedFrom: "", recipients: ["a@client.com"], tracked: true }), base.from);
});

test("an email only to the admin goes from the admin sender, tracked or not", () => {
  assert.equal(senderFor({ ...base, recipients: ["Dori@TheNightVentures.com "], tracked: false }), base.adminFrom);
  assert.equal(senderFor({ ...base, recipients: ["dori@thenightventures.com"], tracked: true }), base.adminFrom);
});

test("an email to a client never goes from the admin sender", () => {
  assert.equal(senderFor({ ...base, recipients: ["a@client.com"], tracked: false }), base.from);
  assert.equal(senderFor({ ...base, recipients: ["a@client.com"], tracked: true }), base.trackedFrom);
  assert.equal(senderFor({ ...base, recipients: ["a@client.com", "dori@thenightventures.com"], tracked: false }), base.from);
  // A copy to anyone makes it a client email, whoever the first recipient is.
  assert.equal(senderFor({ ...base, recipients: ["dori@thenightventures.com"], bcc: ["a@client.com"], tracked: false }), base.from);
  assert.equal(senderFor({ ...base, recipients: [], tracked: false }), base.from);
  assert.equal(senderFor({ ...base, admins: [], recipients: ["a@client.com"], tracked: false }), base.from);
});

test("reply-to: the setting, else the first admin address", () => {
  assert.equal(replyToFor("dori@heyrupert.com", base.admins), "dori@heyrupert.com");
  assert.equal(replyToFor("Dori <Dori@HeyRupert.com>", base.admins), "dori@heyrupert.com");
  assert.equal(replyToFor("", base.admins), "dori@thenightventures.com");
  assert.equal(replyToFor(undefined, base.admins), "dori@thenightventures.com");
  assert.equal(replyToFor("not an address", base.admins), "dori@thenightventures.com");
  assert.equal(replyToFor("a@b.com, c@d.com", base.admins), "dori@thenightventures.com");
  assert.equal(replyToFor("", []), undefined);
});

test("addressOf", () => {
  assert.equal(addressOf("Hey Rupert <Team@heyrupert.com>"), "team@heyrupert.com");
  assert.equal(addressOf(" team@heyrupert.com "), "team@heyrupert.com");
  assert.equal(addressOf(undefined), "");
});
