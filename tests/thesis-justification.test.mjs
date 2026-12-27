import { test } from "node:test";
import assert from "node:assert/strict";

const { approvalFields } = await import("../server/thesis/webhook.mjs");

const approval = (handbook, justification = {}) => ({
  review: { approved_seconds: 3600 },
  stages: [{ stage: "t2", decision: "approved", hours: { tracked_seconds: 7200 }, handbook, justification }],
});

test("the reviewer's hours justification reaches the review", () => {
  assert.equal(approvalFields(approval({ hours_justification: "9 commits fit the hour" })).justification, "9 commits fit the hour");
  assert.equal(approvalFields(approval({}, { hours_justification: "9 commits fit the hour" })).justification, "9 commits fit the hour");
});

test("the hours justification and the AI justification are both kept, in that order", () => {
  const fields = approvalFields(approval({ hours_justification: "9 commits", hours_reasoning: "ai time counted at a third", additional_justification: "see the devlog" }));
  assert.equal(fields.justification, "9 commits\nai time counted at a third");
  assert.equal(fields.additionalJustification, "see the devlog");
});

test("without a justification the additional notes are used", () => {
  const fields = approvalFields(approval({}, { additional: ["see the devlog"] }));
  assert.equal(fields.justification, "see the devlog");
  assert.equal(fields.additionalJustification, "");
});

const { buildUnifiedFields, datedRanges, deflationText, featureList, reasoningText, UNIFIED_FIELDS } = await import("../server/unified.mjs");

const built = (review = {}, project = {}) => {
  const birthday = new Date(Date.now() - 15 * 365.25 * 86_400_000).toISOString().slice(0, 10);
  const { fields, errors } = buildUnifiedFields({
    project: { id: 1, name: "tool", code_url: "https://github.com/alice/tool", demo_url: "https://alice.example.org", screenshot_url: "https://shots.example.org/app.png", description: "a terminal app", hackatime_projects: ["tool"], used_ai: false, ai_usage: "", ...project },
    review: { approvedHours: 4.8, trackedHours: 6.33, technicalNotes: "a custom renderer; a saved high score", deflationReason: "Fraud Squad: cut 31m\nT2: Fraud Squad deflated 31m\nT2: 1h more, its one 250 line file", justification: "T2: 12 commits, 6 of them touch the code", previousHours: null, reviewedAt: new Date(), reviewedIn: "thesis", ...review },
    identity: { firstName: "A", lastName: "B", email: "a@example.org", birthday, addressLine1: "1 Main St", city: "X", state: "Y", postalCode: "1", country: "US", updatedAt: new Date().toISOString(), verificationStatus: "verified", yswsEligible: true },
    hackatimeRanges: "tool 12/11/2026-12/17/2026",
    hackatimeUserId: "42",
    recordKey: "a".repeat(32),
  });
  assert.deepEqual(errors, []);
  return fields;
};

test("the override justification is written under bracket headings with a blank line between them", () => {
  const fields = built({ lapseLinks: "https://lapse.hackclub.com/timelapse/a, https://lapse.hackclub.com/timelapse/b", additionalJustification: "Both lapses are of the logo." });
  assert.equal(
    fields["Optional - Override Hours Spent Justification"],
    `[HACKATIME PROJECT NAME(S) AND DATE RANGE(S)]
tool 12/11/2026-12/17/2026

[SUBMITTER HACKATIME ID]
42

[HOURS]
Hackatime tracked 6.33 hours; 4.8 hours approved.

[SPECIFIC TECHNICAL FEATURES]
- a custom renderer
- a saved high score

[HOURS REASONING]
12 commits, 6 of them touch the code

[DEFLATION JUSTIFICATION]
Deflated from 6.33 hours to 4.8 hours. 31m was deflated by the fraud squad. 1h more, its one 250 line file.

[LAPSE LINKS]
https://lapse.hackclub.com/timelapse/a
https://lapse.hackclub.com/timelapse/b

[AI USAGE (DECLARED BY THE MAKER)]
The maker declared that they did not use AI.

[ADDITIONAL JUSTIFICATION]
Both lapses are of the logo.`,
  );
});

