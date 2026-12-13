import "./load-env.mjs";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function assertLocalDatabase(label) {
  const refuse = (message) => {
    console.error(`${label}: ${message}`);
    process.exit(1);
  };
  if (process.env.NODE_ENV === "production") refuse("refusing to run with NODE_ENV=production");
  if (process.env.TTY_TEST_DB_OK === "1") return;
  if (!process.env.DATABASE_URL) refuse("DATABASE_URL is not set");
  let host = "";
  try {
    host = new URL(process.env.DATABASE_URL).hostname;
  } catch {
    refuse("DATABASE_URL is not a valid URL");
  }
  if (!LOCAL_HOSTS.has(host)) refuse("refusing to run: DATABASE_URL does not point at localhost or 127.0.0.1 (set TTY_TEST_DB_OK=1 to override)");
}
