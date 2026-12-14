import { listFailedThesisShips, retryThesisShip, thesisShipFor } from "../ship-queue.mjs";
import { notFound } from "../fields.mjs";
import { iso, pageBody } from "../shape.mjs";

const shape = (ship, name) => ({
  project_id: String(ship.project_id),
  project_title: name ?? "",
  status: ship.status,
  attempts: ship.attempts,
  last_error: ship.last_error ?? "",
  next_attempt_at: iso(ship.next_attempt_at),
  updated_at: iso(ship.updated_at),
});

export default [
  {
    method: "GET",
    pattern: "/submissions/failed",
    module: "submissions",
    action: "list",
    list: true,
    async handler(ctx) {
      const { rows, total } = await listFailedThesisShips(ctx.page);
      return pageBody(rows.map((r) => shape({ ...r, status: "failed" }, r.project_name)), { ...ctx.page, total });
    },
  },
  {
    method: "POST",
    pattern: "/submissions/:project_id/retry",
    module: "submissions",
    action: "retry",
    body: {},
    async handler(ctx) {
      const id = ctx.params.project_id;
      if (!/^[1-9]\d{0,17}$/.test(id)) throw notFound("No such project.");
      if (!(await thesisShipFor(id))) throw notFound("That project has no queued ship.");
      const requeued = Boolean(await retryThesisShip(id));
      const ship = await thesisShipFor(id);
      ctx.audit = { target: `project:${id}`, details: { requeued } };
      return { ship: shape(ship), requeued };
    },
  },
];
