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
