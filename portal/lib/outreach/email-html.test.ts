import assert from "node:assert/strict";
import { test } from "node:test";
import { markEmailFields, pastedEmailHtml, canonicalEmailHtml, comparableEmailHtml, emailHtmlToText, fillEmailHtml, fromInstantlyVariables, parseEmailHtml, withFooterHtml } from "./email-html.ts";

// Instantly's own HTML for Argentl's first email (Weekly Readiness, 2026-12-11), shortened.
const INSTANTLY =
  '<div dir="ltr">Hi {{firstName}},</div><div><br /></div><div dir="ltr">Three things:</div><ul><li><div dir="ltr">Our AI calls the customer</div></li><li><div dir="ltr">We have two live customers. One collected 28%</div></li></ul><div><br /></div><div dir="ltr">Would you like to see the deck?</div><div dir="ltr">Nabil</div>';

test("Instantly's HTML reads as lines and a real list, attributes and the div inside li dropped", () => {
  assert.equal(
    canonicalEmailHtml(INSTANTLY),
    "<div>Hi {{firstName}},</div><div><br /></div><div>Three things:</div><ul><li>Our AI calls the customer</li><li>We have two live customers. One collected 28%</li></ul><div><br /></div><div>Would you like to see the deck?</div><div>Nabil</div>",
  );
});

test("the canonical form is stable: writing it again changes nothing", () => {
  const once = canonicalEmailHtml(INSTANTLY);
  assert.equal(canonicalEmailHtml(once), once);
});

test("text: a line per line, list items as bullets", () => {
  assert.equal(emailHtmlToText(INSTANTLY), "Hi {{firstName}},\n\nThree things:\n• Our AI calls the customer\n• We have two live customers. One collected 28%\n\nWould you like to see the deck?\nNabil");
});

test("line breaks: a trailing <br> adds nothing, two make an empty line, bare text is a line", () => {
  assert.equal(canonicalEmailHtml("<div>a<br></div><div>b<br><br>c</div>"), "<div>a</div><div>b</div><div><br /></div><div>c</div>");
  assert.equal(canonicalEmailHtml("a<br/>b"), "<div>a</div><div>b</div>");
  assert.equal(canonicalEmailHtml("<div><div>nested</div></div>"), "<div>nested</div>");
  assert.equal(canonicalEmailHtml("<div><br></div><div>x</div><div><br></div>"), "<div>x</div>");
});

test("formatting: b/strong, i/em, u, links; span styles; other tags unwrapped; scripts dropped", () => {
  assert.equal(
    canonicalEmailHtml('<div><b>Bold</b> and <i>it</i> <u>un</u> <a href="https://x.co/a?b=1&amp;c=2" target="_blank">link</a></div>'),
    '<div><strong>Bold</strong> and <em>it</em> <u>un</u> <a href="https://x.co/a?b=1&amp;c=2">link</a></div>',
  );
  assert.equal(canonicalEmailHtml('<div><span style="font-weight: 700">B</span><font color="red">plain</font></div>'), "<div><strong>B</strong>plain</div>");
  assert.equal(canonicalEmailHtml('<div>a<script>alert(1)</script><a href="javascript:alert(1)">x</a></div>'), "<div>ax</div>");
  assert.equal(canonicalEmailHtml("<div><b>one</b><b> two</b></div>"), "<div><strong>one two</strong></div>");
});

test("entities and spaces: decoded, nbsp as a space, runs collapsed, text escaped again", () => {
  assert.equal(canonicalEmailHtml("<div>R&amp;D&nbsp;&nbsp;team   &lt;here&gt;</div>"), "<div>R&amp;D team &lt;here&gt;</div>");
});

test("plain text: one line per line", () => {
  assert.equal(canonicalEmailHtml("Hi,\n\nTwo < three\n"), "<div>Hi,</div><div><br /></div><div>Two &lt; three</div>");
});

test("ordered lists and text", () => {
  assert.equal(canonicalEmailHtml("<ol><li>a</li><li><b>b</b></li></ol>"), "<ol><li>a</li><li><strong>b</strong></li></ol>");
  assert.equal(emailHtmlToText("<ol><li>a</li><li>b</li></ol>"), "1. a\n2. b");
  assert.equal(canonicalEmailHtml("<ul></ul><div>x</div>"), "<div>x</div>");
});

test("comparable form: same email whatever wrote it; a real difference shows", () => {
  const ours = "<div>Hi {{firstName}},</div><div><br /></div><ul><li>One</li></ul><div>Nabil</div>";
  const theirs = '<div dir="ltr">Hi {{firstName}},</div><div><br></div><ul><li><div dir="ltr">One</div></li></ul><div dir="ltr">Nabil</div>';
  assert.equal(comparableEmailHtml(ours), comparableEmailHtml(theirs));
  assert.notEqual(comparableEmailHtml(ours), comparableEmailHtml("<div>Hi {{firstName}},</div><div><br /></div><div>• One</div><div>Nabil</div>"));
  assert.notEqual(comparableEmailHtml(ours), comparableEmailHtml(ours.replace("<div><br /></div>", "")));
  assert.notEqual(comparableEmailHtml("<div>a</div><div>b</div>"), comparableEmailHtml("<p>a</p><p>b</p>"));
  assert.notEqual(comparableEmailHtml("<div>a</div>"), comparableEmailHtml("<div><b>a</b></div>"));
});

