export const MAX_MESSAGE_LENGTH = 300;
export const CHAT_PATH = "/api/chat";
export const OPEN_TUI_PATH = "/api/opentui";

const STRIPPED = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\u{E0000}-\u{E007F}]|(?!\u200D)\p{Cf}/gu;
const MARK_RUNS = /(\p{M}{3})\p{M}+/gu;

export function sanitize(text) {
  return text.replace(STRIPPED, "").replace(MARK_RUNS, "$1").trim();
}

export function truncate(text, max) {
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join("") : text;
}
