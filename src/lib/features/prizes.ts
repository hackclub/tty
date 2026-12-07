import { bold, dim, green, red, yellow } from "../ansi";
import { imageToAnsi } from "../ansi-image";
import { sanitize } from "../chat-types";
import { prizeCatalog, type CatalogPrize } from "../prizes.mjs";
import type { Command, Shell } from "../shell";
import { dollars, loadRate, untilText, type RateInfo } from "../shop-rate";

function priceText(prize: CatalogPrize) {
  return prize.label.replace(" per month", "/mo").replace(" per ", "/");
}

function prizeLine(prize: CatalogPrize, n: number, width: number) {
  const was = prize.regularShells !== prize.shells ? dim(` (was ${priceText({ ...prize, label: prize.regularLabel })})`) : "";
  return `  ${yellow(`[${n}]`.padEnd(4))} ${green(priceText(prize).padEnd(width))}  ${bold(prize.name)}${was}`;
}

async function showPrize(shell: Shell, prize: CatalogPrize, n: number, width: number) {
  shell.println(await imageToAnsi(prize.image, width, 2));
  shell.println(prizeLine(prize, n, priceText(prize).length));
  shell.println(`      ${dim(prize.description)}`);
  shell.println();
}

function rateLines(shell: Shell, rate: RateInfo | null) {
  const value = dollars(rate?.rate ?? 5);
  shell.println(dim(`1 approved hour = 1 shell = ${value} of prize value`));
  if (rate?.promo) shell.println(yellow(`promo: shells are worth ${value} until ${untilText(rate.promo.endsAt).toLowerCase()} (normally ${dollars(rate.baseRate)})`));
}

export const prizesCommand: Command = {
  name: "prizes",
  help: [["hc prizes [n]", "browse the prizes and their cost in shells"]],
  async run(args, { shell, signal }) {
    const rate = await loadRate();
    const catalog = prizeCatalog(rate ?? undefined);
    if (args[0]) {
      const n = Number(args[0]);
      const prize = catalog[n - 1];
      if (!prize) return shell.println(red(`no prize #${sanitize(args[0])}, pick 1-${catalog.length}`));
      return showPrize(shell, prize, n, Math.min(64, shell.cols - 4));
    }
    const width = Math.max(...catalog.map((prize) => priceText(prize).length));
    for (const [i, prize] of catalog.entries()) {
      if (signal.aborted) return;
      shell.println(prizeLine(prize, i + 1, width));
    }
    rateLines(shell, rate);
    shell.println(dim(`tip: ${yellow("hc prizes <n>")}${dim(" for a closer look, or ")}${yellow("hc shop")}${dim(" to browse them in your browser")}`));
  },
};
