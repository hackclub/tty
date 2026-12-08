import { accountGet } from "../account-api";
import { bold, dim, green, link, yellow } from "../ansi";
import { formatShells } from "../shells.mjs";
import type { Command } from "../shell";

type Referrals = { link: string; activeHours: number; counts: { active: number; passive: number }; rewards: { active?: number; passive?: number }; earned: number };

export const referCommand: Command = {
  name: "refer",
  help: [["hc refer", "your referral link and who joined through it"]],
  async run(_args, { shell }) {
    const data = await accountGet<Referrals>(shell, "/api/refer");
    if (!data) return;
    shell.println(`your link  ${bold(link(data.link))}`);
    shell.println(`active     ${green(String(data.counts.active))}`);
    shell.println(`passive    ${data.counts.passive}`);
    if (data.rewards.active) shell.println(`reward     ${formatShells(data.rewards.active)} per active friend`);
    if (data.rewards.passive) shell.println(`reward     ${formatShells(data.rewards.passive)} per verified signup`);
    if (data.earned > 0) shell.println(`earned     ${formatShells(data.earned)}`);
    shell.println(dim(`active means ${data.activeHours}h of approved projects, passive means signed in but not there yet`));
    shell.println(dim(`details at ${yellow("/me/refer")}`));
  },
};
