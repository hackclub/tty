let held = null;

export async function ensureSchema() {
  if (!held) {
    const { default: pg } = await import("pg");
    held = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await held.connect();
    await held.query("SELECT pg_advisory_lock(727001)");
    held.connection.stream.unref();
  }
  await initialiseSchema();
}

async function initialiseSchema() {
  const { appStore } = await import("../server/app-store.mjs");
  const { adminStore } = await import("../server/admin-store.mjs");
  const { rsvpStore } = await import("../server/rsvp-store.mjs");
  const { identityStore } = await import("../server/identity-store.mjs");
  const { hackatimeStore } = await import("../server/hackatime-store.mjs");
  const { unifiedStore } = await import("../server/unified-store.mjs");
  const { prizeDb } = await import("../server/prize-store.mjs");
  const { getRates } = await import("../server/rates.mjs");
  const { roleFor } = await import("../server/roles.mjs");
  const { listTokens } = await import("../server/mcp/tokens.mjs");
  const { refreshRevokedSessions } = await import("../server/revoked-sessions.mjs");
  const { thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
  const { replayStore } = await import("../server/thesis-hours.mjs");
  const { trafficDb } = await import("../server/traffic.mjs");

  await rsvpStore.db();
  await appStore.db();
  await adminStore.db();
  await identityStore.db();
  await hackatimeStore.db();
  await unifiedStore.db();
  await prizeDb();
  await getRates();
  await roleFor("UFAKESCHEMA");
  await listTokens({ slackId: "UFAKESCHEMA" });
  await refreshRevokedSessions();
  await thesisAdminDb();
  await replayStore.claim("ufakeschema-init");
  await trafficDb();
}
