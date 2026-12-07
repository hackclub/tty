import { BASE_RATE, HOUR_VALUE_CENTS, formatShells, perLabel, shellsFor } from "./shells.mjs";

export const PRIZES = [
  {
    name: "Steam gift card",
    category: "digital",
    hours: "1h/$5",
    image: "/prizes/steam-gift-card.png",
    url: "https://store.steampowered.com/digitalgiftcards/",
    description: "Store credit for anything on Steam.",
  },
  {
    name: "Kagi subscription",
    category: "digital",
    hours: "2h/mo",
    image: "/prizes/kagi.jpg",
    url: "https://kagi.com/",
    description: "An ad-free search engine built around results instead of advertising.",
  },
  {
    name: "Hack Club magazine",
    category: "merch",
    hours: "2h",
    image: "/prizes/hack-club-magazine.jpg",
    url: "https://magazine.hackclub.com/",
    description: "A printed collection of stories and projects from Hack Club.",
  },
  {
    name: "Geometry Dash",
    category: "game",
    hours: "2h",
    image: "/prizes/geometry-dash.jpg",
    url: "https://store.steampowered.com/app/322170/",
    description: "A rhythm-based platformer about timing jumps through obstacle courses.",
  },
  {
    name: "YARN Rubber Duck",
    category: "merch",
    hours: "3h",
    image: "/prizes/il_1588xN_5587805057_aobs-Picsart-AiImageEnhancer-removebg-preview.png",
    description: "A caped rubber duck, ready for some serious rubber-duck debugging.",
  },
  {
    name: "PICO-8 license",
    category: "digital",
    hours: "3h",
    image: "/prizes/pico-8.jpg",
    url: "https://www.lexaloffle.com/pico-8.php",
    description: "A fantasy console for making tiny games, demos and tools.",
  },
  {
    name: "Terraria",
    category: "game",
    hours: "3h",
    image: "/prizes/terraria.jpg",
    url: "https://store.steampowered.com/app/105600/",
    description: "Dig, build, craft and fight through a huge 2D sandbox world.",
  },
  {
    name: "Undertale",
    category: "game",
    hours: "3h",
    image: "/prizes/undertale.jpg",
    url: "https://store.steampowered.com/app/391540/",
    description: "An RPG where mercy, dialogue and determined fighting all change the story.",
  },
  {
    name: "Lethal Company",
    category: "game",
    hours: "3h",
    image: "/prizes/lethal-company.jpg",
    url: "https://store.steampowered.com/app/1966720/",
    description: "Co-op scavenging on abandoned moons, with a quota to meet and things to avoid.",
  },
  {
    name: "Kenney Game Assets All-in-1",
    category: "digital",
    hours: "4h",
    image: "/prizes/kenney-game-assets.jpg",
    url: "https://kenney.itch.io/kenney-game-assets",
    description: "The full library of CC0 game art, UI kits, fonts and sounds.",
  },
  {
    name: "Hollow Knight",
    category: "game",
    hours: "4h",
    image: "/prizes/hollow-knight.jpg",
    url: "https://store.steampowered.com/app/367520/",
    description: "A hand-drawn metroidvania set in the ruined kingdom of Hallownest.",
  },
  {
    name: "Balatro",
    category: "game",
    hours: "4h",
    image: "/prizes/balatro.jpg",
    url: "https://store.steampowered.com/app/2379780/",
    description: "A poker-inspired roguelike deckbuilder built around modifiers and combos.",
  },
  {
    name: "Stardew Valley",
    category: "game",
    hours: "4h",
    image: "/prizes/stardew-valley.jpg",
    url: "https://store.steampowered.com/app/413150/",
    description: "Farming, fishing, mining and community life in a quiet valley.",
  },
  {
    name: "Hack Club t-shirt",
    category: "merch",
    hours: "5h",
    image: "/prizes/hack-club-tshirt.jpg",
    description: "Wear the flag. Every shirt funds teenagers building and shipping projects.",
  },
  {
    name: "Aseprite license",
    category: "digital",
    hours: "5h",
    image: "/prizes/aseprite.jpg",
    url: "https://www.aseprite.org/",
    description: "Sprite and pixel-art editor with animation, tilesets and scripting.",
  },
  {
    name: "OMORI",
    category: "game",
    hours: "5h",
    image: "/prizes/omori.jpg",
    url: "https://store.steampowered.com/app/1150690/",
    description: "A psychological RPG that moves between a surreal dream world and reality.",
  },
  {
    name: "BLÅHAJ plushie",
    category: "merch",
    hours: "6h",
    image: "/prizes/blahaj.png",
    url: "https://www.ikea.com/us/en/p/blahaj-soft-toy-shark-30373588/",
    description: "The IKEA shark. A large plush friend for any terminal setup.",
  },
  {
    name: "Thumby handheld",
    category: "hardware",
    hours: "6h",
    image: "/prizes/thumby.jpg",
    url: "https://thumby.us/",
    description: "A pocket-sized programmable game console the size of a keychain.",
  },
  {
    name: "Hollow Knight: Silksong",
    category: "game",
    hours: "6h",
    image: "/prizes/hollow-knight-silksong.jpg",
    url: "https://store.steampowered.com/app/1030300/",
    description: "The sequel following Hornet through a new kingdom of silk and song.",
  },
  {
    name: "DELTARUNE",
    category: "game",
    hours: "6h",
    image: "/prizes/deltarune.jpg",
    url: "https://store.steampowered.com/app/1671210/",
    description: "A chapter-based RPG adventure from the world of Undertale.",
  },
  {
    name: "Dead Cells",
    category: "game",
    hours: "7h",
    image: "/prizes/dead-cells.jpg",
    url: "https://store.steampowered.com/app/588650/",
    description: "A roguelite action platformer with fluid combat and permanent upgrades.",
  },
  {
    name: "Minecraft: Java & Bedrock Edition",
    category: "game",
    hours: "8h",
    image: "/prizes/minecraft.jpg",
    url: "https://www.minecraft.net/en-us/store/minecraft-java-bedrock-edition-pc",
    description: "Both editions in one package, with cross-play between them.",
  },
  {
    name: "XPPen Deco 640 drawing tablet",
    category: "hardware",
    hours: "8h",
    image: "/prizes/xppen-deco-640.webp",
    url: "https://www.xp-pen.com/product/deco-640.html",
    description: "A compact pen tablet with 8192 levels of pressure sensitivity.",
  },
  {
    name: "Raspberry Pi 3 Model B",
    category: "hardware",
    hours: "12h",
    image: "/prizes/05a35c78dd7311b14e7a9f5c1f1654b8.png",
    url: "https://www.raspberrypi.com/products/raspberry-pi-3-model-b/",
    description: "Quad-core single-board computer with Wi-Fi, Bluetooth, HDMI and 4x USB.",
  },
  {
    name: "8BitDo controller",
    category: "hardware",
    hours: "12h",
    image: "/prizes/8bitdo-controller.jpg",
    url: "https://www.8bitdo.com/",
    description: "A wireless gamepad with switchable layouts for desktop and consoles.",
  },
];

