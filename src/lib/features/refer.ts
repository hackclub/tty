import { accountGet } from "../account-api";
import { bold, dim, green, link, yellow } from "../ansi";
import type { Command } from "../shell";

type Referrals = { link: string; activeHours: number; referrals: { active: boolean }[] };

export const referCommand: Command = {
  name: "refer",
  help: [["hc refer", "your referral link and who joined through it"]],
  async run(_args, { shell }) {
    const data = await accountGet<Referrals>(shell, "/api/refer");
    if (!data) return;
    const active = data.referrals.filter((r) => r.active).length;
    const passive = data.referrals.length - active;
    shell.println(`your link  ${bold(link(data.link))}`);
    shell.println(`active     ${green(String(active))}`);
    shell.println(`passive    ${passive}`);
    shell.println(dim(`active means ${data.activeHours}h of approved projects, passive means signed in but not there yet`));
    shell.println(dim(`details at ${yellow("/me/refer")}`));
  },
};
