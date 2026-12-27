export const REVIEWED_FIELDS = ["name", "description", "code_url", "demo_url", "screenshot_url", "hackatime_projects", "used_ai", "ai_usage", "challenge_slug"];

export const approvedSnapshot = (table = "", reviewedAt = `${table}reviewed_at`) => `jsonb_build_object(${REVIEWED_FIELDS.map((field) => `'${field}', ${table}${field}`).join(", ")}, 'reviewed_at', ${reviewedAt})`;

export const REVIEW_SCHEMA = `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'projects'::regclass AND conname = 'projects_status_check' AND pg_get_constraintdef(oid) LIKE '%changes%'
  ) THEN
    ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_status_check;
    ALTER TABLE projects ADD CONSTRAINT projects_status_check CHECK (status IN ('building', 'submitted', 'changes', 'approved', 'rejected'));
  END IF;
END $$;
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_stage text CHECK (review_stage IN ('t1', 't2')),
  ADD COLUMN IF NOT EXISTS tracked_hours numeric(8, 2),
  ADD COLUMN IF NOT EXISTS maker_note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewer_slack_id text,
  ADD COLUMN IF NOT EXISTS review_claimed_by text,
  ADD COLUMN IF NOT EXISTS review_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_snapshot jsonb;
CREATE INDEX IF NOT EXISTS projects_queue ON projects (status, review_stage, submitted_at);
CREATE OR REPLACE FUNCTION projects_on_ship() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.status = 'submitted' AND OLD.status IN ('building', 'changes') THEN
    NEW.submitted_at := now();
    NEW.review_stage := 't1';
    NEW.maker_note := '';
    NEW.review_claimed_by := NULL;
    NEW.review_claimed_at := NULL;
  END IF;
  RETURN NEW;
END
$fn$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'projects_on_ship' AND tgrelid = 'projects'::regclass) THEN
    CREATE TRIGGER projects_on_ship BEFORE UPDATE OF status ON projects FOR EACH ROW EXECUTE FUNCTION projects_on_ship();
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS project_reviews (
  id bigserial PRIMARY KEY,
  project_id bigint REFERENCES projects(id) ON DELETE SET NULL,
  stage text NOT NULL CHECK (stage IN ('t1', 't2')),
  reviewer_slack_id text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'changes', 'rejected', 'returned', 'reverted')),
  tracked_hours numeric(8, 2),
  approved_hours numeric(8, 2) CHECK (approved_hours >= 0),
  checklist jsonb NOT NULL DEFAULT '{}',
  hackatime_ranges text NOT NULL DEFAULT '',
  hackatime_user_id text NOT NULL DEFAULT '',
  technical_notes text NOT NULL DEFAULT '',
  justification text NOT NULL DEFAULT '',
  deflation_reason text NOT NULL DEFAULT '',
  duplicate_justification text NOT NULL DEFAULT '',
  age_justification text NOT NULL DEFAULT '',
  additional_justification text NOT NULL DEFAULT '',
  note_to_maker text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  snapshot jsonb NOT NULL DEFAULT '{}',
  dm_status text CHECK (dm_status IN ('sent', 'failed', 'skipped')),
  dm_detail text NOT NULL DEFAULT '',
  queued_since timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decision <> 'approved' OR stage = 't1' OR (approved_hours IS NOT NULL AND technical_notes <> '')),
  CHECK (decision NOT IN ('changes', 'rejected') OR note_to_maker <> ''),
  CHECK (decision NOT IN ('returned', 'reverted') OR internal_note <> '')
);
ALTER TABLE project_reviews
  ADD COLUMN IF NOT EXISTS cycle integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS previous_hours numeric(8, 2),
  ADD COLUMN IF NOT EXISTS update_note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lapse_links text NOT NULL DEFAULT '';
UPDATE projects SET tracked_baseline = tracked_hours WHERE tracked_baseline = 0 AND status = 'approved' AND tracked_hours > 0;
CREATE INDEX IF NOT EXISTS project_reviews_project ON project_reviews (project_id, created_at DESC);
WITH last_approval AS (
  SELECT p.id, (SELECT max(a.created_at) FROM project_reviews a WHERE a.project_id = p.id AND a.stage = 't2' AND a.decision = 'approved') AS at
  FROM projects p WHERE p.is_update AND p.status = 'submitted' AND p.approved_snapshot IS NULL
)
UPDATE projects p SET approved_snapshot = ${approvedSnapshot("p.", "coalesce(l.at, p.reviewed_at)")}
  FROM last_approval l
  WHERE p.id = l.id AND NOT EXISTS (
    SELECT 1 FROM project_reviews r WHERE r.project_id = p.id AND r.decision = 'changes' AND r.created_at > coalesce(l.at, '-infinity'::timestamptz)
  );
`;
