import { AirtableError, airtableRequest } from "./airtable.mjs";
import { appStore } from "./app-store.mjs";
import { identityFor } from "./identity-store.mjs";
import { rsvpStore } from "./rsvp-store.mjs";
import { isBanned } from "./session.mjs";
import { unifiedConfig } from "./unified.mjs";

const TICK_MS = 5 * 60_000;
const BATCH = 10; // Airtable's limit per request

export function mailingListConfig() {
  const { apiKey, baseId } = unifiedConfig();
  const tableId = (process.env.SIGNUPS_TABLE_ID ?? "").trim();
  const listId = (process.env.LOOPS_LIST_ID ?? "").trim();
  return { apiKey, baseId, tableId, listId, on: Boolean(apiKey && baseId && tableId && listId) };
}

async function push(config, people) {
  try {
    await airtableRequest({
      apiKey: config.apiKey,
      baseId: config.baseId,
      table: config.tableId,
      method: "PATCH",
      body: {
        performUpsert: { fieldsToMergeOn: ["Slack ID"] },
        records: people.map((p) => ({
          fields: {
            "Slack ID": p.slackId,
            "First Name": p.firstName,
            Email: p.email,
            "Loops - ttySignUpAt": p.at.toISOString(),
            "Loops List - TTY": config.listId,
          },
        })),
      },
    });
    return people.map((p) => p.slackId);
  } catch (err) {
    if (!(err instanceof AirtableError) || err.status !== 422) throw err;
    // one bad row rejects the whole batch, so send them one at a time
    if (people.length > 1) {
      const sent = [];
      for (const person of people) sent.push(...(await push(config, [person])));
      return sent;
    }
    console.warn(`mailing list: Airtable refused ${people[0].slackId} (${err.type || err.status})`);
    return [];
  }
}

// shortcut: each signup is sent once, so a later email change isn't; compare identities.updated_at if that matters
export async function syncMailingList(config = mailingListConfig(), { only = null } = {}) {
  if (!config.on) return 0;
  const pool = await rsvpStore.db();
  await appStore.db();
  const lock = await pool.connect();
  try {
    // two pods upserting the same person at once would create them twice
    const { rows: got } = await lock.query("SELECT pg_try_advisory_lock(hashtext('tty-mailing-list')) AS got");
    if (!got[0].got) return 0;
    const { rows } = await pool.query(
      `SELECT slack_id, at FROM rsvps r
       WHERE mailing_synced_at IS NULL
         AND CASE WHEN $1::text[] IS NULL THEN slack_id NOT LIKE 'UFAKE%' ELSE slack_id = ANY($1) END
         AND NOT EXISTS (SELECT 1 FROM bans b WHERE b.slack_id = r.slack_id AND b.lifted_at IS NULL)
       ORDER BY at`,
      [only],
    );
    let total = 0;
    let people = [];
    const flush = async () => {
      if (!people.length) return;
      const sent = await push(config, people);
      await pool.query("UPDATE rsvps SET mailing_synced_at = now() WHERE slack_id = ANY($1)", [sent]);
      total += sent.length;
      people = [];
    };
    for (const row of rows) {
      if (isBanned(row.slack_id)) continue;
      const identity = await identityFor(row.slack_id);
      if (!identity?.email) continue;
      people.push({ slackId: row.slack_id, at: row.at, email: identity.email, firstName: identity.firstName ?? "" });
      if (people.length === BATCH) await flush();
    }
    await flush();
    return total;
  } finally {
    // closing the connection also frees the lock
    lock.release(true);
  }
}

let running = false;

async function tick() {
  if (running || !process.env.DATABASE_URL) return;
  running = true;
  try {
    const sent = await syncMailingList();
    if (sent) console.log(`mailing list: sent ${sent} signups to Airtable`);
  } catch (err) {
    // Airtable messages can quote the row, so log only the status
    console.error(`mailing list: sync failed (${err?.status ?? err?.code ?? err?.name ?? "error"})`);
  } finally {
    running = false;
  }
}

export function startMailingListWorker() {
  setInterval(tick, TICK_MS).unref();
  void tick();
}
