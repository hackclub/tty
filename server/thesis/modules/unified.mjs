import { StoreError } from "../../app-store.mjs";
import { retryUnifiedPush } from "../../unified.mjs";
import { unifiedStore } from "../../unified-store.mjs";
import { choice, notFound } from "../fields.mjs";
import { pageBody } from "../shape.mjs";

const STATUSES = ["pending", "sending", "sent", "dry_run", "failed", "cancelled"];

const shape = ({ payload, ...p }) => ({
  project_id: p.projectId,
  project_title: p.projectName,
  status: p.status,
  attempts: p.attempts,
  last_error: p.lastError ?? "",
  airtable_record_id: p.airtableRecordId ?? null,
  next_attempt_at: p.nextAttemptAt,
  sent_at: p.sentAt,
});

export default [
  {
    method: "GET",
    pattern: "/unified",
    module: "unified",
    action: "list",
    list: true,
    query: { status: choice(STATUSES, { required: false }) },
    async handler(ctx) {
      const all = (await unifiedStore.list(1000)).filter((p) => !ctx.query.status || p.status === ctx.query.status);
      const page = all.slice(ctx.page.offset, ctx.page.offset + ctx.page.limit);
      return pageBody(page.map(shape), { ...ctx.page, total: all.length });
    },
  },
  {
    method: "POST",
    pattern: "/unified/:project_id/retry",
    module: "unified",
    action: "retry",
    body: {},
    async handler(ctx) {
      const id = ctx.params.project_id;
      if (!/^[1-9]\d{0,17}$/.test(id)) throw notFound("No such project.");
      if (!(await unifiedStore.get(id))) throw notFound("That project has no queued push.");
      const push = await retryUnifiedPush(id);
      if (!push) throw new StoreError(409, "Nothing to retry: a push is running right now.");
      ctx.audit = { target: `project:${id}`, details: {} };
      return { push: shape(push) };
    },
  },
];
