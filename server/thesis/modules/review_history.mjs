import { adminStore } from "../../admin-store.mjs";
import { LIST_QUERY, invalid } from "../fields.mjs";
import { exportHistory } from "../history.mjs";

const encode = (record) => Buffer.from(JSON.stringify({ p: Number(record.external_id), v: record.version })).toString("base64url");

function decode(cursor) {
  if (cursor === undefined) return null;
  try {
    const { p, v } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Number.isSafeInteger(p) && p >= 1 && Number.isSafeInteger(v) && v >= 1) return { project: p, version: v };
  } catch {}
  throw invalid("Cursor is not valid.", "cursor");
}

export async function historyPage(db, { cursor = null, limit = 50, includeFake = false } = {}) {
  const records = [];
  const startAfter = cursor ? cursor.project - 1 : 0;
  for await (const record of exportHistory(db, { includeFake, startAfter })) {
    if (cursor && Number(record.external_id) === cursor.project && record.version <= cursor.version) continue;
    if (records.length === limit) return { records, next_cursor: encode(records[records.length - 1]) };
    records.push(record);
  }
  return { records, next_cursor: null };
}

export default [
  {
    method: "GET",
    pattern: "/review-history",
    module: "review_history",
    action: "list",
    noSystem: true,
    query: LIST_QUERY,
    async handler(ctx) {
      const db = await adminStore.db();
      return historyPage(db, { cursor: decode(ctx.query.cursor), limit: ctx.query.limit, includeFake: process.env.NODE_ENV !== "production" });
    },
  },
];
