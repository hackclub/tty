import { bold, dim, error, green, red, yellow } from "../ansi";
import { imageToAnsi } from "../ansi-image";
import { sanitize } from "../chat-types";
import { REGIONS, isRegion } from "../regions.mjs";
import type { Command, Shell } from "../shell";
import { dollars, untilText, type RateInfo } from "../shop-rate";

type CatalogPrize = {
  slug: string;
  name: string;
  description: string;
  image: string;
  available: boolean;
  label: string | null;
  regularLabel: string | null;
  regularShells: number | null;
  shells: number | null;
};
type Catalog = { region: string; prizes: CatalogPrize[]; rate: RateInfo };

const short = (label: string | null) => (label ?? "n/a").replace(" per month", "/mo").replace(" per ", "/");

function priceText(prize: CatalogPrize) {
  return short(prize.label);
}

function prizeLine(prize: CatalogPrize, n: number, width: number) {
  const was = prize.available && prize.regularShells !== prize.shells ? dim(` (was ${short(prize.regularLabel)})`) : "";
  return `  ${yellow(`[${n}]`.padEnd(4))} ${(prize.available ? green : dim)(priceText(prize).padEnd(width))}  ${bold(prize.name)}${was}`;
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
  help: [["hc prizes [n] [region]", "browse the prizes and their cost in shells"]],
  async run(args, { shell, signal }) {
    const regionArg = args.find((arg) => isRegion(arg.toLowerCase()));
    const rest = args.filter((arg) => arg !== regionArg);
    const region = regionArg?.toLowerCase() ?? "us";
    const res = await fetch(`/api/shop/catalog?region=${region}`).catch(() => null);
    if (!res?.ok) return shell.println(error("couldn't load the prizes"));
    const { prizes: catalog, rate } = (await res.json()) as Catalog;
    shell.println(dim(`prices for ${REGIONS.find((r) => r.code === region)?.label ?? region}, change with: hc prizes <${REGIONS.map((r) => r.code).join("|")}>`));
    if (rest[0]) {
      const n = Number(rest[0]);
      const prize = catalog[n - 1];
      if (!prize) return shell.println(red(`no prize #${sanitize(rest[0])}, pick 1-${catalog.length}`));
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