test("footer: an empty line, then its lines", () => {
  assert.equal(withFooterHtml("<div>Nabil</div>", "Tell me and I won't follow up.\n1 Main St"), "<div>Nabil</div><div><br /></div><div>Tell me and I won't follow up.</div><div>1 Main St</div>");
  assert.equal(withFooterHtml("<div>Nabil</div>", "  "), "<div>Nabil</div>");
});

test("fill: values escaped; a preview marks filled and missing fields", () => {
  assert.equal(fillEmailHtml("<div>Hi {{first_name}} at {{fund_name}}</div>", { first_name: "A&B" }), "<div>Hi A&amp;B at {{fund_name}}</div>");
  assert.equal(fillEmailHtml("<div>{{first_name}} {{focus}}</div>", { first_name: "<x>" }, { mark: true, missing: () => "[none]" }), '<div><mark>&lt;x&gt;</mark> <mark data-missing="">[none]</mark></div>');
});

test("Instantly's variables back to Rupert's fields", () => {
  assert.equal(fromInstantlyVariables("Hi {{firstName}} at {{companyName}}, {{backed_company}} {{focus}}"), "Hi {{first_name}} at {{fund_name}}, {{backed_company}} {{focus}}");
});

test("blocks keep where a <p> was", () => {
  assert.deepEqual(parseEmailHtml("<p>a</p>"), [{ type: "line", inlines: [{ text: "a" }], p: true }]);
});

test("a paste: paragraphs keep their spacing; Google Docs' not-bold wrapper is not bold", () => {
  assert.equal(pastedEmailHtml("<p>One</p><p>Two</p><ul><li>a</li></ul>"), "<div>One</div><div><br /></div><div>Two</div><div><br /></div><ul><li>a</li></ul>");
  assert.equal(pastedEmailHtml('<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p><span style="font-weight:400">Plain</span> <span style="font-weight:700">Bold</span></p></b>'), "<div>Plain <strong>Bold</strong></div>");
});

test("a field inside a link's address: filled with quotes escaped, never wrapped in a tag", () => {
  const html = canonicalEmailHtml('<div><a href="https://x.co/?f={{fund_name}}">{{fund_name}}</a></div>');
  assert.equal(fillEmailHtml(html, { fund_name: 'A" onmouseover="x' }, { mark: true }), '<div><a href="https://x.co/?f=A&quot; onmouseover=&quot;x"><mark>A" onmouseover="x</mark></a></div>');
  assert.equal(markEmailFields(html), '<div><a href="https://x.co/?f={{fund_name}}"><mark>{{fund_name}}</mark></a></div>');
});

test("never a false identical: what the canonical form can't keep is named, and a blank nbsp line is a line", async () => {
  const { emailHtmlLoss } = await import("./email-html.ts");
  const { sameEmailBody, compareCampaignCopy } = await import("./copy-diff.ts");
  assert.equal(canonicalEmailHtml("<div>a</div><div>&nbsp;</div><div>b</div>"), "<div>a</div><div><br /></div><div>b</div>");
  assert.equal(sameEmailBody("<div>a</div><div>&nbsp;</div><div>b</div>", "<div>a</div><div>b</div>"), false);
  for (const odd of ["<h1>a</h1>", "<blockquote>a</blockquote>", '<div style="text-align:center;color:red">a</div>', "<div><s>a</s></div>", "<div>a<sup>2</sup></div>", '<div>a</div><img src="https://x.co/i.png">', "<div>a</div><hr>", "<table><tr><td>a</td></tr></table>", '<div><a href="{{link}}">a</a></div>', "<div>a&nbsp;&nbsp;&nbsp;b</div>", "<ul><li>a<br>b</li></ul>", "<ul><li>a<ul><li>b</li></ul></li></ul>", '<div><font color="red">a</font></div>']) {
    assert.ok(emailHtmlLoss(odd).length > 0, odd);
    assert.equal(sameEmailBody(odd, canonicalEmailHtml(odd)), false, odd);
  }
  for (const fine of ['<div dir="ltr">a <b>b</b></div><ul><li><div dir="ltr">c</div></li></ul>', '<div><span style="font-weight:700">a</span> <a href="https://x.co" target="_blank" rel="noopener">l</a></div>', "plain\ntext"]) {
    assert.deepEqual(emailHtmlLoss(fine), [], fine);
  }
  const step = (subject: string) => ({ subject, body: "<div>a</div>" });
  assert.deepEqual(compareCampaignCopy([step("Quick question")], [{ variants: [step("Quickquestion")] }], { optOutLine: "", postalAddress: "" })[0].labels, ["Subject differs"]);
});

test("stable and exact: writing the canonical form twice changes nothing; entities decode once; text is never read as HTML", async () => {
  const { textLinesHtml } = await import("./email-html.ts");
  for (const odd of ["<div>a <b> </b> b</div>", '<div>x <a href="https://x.co">link </a></div>', "<div> a  <i>b </i> </div>"]) {
    const once = canonicalEmailHtml(odd);
    assert.equal(canonicalEmailHtml(once), once, odd);
  }
  assert.equal(canonicalEmailHtml("<div>caf&eacute; &pound;5 &euro; &copy; &#38;lt;</div>"), "<div>café £5 € © &amp;lt;</div>");
  assert.equal(textLinesHtml("Email me <john@x.com>\nline two &amp; three"), "<div>Email me &lt;john@x.com&gt;</div><div>line two &amp;amp; three</div>");
});
