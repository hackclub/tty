export const THESIS_SCHEMA = `
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS thesis_sequence integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS thesis_ship_id text,
  ADD COLUMN IF NOT EXISTS thesis_stage text,
  ADD COLUMN IF NOT EXISTS thesis_phase text,
  ADD COLUMN IF NOT EXISTS permanently_rejected boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS thesis_ships (
  project_id bigint PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  cycle integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  ship_id text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS thesis_ships_due ON thesis_ships (status, next_attempt_at);
CREATE TABLE IF NOT EXISTS thesis_deliveries (
  delivery_id text PRIMARY KEY,
  event text NOT NULL,
  ship_id text,
  project_id bigint,
  sequence integer,
  status text NOT NULL,
  error text NOT NULL DEFAULT '',
  received_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);
`;

const state = globalThis;

export function ensureThesisSchema(pool) {
  state.__ttyThesisSchema ??= pool
    .query(THESIS_SCHEMA)
    .then(() => {})
    .catch((err) => {
      state.__ttyThesisSchema = null;
      throw err;
    });
  return state.__ttyThesisSchema;
}
