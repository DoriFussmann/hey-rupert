import assert from "node:assert/strict";
import { test } from "node:test";
import { EMAIL_TEMPLATES, WELCOME_EMAIL_KEY, renderEmail, unknownTokens } from "./email-templates.ts";
import { cleanTeam, listNames, personalize, personPlaceholders, teamDraftProblem, teamNote, TEAM_MAX } from "./welcome-team.ts";

const person = (first_name: string, email: string, last_name = "Lee") => ({ first_name, last_name, email });

test("cleanTeam: empty rows dropped, emails lower-cased, bad rows refused", () => {
  assert.deepEqual(cleanTeam("maya@acme.com", undefined), { ok: true, team: [] });
  assert.deepEqual(cleanTeam("maya@acme.com", [person("", "", ""), person(" Ben ", " Ben@Acme.com ")]), {
    ok: true,
    team: [{ first_name: "Ben", last_name: "Lee", email: "ben@acme.com" }],
  });
  const refused = (team: Parameters<typeof cleanTeam>[1], signer = "maya@acme.com") => {
    const result = cleanTeam(signer, team);
    return result.ok ? null : result.error;
  };
  assert.match(refused([person("Ben", "")])!, /needs a first name/);
  assert.match(refused([person("Ben", "ben@acme")])!, /not a valid email/);
  assert.match(refused([person("Ben", "MAYA@acme.com")], " Maya@Acme.com ")!, /signer's email/);
  assert.match(refused([person("Ben", "ben@acme.com"), person("Cal", "BEN@acme.com")])!, /listed twice/);
  assert.match(refused(Array.from({ length: TEAM_MAX + 1 }, (_, i) => person("P", `p${i}@acme.com`)))!, /up to/);
});

test("names and the team note", () => {
  assert.equal(listNames(["Ana"]), "Ana");
  assert.equal(listNames(["Ana", "Ben"]), "Ana and Ben");
  assert.equal(listNames(["Ana", " Ben ", "", "Cal"]), "Ana, Ben and Cal");
  assert.equal(teamNote("signer", { signerFirstName: "Maya", viewerFirstNames: [] }), "", "alone: no note");
  assert.match(teamNote("signer", { signerFirstName: "Maya", viewerFirstNames: ["Ben", "Cal"] }), /given Ben and Cal access.*only you can confirm/);
  assert.match(teamNote("viewer", { signerFirstName: "Maya", viewerFirstNames: ["Ben"] }), /Maya is the one who confirms/);
  assert.match(teamNote("viewer", { signerFirstName: " ", viewerFirstNames: ["Ben"] }), /Your colleague is the one/);
});

const template = EMAIL_TEMPLATES.find((item) => item.key === WELCOME_EMAIL_KEY)!;
const base = { company: "Acme", link_expires: "Dec 30, 2026", portal_host: "heyrupert.com", signature: "Dori" };

test("the default welcome email uses only its own fill-ins, and one person's has no placeholder left", () => {
  assert.deepEqual(unknownTokens(`${template.subject}\n${template.body}`, template.tokens), []);
  const one = renderEmail(template, { ...base, greeting: "Hi Maya,", first_name: "Maya", setup_link: "https://heyrupert.com/auth/setup?token=a", login_email: "maya@acme.com", team_note: "" });
  assert.doesNotMatch(one.body, /\{[a-z_]+\}/);
  assert.doesNotMatch(one.body, /\n{3,}/, "the empty team note leaves no gap");
});

test("a team draft is filled in per person: own name, link, login and note", () => {
  const draft = renderEmail(template, { ...base, ...personPlaceholders() }).body;
  for (const token of ["{greeting}", "{first_name}", "{setup_link}", "{link_expires}", "{login_email}", "{team_note}"]) assert.ok(draft.includes(token), token);
  assert.equal(teamDraftProblem(template.subject, draft), null);

  const team = { signerFirstName: "Maya", viewerFirstNames: ["Ben", "Cal"] };
  const signer = personalize(draft, { role: "signer", firstName: "Maya", email: "maya@acme.com", setupUrl: "https://heyrupert.com/auth/setup?token=AAA", linkExpires: "Dec 30, 2026" }, team);
  const viewer = personalize(draft, { role: "viewer", firstName: "Ben", email: "ben@acme.com", setupUrl: "https://heyrupert.com/auth/setup?token=BBB", linkExpires: "Jan 2, 2027" }, team);
  for (const text of [signer, viewer]) assert.doesNotMatch(text, /\{[a-z_]+\}/);
  assert.ok(signer.startsWith("Hi Maya,") && viewer.startsWith("Hi Ben,"));
  assert.ok(signer.includes("token=AAA") && !signer.includes("token=BBB"));
  assert.ok(viewer.includes("token=BBB") && !viewer.includes("token=AAA"), "nobody gets someone else's link");
  assert.ok(viewer.includes("with ben@acme.com") && !viewer.includes("maya@acme.com"));
  assert.match(signer, /given Ben and Cal access/);
  assert.match(viewer, /Maya is the one who confirms/);
  assert.ok(viewer.includes("Thanks again, Ben."));
  assert.ok(signer.includes("valid until Dec 30, 2026") && viewer.includes("valid until Jan 2, 2027"), "each link's own expiry");
  assert.equal(personalize("Welcome {first_name}", { role: "viewer", firstName: "Ben", email: "b@a.co", setupUrl: "U", linkExpires: "D" }, team), "Welcome Ben", "the subject is filled in the same way");
});

test("no first name, and other curly words are left alone", () => {
  const text = personalize("{greeting}\n\n\n\n{team_note}\n\nSee {portal_link} and {setup_link}", { role: "signer", firstName: " ", email: "a@b.co", setupUrl: "URL", linkExpires: "D" }, { signerFirstName: "", viewerFirstNames: [] });
  assert.equal(text, "Hi,\n\nSee {portal_link} and URL");
});

test("a team draft can't be sent without the link placeholder, or with a link written out", () => {
  assert.match(teamDraftProblem("", "x {setup_link}")!, /Write the subject/);
  assert.match(teamDraftProblem("S", "Hi {greeting}")!, /no \{setup_link\}/);
  assert.match(teamDraftProblem("S", "{setup_link} https://heyrupert.com/auth/setup?token=AAA")!, /written out/);
  assert.equal(teamDraftProblem("S", "{setup_link} and https://heyrupert.com/login"), null);
});
