import { test } from "node:test";
import assert from "node:assert/strict";
import { boardSeatsFromOfficers, pickCompany, readCompanySearch, readDirectors, splitOfficerName } from "./companies-house.ts";

test("company search: the comparable's company, active first", () => {
  const found = readCompanySearch({ items: [
    { company_number: "1", title: "UPFLOW LTD", company_status: "dissolved" },
    { company_number: "2", title: "UPFLOW LIMITED", company_status: "active" },
    { company_number: "3", title: "UPFLOW GROUP LTD", company_status: "active" },
  ] });
  assert.equal(pickCompany(found, "Upflow")?.number, "2");
});

test("current directors only, names read", () => {
  assert.deepEqual(splitOfficerName("O'BRIEN, Mary-Ann Jane"), { first: "Mary-Ann", last: "O'Brien" });
  const d = readDirectors({ items: [
    { name: "RABOIS, Keith", officer_role: "director" },
    { name: "OLD, Gone", officer_role: "director", resigned_on: "2024-01-01" },
    { name: "SEC, Retary", officer_role: "secretary" },
    { name: "SOME HOLDINGS LTD", officer_role: "corporate-director" },
  ] });
  assert.deepEqual(d.map((p) => p.last), ["Rabois"]);
  const seats = boardSeatsFromOfficers(d, [{ contactId: "P1", firmId: "F9", firmName: "Founders Fund", first: "keith", last: "RABOIS" }], "2");
  assert.equal(seats[0].firmId, "F9");
  assert.ok(seats[0].source.startsWith("UK Companies House"));
});
