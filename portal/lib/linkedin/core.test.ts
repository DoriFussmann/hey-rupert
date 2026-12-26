import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NOTE_LIMIT,
  chatIdFrom,
  errorSentence,
  messagesOf,
  noteProblem,
  paths,
  personOf,
  profileIdentifier,
  requestBody,
  searchBody,
} from "./core.ts";

test("profile identifier from pasted URLs", () => {
  assert.equal(profileIdentifier("https://www.linkedin.com/in/jane-doe-123/"), "jane-doe-123");
  assert.equal(profileIdentifier("linkedin.com/in/jane?trk=x"), "jane");
  assert.equal(profileIdentifier("https://uk.linkedin.com/in/jos%C3%A9/en"), "josé");
  assert.equal(profileIdentifier("https://www.linkedin.com/company/acme"), null);
  assert.equal(profileIdentifier("https://evil-linkedin.com/in/jane"), null);
  assert.equal(profileIdentifier("https://www.linkedin.com/in/a%2Fb"), null);
  assert.equal(profileIdentifier("jane doe"), null);
});

test("account-scoped paths carry the account id and encode the rest", () => {
  assert.equal(paths.profile("acc_1", "josé"), "/acc_1/users/jos%C3%A9?with_sections=linkedin_experience");
  assert.equal(paths.cancelRequest("acc_1", "a/b"), "/acc_1/users/me/relation-requests/a%2Fb/cancel");
  assert.throws(() => paths.chats("../x"));
  assert.throws(() => paths.messages("acc_1", ".."));
});

test("search and request bodies", () => {
  assert.deepEqual(searchBody("Jane van Doe", "Acme"), { advanced_keywords: { first_name: "Jane", last_name: "van Doe", company: "Acme" } });
  assert.deepEqual(searchBody("Jane", ""), { keywords: "Jane" });
  assert.deepEqual(requestBody("u1", "  "), { user_id: "u1" });
  assert.deepEqual(requestBody("u1", " hi "), { user_id: "u1", message: "hi" });
  assert.equal(noteProblem("a".repeat(NOTE_LIMIT)), null);
  assert.match(noteProblem("a".repeat(NOTE_LIMIT + 1)) ?? "", /301/);
});

test("errors read as a sentence", () => {
  assert.equal(
    errorSentence(401, { status: 401, type: "provider/invalid_authorization", title: "Invalid authorization", detail: "Unauthorized" }),
    "Unipile returned 401 (provider/invalid_authorization): Invalid authorization: Unauthorized. LinkedIn refused the connection: reconnect the account in the Unipile dashboard.",
  );
  assert.equal(errorSentence(502, "<html>"), "Unipile returned 502.");
});

test("a profile's company, degree and pending request", () => {
  const person = personOf({
    id: "ACo1",
    display_name: "Jane Doe",
    description: "Partner",
    public_identifier: "jane",
    specifics: {
      network_distance: "SECOND_DEGREE",
      relation_request_status: "PENDING",
      experience: [
        { job_title: "Partner", company: { name: "Acme" }, ended_on: null },
        { job_title: "Analyst", company: { name: "Old" }, ended_on: "2020-01-01" },
      ],
    },
  });
  assert.equal(person.company, "Partner at Acme");
  assert.equal(person.connected, false);
  assert.equal(person.requestStatus, "PENDING");
  assert.equal(personOf({ network_distance: 1, headline: "H" }).connected, true);
  assert.equal(personOf({}).connected, null);
});

test("chat lookup and message direction", () => {
  assert.equal(chatIdFrom({ data: [] }), null);
  assert.equal(chatIdFrom({ data: [{ chat_id: "a" }, { chat_id: "b", inbox_id: "CLASSIC_PRIMARY" }] }), "b");
  const messages = messagesOf({
    data: [
      { id: "2", timestamp: "2026-01-02", text: "reply", is_sender: false },
      { id: "1", timestamp: "2026-01-01", text: "hello", is_sender: true },
    ],
  });
  assert.deepEqual(messages.map((m) => m.from), ["us", "them"]);
});
