export const REVIEW_IN_THESIS = "review happens in Thesis";

export const reviewProvider = (env = process.env) => ((env.REVIEW_PROVIDER ?? "").trim().toLowerCase() === "thesis" ? "thesis" : "tty");

export const thesisMode = (env = process.env) => reviewProvider(env) === "thesis";

const MAKER_STAGES = { t1: "first review", fraud: "fraud review", t2: "final review", t3: "final review", final: "reviewed" };
const MAKER_PHASES = { processing: "queued", review: "first review", fraud_review: "fraud review", under_review: "final review", second_pass: "final review", reviewed: "reviewed", withdrawn: "withdrawn", reverted: "in review" };

const QUEUE_STAGE_OF = { fraud_review: "fraud", fraud: "fraud", under_review: "t2", second_pass: "t2", t2: "t2", t3: "t2" };

// where a submitted project waits right now: t1, fraud or t2. Thesis never moves tty's own review_stage,
// so in thesis mode the stage comes from the phase its events carry
export const queueStageSql = (table = "") => {
  const at = table && `${table}.`;
  if (!thesisMode()) return `coalesce(${at}review_stage, 't1')`;
  const cases = Object.entries(QUEUE_STAGE_OF).map(([value, stage]) => `WHEN '${value}' THEN '${stage}'`);
  return `(CASE coalesce(${at}thesis_phase, ${at}thesis_stage) ${cases.join(" ")} ELSE 't1' END)`;
};

export const queueStageOf = (row) =>
  thesisMode() ? QUEUE_STAGE_OF[row.thesis_phase ?? row.thesis_stage] ?? "t1" : row.review_stage ?? "t1";

export const makerThesisLabel = (stage, phase) => ({ stage: MAKER_STAGES[stage] ?? null, phase: MAKER_PHASES[phase] ?? null });
