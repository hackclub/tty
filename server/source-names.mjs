const KNOWN = [
  ["slack", "Slack", ["slack", "com.slack", "slack.com", "*.slack.com"]],
  ["google", "Google search", ["google", "com.google.android.googlequicksearchbox", "google.*"]],
  ["gmail", "Gmail", ["gmail", "com.google.android.gm", "mail.google.com"]],
  ["youtube", "YouTube", ["youtube", "yt", "youtu.be", "youtube.com", "*.youtube.com", "com.google.android.youtube"]],
  ["x", "X", ["x", "twitter", "x.com", "t.co", "twitter.com", "*.twitter.com", "com.twitter.android"]],
  ["reddit", "Reddit", ["reddit", "reddit.com", "*.reddit.com", "com.reddit.frontpage"]],
  ["discord", "Discord", ["discord", "discord.com", "*.discord.com", "discordapp.com", "com.discord"]],
  ["instagram", "Instagram", ["instagram", "ig", "instagram.com", "*.instagram.com", "com.instagram.android"]],
  ["facebook", "Facebook", ["facebook", "fb", "facebook.com", "*.facebook.com", "com.facebook.katana"]],
  ["linkedin", "LinkedIn", ["linkedin", "linkedin.com", "*.linkedin.com", "lnkd.in", "com.linkedin.android"]],
  ["tiktok", "TikTok", ["tiktok", "tiktok.com", "*.tiktok.com", "com.zhiliaoapp.musically"]],
  ["whatsapp", "WhatsApp", ["whatsapp", "whatsapp.com", "*.whatsapp.com", "com.whatsapp"]],
  ["telegram", "Telegram", ["telegram", "t.me", "web.telegram.org", "org.telegram.messenger"]],
  ["github", "GitHub", ["github", "github.com", "gist.github.com", "com.github.android"]],
  ["hackernews", "Hacker News", ["hackernews", "hn", "news.ycombinator.com"]],
  ["bing", "Bing", ["bing", "bing.com", "*.bing.com"]],
  ["duckduckgo", "DuckDuckGo", ["duckduckgo", "duckduckgo.com", "com.duckduckgo.mobile.android"]],
  ["hackclub.com", "hackclub.com", ["hackclub", "hackclub.com"]],
];
const HACK_CLUB_SITE = /^([a-z0-9-]+)\.hackclub\.com$/;

const matches = (pattern, name) =>
  pattern.startsWith("*.") ? name.endsWith(pattern.slice(1)) : pattern.endsWith(".*") ? new RegExp(`^${pattern.slice(0, -2)}\\.[a-z]{2,3}(\\.[a-z]{2})?$`).test(name) : name === pattern;

export const DIRECT = { key: "direct", label: "No source" };
export const UNRECORDED = { key: "unrecorded", label: "Not recorded" };
export const FOLDED = { key: "folded", label: "Small sources" };

export function sourceName(raw) {
  const name = String(raw ?? "").toLowerCase();
  if (!name) return DIRECT;
  for (const [key, label, patterns] of KNOWN) if (patterns.some((pattern) => matches(pattern, name))) return { key: `name:${key}`, label };
  const site = HACK_CLUB_SITE.exec(name)?.[1] ?? name;
  return { key: `name:${site}`, label: site };
}

export function dailySource(key) {
  if (key === "direct") return { ...DIRECT, raw: null };
  if (key === "other") return { ...FOLDED, raw: null };
  const raw = key.replace(/^(utm|ref):/, "");
  return { ...sourceName(raw), raw };
}

export function signupSource(row) {
  if (row.signup_with_ref === null) return { ...UNRECORDED, raw: null };
  const raw = row.signup_utm_source ?? row.signup_referrer;
  return raw ? { ...sourceName(raw), raw } : { ...DIRECT, raw: null };
}
