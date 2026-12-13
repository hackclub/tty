export const REVIEW_IN_THESIS = "review happens in Thesis";

export const reviewProvider = (env = process.env) => ((env.REVIEW_PROVIDER ?? "").trim().toLowerCase() === "thesis" ? "thesis" : "tty");

export const thesisMode = (env = process.env) => reviewProvider(env) === "thesis";

const MAKER_STAGES = { t1: "first review", fraud: "in review", t2: "final review", t3: "final review", final: "reviewed" };
const MAKER_PHASES = { processing: "queued", review: "first review", fraud_review: "in review", under_review: "final review", second_pass: "final review", reviewed: "reviewed", withdrawn: "withdrawn", reverted: "in review" };

const FINAL_PHASES = new Set(["under_review", "second_pass"]);
const FINAL_STAGES = new Set(["t2", "t3"]);

export const makerQueueStage = (stage, phase) => ((phase ? FINAL_PHASES.has(phase) : FINAL_STAGES.has(stage)) ? "t2" : "t1");

export const makerThesisLabel = (stage, phase) => ({ stage: MAKER_STAGES[stage] ?? null, phase: MAKER_PHASES[phase] ?? null });
