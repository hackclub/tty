import { parseArgs } from "node:util";
import { nudgeMessage, nudgeStats, sendNudges, waitingCount } from "../server/hackatime-nudge.mjs";
import { progressMessage, sendMakerDm } from "../server/maker-dm.mjs";

const { values } = parseArgs({ options: { apply: { type: "boolean" }, limit: { type: "string", default: "200" }, to: { type: "string" }, report: { type: "string" } } });
const limit = Number(values.limit);
const channel = process.env.SLACK_CHANNEL_ID;
if (!process.env.APP_URL || !channel) {
  console.error("error: set APP_URL and SLACK_CHANNEL_ID");
  process.exit(1);
}
if (!Number.isInteger(limit) || limit < 1) {
  console.error("error: --limit must be a whole number above 0");
  process.exit(1);
}

const messageFor = (slackId) => nudgeMessage({ appUrl: process.env.APP_URL, channel, slackId });
if (values.to) {
  const { text, blocks } = messageFor(values.to);
  console.log("test message:", (await sendMakerDm(values.to, text, { blocks, direct: true })).status);
  process.exit(0);
}

const summary = async () => {
  const stats = await nudgeStats();
  return `${stats.sent} sent, ${stats.failed} failed, ${await waitingCount()} waiting. since then ${stats.opened} pressed link, ${stats.linked} linked Hackatime, ${stats.started} made a project, ${stats.shipped} shipped, ${stats.unsubscribed} unsubscribed`;
};

console.log(await summary());
if (!values.apply) {
  console.log(`${JSON.stringify(messageFor("U0EXAMPLE"), null, 2)}\n\ndry run, pass --apply to send`);
  process.exit(0);
}

const total = Math.min(limit, await waitingCount());
const report = values.report ? await progressMessage(values.report) : async () => {};
await report(`TTY DMs: starting, ${total} to send`);
const result = await sendNudges({
  messageFor,
  limit,
  onProgress: ({ sent, failed }) => {
    if ((sent + failed) % 25) return;
    console.log(`sent ${sent}, failed ${failed}`);
    void report(`TTY DMs: ${sent} of ${total} sent${failed ? `, ${failed} failed` : ""}`);
  },
});
const ending = `${result.stopped ? `stopped (${result.stopped})` : "done"}: ${await summary()}`;
await new Promise((resolve) => setTimeout(resolve, 1500));
await report(`TTY DMs ${ending}`);
console.log(ending);
process.exit(0);
