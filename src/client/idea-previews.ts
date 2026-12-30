import { h } from "./dom";

const INK: Record<string, string> = { g: "ok", y: "warn", r: "bad", m: "dim", G: "tile-ok", Y: "tile-warn", M: "tile-dim" };

const PREVIEWS: Record<string, string[]> = {
  pomodoro: ["24:59", "{g:██████████}{m:██████}", "{m:focus, 3 of 4}"],
  habit: ["{g:■ ■ ■} {m:■} {g:■ ■ ■ ■}", "{g:■} {m:■} {g:■ ■ ■ ■} {m:■} {g:■}", "{g:■ ■ ■ ■ ■ ■} {y:■} {m:■}"],
  typing: ["the quick brown", "{g:fox ju}{r:n}{m:ps over}", "{y:72} {m:wpm}"],
  wordle: ["{M: C }{Y: R }{M: A }{M: N }{G: E }", "{G: S }{G: H }{M: O }{Y: R }{G: E }", "{G: S }{G: H }{G: A }{G: R }{G: E }"],
  snake: ["{m:┌──────────────┐}", "{m:│} {g:■■■■■■■}   {r:◆}  {m:│}", "{m:│} {g:■}            {m:│}", "{m:└──────────────┘}"],
  markdown: ["{y:# My readme}", "{m:•} bold, lists", "{m:•} {g:`npx my-app`}"],
  weather: ["{y:\\ | /}     24°", "{y:- O -}   sunny", "{y:/ | \\}   {m:wind 9}"],
  flashcards: ["{m:┌──────────────┐}", "{m:│} der Wal = {y:?}  {m:│}", "{m:│} {g:the whale}    {m:│}", "{m:└──────────────┘}"],
  matrix: ["{m:0 1   1 0   1 1}", "{g:1 0 1   1 0   1}", "{g:0   1 0}   {m:1 0}  "],
  dice: ["{m:$} roll 3d6+2", "{y:[4] [6] [1]} + 2", "= {g:13}"],
};

const PART = /\{([a-zA-Z]):([^}]*)\}/g;

function line(source: string) {
  const row = h("span", {});
  let last = 0;
  for (const match of source.matchAll(PART)) {
    row.append(source.slice(last, match.index), h("span", { class: INK[match[1]] }, match[2]));
    last = match.index + match[0].length;
  }
  row.append(source.slice(last));
  return row;
}

const keyOf = (title: string) => title.toLowerCase().split(/[^a-z]/)[0];

export const hasPreview = (title: string) => Object.hasOwn(PREVIEWS, keyOf(title));

export const preview = (title: string) => h("span", { class: "screen", "aria-hidden": "true" }, h("span", { class: PREVIEWS[keyOf(title)][0].includes("┌") ? "screen-text boxed" : "screen-text" }, ...PREVIEWS[keyOf(title)].map(line)));
