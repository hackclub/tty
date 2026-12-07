import { report } from "../server/env-check.mjs";

const result = await report();
const width = Math.max(...result.features.flatMap((f) => f.variables.map((v) => v.name.length)));
for (const feature of result.features) {
  console.log(`\n${feature.name}`);
  for (const v of feature.variables) {
    const state = v.state === "invalid" ? `invalid, ${v.problem}` : v.state === "unset" ? "unset (optional)" : v.state;
    const note = v.state === "set" || v.state === "unset" ? "" : `  --> ${v.breaks}`;
    console.log(`  ${v.name.padEnd(width)}  ${state}${note}`);
  }
}
console.log(`\ndatabase connection: ${result.database.detail}`);
if (result.security.length) {
  console.log("\nsecurity problems");
  for (const problem of result.security) console.log(`  ${problem}`);
}
const bad = result.features.flatMap((f) => f.variables).filter((v) => v.state === "invalid").length;
process.exit(result.security.length || bad ? 1 : 0);
