import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { ingestConfig } from "../server/thesis/ingest.mjs";
import { exportHistory, postHistory } from "../server/thesis/history.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const known = new Set(["--include-fake", "--post", "--help"]);
const unknown = [...flags].filter((flag) => !known.has(flag));
const positional = args.filter((arg) => !arg.startsWith("--"));

if (flags.has("--help") || unknown.length || positional.length > 1) {
  console.error("usage: thesis-export-reviews.mjs [file] [--include-fake] [--post]");
  process.exit(unknown.length || positional.length > 1 ? 2 : 0);
}

const target = positional[0] ?? null;
const config = ingestConfig();
if (flags.has("--post") && config.missing.length) {
  console.error(`error: ${config.missing.join(", ")} not set`);
  process.exit(2);
}

const { adminStore } = await import("../server/admin-store.mjs");
const db = await adminStore.db();
const lines = [];
for await (const record of exportHistory(db, { includeFake: flags.has("--include-fake") })) lines.push(JSON.stringify(record));

const out = target ? createWriteStream(target) : process.stdout;
for (const line of lines) if (!out.write(`${line}\n`)) await once(out, "drain");
if (target) {
  out.end();
  await once(out, "finish");
}
console.error(`${lines.length} versions ${target ? `written to ${target}` : "written"}`);

let failed = false;
if (flags.has("--post")) {
  try {
    const totals = await postHistory(lines, config, {
      onAnswer: (answer) => console.error(`chunk: imported ${answer.imported}, skipped ${answer.skipped}, failed ${answer.failed}`),
    });
    console.error(`imported ${totals.imported}, skipped ${totals.skipped}, failed ${totals.failed}`);
    for (const error of totals.errors) console.error(`line ${error.line} ${error.external_id ?? ""} v${error.version ?? ""}: ${error.error}${error.field ? ` (${error.field})` : ""}`);
    failed = totals.failed > 0;
  } catch (err) {
    console.error(`error: ${err.message}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
