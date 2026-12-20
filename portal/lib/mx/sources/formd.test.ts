import { test } from "node:test";
import assert from "node:assert/strict";
import { matchBoardSeats, outsideDirectors, primaryDocUrl, readRelatedPersons, readSearch, sameCompany } from "./formd.ts";

const search = {
  hits: {
    hits: [
      { _id: "0001803782-20-000004:primary_doc.xml", _source: { adsh: "0001803782-20-000004", ciks: ["0001803782"], display_names: ["Ramp Business Corp  (CIK 0001803782)"], form: "D", file_date: "2020-03-01" } },
      { _source: { adsh: "0001803782-26-000003", ciks: ["0001803782"], display_names: ["Ramp Business Corp  (CIK 0001803782)"], form: "D/A", file_date: "2026-02-01" } },
      { _source: { adsh: "x", ciks: ["1"], display_names: ["Other"], form: "10-K", file_date: "2026-05-01" } },
    ],
  },
};

const xml = `<edgarSubmission><primaryIssuer><cik>0001803782</cik><entityName>Ramp Business Corp</entityName></primaryIssuer>
<relatedPersonsList>
<relatedPersonInfo><relatedPersonName><firstName>Eric</firstName><lastName>Glyman</lastName></relatedPersonName><relatedPersonRelationshipList><relationship>Executive Officer</relationship><relationship>Director</relationship></relatedPersonRelationshipList><relationshipClarification></relationshipClarification></relatedPersonInfo>
<relatedPersonInfo><relatedPersonName><firstName>Keith</firstName><lastName>Rabois</lastName></relatedPersonName><relatedPersonRelationshipList><relationship>Director</relationship></relatedPersonRelationshipList><relationshipClarification>Partner, Founders Fund</relationshipClarification></relatedPersonInfo>
</relatedPersonsList></edgarSubmission>`;

test("search hits: Form D only, newest first, names cleaned", () => {
  const hits = readSearch(search);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].fileDate, "2026-02-01");
  assert.equal(hits[0].name, "Ramp Business Corp");
  assert.equal(primaryDocUrl(hits[1]), "https://www.sec.gov/Archives/edgar/data/1803782/000180378220000004/primary_doc.xml");
});

test("outside directors matched to one fund's contact", () => {
  const { issuer, persons } = readRelatedPersons(xml);
  assert.equal(issuer, "Ramp Business Corp");
  const outside = outsideDirectors(persons);
  assert.deepEqual(outside.map((p) => p.last), ["Rabois"]);
  const seats = matchBoardSeats(outside, [{ contactId: "P1", firmId: "F9", firmName: "Founders Fund", first: "Keith", last: "Rabois" }], { fileDate: "2026-02-01", url: "u" });
  assert.equal(seats[0].firmId, "F9");
  // The same name at two funds is not guessed.
  const two = matchBoardSeats(outside, [
    { contactId: "P1", firmId: "F9", firmName: "A", first: "Keith", last: "Rabois" },
    { contactId: "P2", firmId: "F8", firmName: "B", first: "keith", last: "rabois" },
  ], { fileDate: "", url: "" });
  assert.equal(two.length, 0);
});

test("the issuer must be the comparable", () => {
  assert.ok(sameCompany("Ramp Business Corp", "Ramp Business"));
  assert.ok(!sameCompany("Ramp Network Ltd", "Ramp Business"));
});