export function prizeSlug(prize) {
  return prize.name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function prizeCost(prize) {
  const match = /^(\d+(?:\.\d+)?)h(?:\/(\$\d+|mo))?$/.exec(prize.hours);
  if (!match) throw new Error(`prize ${prize.name}: unreadable hours ${prize.hours}`);
  const per = match[2] === "mo" ? "month" : (match[2] ?? null);
  return { hours: Number(match[1]), per, maxQuantity: per === "month" ? 12 : per ? 20 : 1 };
}

export function findPrize(slug) {
  return PRIZES.find((prize) => prizeSlug(prize) === slug) ?? null;
}

export function prizeValueCents(cost, quantity = 1) {
  return Math.round(cost.hours * HOUR_VALUE_CENTS) * quantity;
}

export function costLabel(cost, rate = BASE_RATE) {
  return `${formatShells(shellsFor(prizeValueCents(cost), rate))}${perLabel(cost.per)}`;
}

export function prizeCatalog({ rate = BASE_RATE, baseRate = BASE_RATE } = {}) {
  return PRIZES.map((prize) => {
    const cost = prizeCost(prize);
    const valueCents = prizeValueCents(cost);
    return {
      slug: prizeSlug(prize),
      name: prize.name,
      category: prize.category,
      description: prize.description,
      image: prize.image,
      url: prize.url ?? null,
      per: cost.per,
      maxQuantity: cost.maxQuantity,
      valueCents,
      shells: shellsFor(valueCents, rate),
      regularShells: shellsFor(valueCents, baseRate),
      label: costLabel(cost, rate),
      regularLabel: costLabel(cost, baseRate),
    };
  });
}
