import { accountGet } from "../account-api";
import { dim, green, yellow } from "../ansi";
import { formatShells } from "../shells.mjs";
import type { Command } from "../shell";
import { dollars, loadRate, untilText } from "../shop-rate";

type Account = { balance: { approved: number; spent: number; available: number } };

export const balanceCommand: Command = {
  name: "balance",
  help: [["hc balance", "your shells: approved, spent and available"]],
  async run(_args, { shell }) {
    const account = await accountGet<Account>(shell, "/api/account");
    if (!account) return;
    const { approved, spent, available } = account.balance;
    const rows = [
      ["approved", formatShells(approved)],
      ["spent", formatShells(spent)],
      ["available", green(formatShells(available))],
    ];
    for (const [label, value] of rows) shell.println(`${label.padEnd(10)}${value}`);
    const rate = await loadRate();
    if (rate) {
      shell.println(dim(`1 shell = ${dollars(rate.rate)} of prize value`));
      if (rate.promo) shell.println(yellow(`promo: shells are worth ${dollars(rate.rate)} until ${untilText(rate.promo.endsAt).toLowerCase()} (normally ${dollars(rate.baseRate)})`));
    }
    shell.println(dim(`spend them with ${yellow("hc prizes")}${dim(" or ")}${yellow("hc shop")}`));
  },
};
