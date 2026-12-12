export const REVIEW_IN_THESIS = "review happens in Thesis";

export const reviewProvider = (env = process.env) => ((env.REVIEW_PROVIDER ?? "").trim().toLowerCase() === "thesis" ? "thesis" : "tty");

export const thesisMode = (env = process.env) => reviewProvider(env) === "thesis";
