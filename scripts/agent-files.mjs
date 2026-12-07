import { BASE_RATE, formatDollars, perLabel, toCents } from "../src/lib/shells.mjs";

const NAME = "tty prize shop";

const BASE = { rate: BASE_RATE, baseRate: BASE_RATE, promo: null };

const summary = (rate) =>
  `tty is a Hack Club YSWS (You Ship, We Ship) for teens 18 and under. Build a terminal app, track the time you spend on it with Hackatime and ship it. Once a reviewer approves the project, every approved hour earns 1 shell to spend in the tty shop, where a shell is worth ${formatDollars(toCents(rate.rate))} of prizes${rate.promo ? ` until ${rate.promo.endsAt} (normally ${formatDollars(toCents(rate.baseRate))})` : ""}.`;

const ORDERING = "Prizes cost shells, not money. Anyone can browse the shop; ordering needs a Hack Club login.";

const PROTECTED = ["/api/", "/me"];

const absolute = (origin, pathname) => new URL(pathname, origin).href;

const linkText = (s) => s.replace(/[[\]]/g, "\\$&");

const escapeXml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

function costText(prize) {
  const regular = prize.regularShells !== prize.shells ? ` (normally ${prize.regularLabel})` : "";
  const worth = prize.per?.startsWith("$") ? "" : `, worth ${formatDollars(prize.valueCents)}${perLabel(prize.per)}`;
  return `${prize.label}${regular}${worth}`;
}

export function shopCatalogJson({ origin, catalog, rate = BASE }) {
  return {
    name: NAME,
    description: `${summary(rate)} ${ORDERING}`,
    url: `${origin}/shop/public`,
    orderUrl: `${origin}/me/shop`,
    rateUrl: `${origin}/api/shop/rate`,
    currency: {
      name: "shell",
      earned: "1 shell per approved Hackatime hour",
      usdPerShell: rate.rate,
      regularUsdPerShell: rate.baseRate,
      promo: rate.promo,
    },
    prizes: catalog.map((prize) => ({
      slug: prize.slug,
      name: prize.name,
      category: prize.category,
      description: prize.description,
      image: absolute(origin, prize.image),
      valueUsd: prize.valueCents / 100,
      per: prize.per,
      shells: prize.shells,
      regularShells: prize.regularShells,
      label: prize.label,
      maxQuantity: prize.maxQuantity,
      externalUrl: prize.url,
    })),
  };
}

export function shopJsonLd({ origin, catalog }) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: NAME,
    description: summary(BASE),
    url: `${origin}/shop/public`,
    numberOfItems: catalog.length,
    itemListElement: catalog.map((prize, index) => ({
      "@type": "ListItem",
      position: index + 1,
      item: {
        "@type": "Product",
        productID: prize.slug,
        name: prize.name,
        description: prize.description,
        category: prize.category,
        image: absolute(origin, prize.image),
        ...(prize.url && { url: prize.url }),
        additionalProperty: [
          {
            "@type": "PropertyValue",
            name: "prize value",
            value: prize.valueCents / 100,
            unitCode: "USD",
            unitText: prize.per ? `USD per ${prize.per}` : "USD",
          },
          {
            "@type": "PropertyValue",
            name: "regular cost in shells",
            value: prize.regularShells,
            unitText: prize.per ? `shells per ${prize.per}` : "shells",
            description: `${prize.regularLabel}. 1 shell is earned per approved Hackatime hour; promos can lower the cost, see /api/shop/rate.`,
          },
        ],
      },
    })),
  };
}

export function llmsTxt({ origin, catalog, guides, rate = BASE }) {
  const guideLinks = guides.map((g) => `- [${linkText(g.title)}](${origin}${g.url}): ${g.description}`);
  const prizes = catalog.map((prize) => {
    const name = prize.url ? `[${linkText(prize.name)}](${prize.url})` : prize.name;
    return `- ${name}: ${costText(prize)}, ${prize.category}. ${prize.description}`;
  });
  return `# tty

> ${summary(rate)}

${ORDERING} Orders, projects and referrals live behind the login at ${origin}/me/shop, ${origin}/me/projects and ${origin}/me/refer.

## Site

- [tty](${origin}/): the landing page, what tty is and how to log in
- [Terminal](${origin}/terminal): the site as a web terminal running Ghostty's VT engine; type \`help\` for commands

## Guides

- [All guides](${origin}/guides/): guides for building terminal apps for tty
${guideLinks.join("\n")}

## Shop

- [Prize shop](${origin}/shop/public): every prize and its cost in shells, no login needed
- [Prize catalog JSON](${origin}/shop/public.json): the same catalog as JSON, with absolute image URLs

## Prizes

${prizes.join("\n")}
`.replace(/\n\n\n+/g, "\n\n");
}

export function robotsTxt(origin) {
  return `User-agent: *
${PROTECTED.map((p) => `Disallow: ${p}`).join("\n")}

Sitemap: ${origin}/sitemap.xml
`;
}

export function sitemapXml({ origin, guides }) {
  const paths = ["/", "/terminal", "/guides/", ...guides.map((g) => g.url), "/shop/public"];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((p) => `<url><loc>${escapeXml(absolute(origin, p))}</loc></url>`).join("\n")}
</urlset>
`;
}
