import { dim, error, yellow } from "../ansi";
import { sanitize } from "../chat-types";
import type { Command } from "../shell";
import { wrap } from "../account-api";

const COUNT = 8;

function pick(ideas: string[]) {
  const pool = [...ideas];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, COUNT);
}

export const ideasCommand: Command = {
  name: "ideas",
  help: [["hc ideas", "8 random terminal app ideas"]],
  async run(_args, { shell }) {
    let ideas: string[] = [];
    try {
      const res = await fetch("/ideas.json", { cache: "no-store" });
      const data = res.ok ? await res.json() : null;
      ideas = Array.isArray(data?.ideas) ? data.ideas.filter((idea: unknown): idea is string => typeof idea === "string") : [];
    } catch {}
    if (!ideas.length) return shell.println(error("could not load the ideas, try again"));
    const width = Math.max(20, shell.cols - 6);
    for (const [i, idea] of pick(ideas).entries()) {
      const lines = wrap(sanitize(idea), width);
      shell.println(`${yellow(`[${i + 1}]`.padEnd(4))}${lines[0]}`);
      for (const line of lines.slice(1)) shell.println(`    ${line}`);
    }
    shell.println(dim(`more: ${yellow("hc guide ideas")}${dim(" opens all 30, run hc ideas again for new ones")}`));
  },
};