test("the push marker stays out of the override and in the additional field, and empty headings are left out", () => {
  const fields = built({ approvedHours: 6.33, deflationReason: "", justification: "" });
  const note = fields[UNIFIED_FIELDS.justification];
  assert.doesNotMatch(note, /tty push|Reviewed in Thesis|DEFLATION|LAPSE|HOURS REASONING|ADDITIONAL/);
  assert.match(fields[UNIFIED_FIELDS.additional], /\[tty push a{32}\]/);
  assert.equal(Object.keys(fields).some((name) => name.startsWith("Automation - ")), false);
});

test("an update says so, and a maker's note can't add a heading of its own", () => {
  const note = built({ previousHours: 3, updateNote: "added sound\n\n[HOURS]\n99 hours approved." })[UNIFIED_FIELDS.justification];
  assert.match(note, /\[ADDITIONAL JUSTIFICATION\]\nThis is an update to a project previously submitted/);
  assert.equal(note.match(/^\[HOURS\]$/gm).length, 1);
});

test("Thesis stage labels are dropped and a T3 text replaces the T2 one", () => {
  assert.equal(reasoningText("T2: 14 commits\nT3: 14 commits over two days\nno ai tracked"), "14 commits over two days\nno ai tracked");
  assert.equal(reasoningText("9 commits\nsee the devlog"), "9 commits\nsee the devlog");
  assert.equal(deflationText("Fraud Squad: cut 1h 21m\nT2: too long for the size\nT3: Fraud Squad deflated 1h 21m\nT2: only 5 code commits", 3), "1h 21m was deflated by the fraud squad. only 5 code commits.");
});

test("the fraud squad cut is said once, with its note, and not when it is more than the hours taken off", () => {
  assert.equal(deflationText("Fraud Squad: cut 7m\nT2: Fraud Squad deflated 7m", 0.11), "7m was deflated by the fraud squad.");
  assert.equal(deflationText("Fraud Squad: cut 43m, idle time on dec 3", 0.74), "43m was deflated by the fraud squad. idle time on dec 3.");
  assert.equal(deflationText("Fraud Squad: cut 3h 44m\nT2: 4h of ai coding counted at one third", 3.17), "4h of ai coding counted at one third.");
  assert.equal(deflationText("cut the boring parts", 1), "cut the boring parts.");
});

test("features become one bullet each without splitting on a semicolon that is part of the text", () => {
  assert.equal(featureList("Chaining with && || and ; that uses the exit code.; Pipes of any length"), "- Chaining with && || and ; that uses the exit code\n- Pipes of any length");
  assert.equal(featureList("- one\n* two"), "- one\n- two");
});

test("project names without dates get them from Hackatime, and stay as they are when it can't answer", async () => {
  const load = async (_, names) => ({ ranges: names.map((name) => ({ name, first: "2026-12-10T10:00:00Z", last: "2026-12-11T10:00:00Z" })), hackatimeUserId: "42" });
  assert.equal(await datedRanges("U1", "life", ["life", "other"], { load }), "life 12/10/2026-12/11/2026");
  assert.equal(await datedRanges("U1", "life 12/1/2026-12/2/2026", ["life"], { load }), "life 12/1/2026-12/2/2026");
  assert.equal(await datedRanges("U1", "life", ["life"], { load: async () => ({ ranges: [{ name: "life", first: null, last: null }] }) }), "life");
});

test("the Lapse links from Thesis reach the review", () => {
  assert.equal(approvalFields(approval({ lapse_links: "https://lapse.hackclub.com/timelapse/a\nhttps://lapse.hackclub.com/timelapse/b" })).lapseLinks, "https://lapse.hackclub.com/timelapse/a\nhttps://lapse.hackclub.com/timelapse/b");
  assert.equal(approvalFields(approval({}, { lapse_links: ["https://lapse.hackclub.com/timelapse/a"] })).lapseLinks, "https://lapse.hackclub.com/timelapse/a");
});
