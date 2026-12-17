import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyMx, mailServerFresh } from "./mail-server.ts";

test("classifyMx: gateways", () => {
  assert.deepEqual(classifyMx(["us-smtp-inbound-1.mimecast.com.", "us-smtp-inbound-2.mimecast.com"]), { provider: "Other", gateway: "Mimecast" });
  assert.equal(classifyMx(["mx0a-00123.pphosted.com"]).gateway, "Proofpoint");
  assert.equal(classifyMx(["mx1.ppe-hosted.com"]).gateway, "Proofpoint");
  assert.equal(classifyMx(["d123.ess.barracudanetworks.com"]).gateway, "Barracuda");
  assert.equal(classifyMx(["mx1.fund.iphmx.com"]).gateway, "Cisco Secure Email");
  assert.equal(classifyMx(["in.tmes.trendmicro.eu"]).gateway, "Trend Micro");
  assert.equal(classifyMx(["mx-01-eu-west-1.prod.hydra.sophos.com"]).gateway, "Sophos");
  assert.equal(classifyMx(["cluster1.eu.mailcontrol.com"]).gateway, "Forcepoint");
  assert.equal(classifyMx(["cluster5.us.messagelabs.com"]).gateway, "Symantec");
});

test("classifyMx: providers", () => {
  assert.deepEqual(classifyMx(["aspmx.l.google.com", "alt1.aspmx.l.google.com"]), { provider: "Google", gateway: null });
  assert.deepEqual(classifyMx(["ASPMX2.GOOGLEMAIL.COM"]), { provider: "Google", gateway: null });
  assert.deepEqual(classifyMx(["fund-vc.mail.protection.outlook.com"]), { provider: "Microsoft 365", gateway: null });
  assert.deepEqual(classifyMx(["mx.fund.vc"]), { provider: "Other", gateway: null });
  assert.deepEqual(classifyMx([]), { provider: null, gateway: null });
  // A look-alike host is not the gateway.
  assert.equal(classifyMx(["mimecast.com.evil.vc"]).gateway, null);
});

test("mail server cache: 30 days", () => {
  const now = Date.parse("2026-12-17T00:00:00Z");
  assert.equal(mailServerFresh("2026-12-01T00:00:00Z", now), true);
  assert.equal(mailServerFresh("2026-11-01T00:00:00Z", now), false);
  assert.equal(mailServerFresh(null, now), false);
});
