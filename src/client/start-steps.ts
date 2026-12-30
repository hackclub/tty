import { h, type Child } from "./dom";
import { hasPreview, preview } from "./idea-previews";

export type StartProject = { id: string; name: string; codeUrl: string; demoUrl: string; screenshotUrl?: string; hackatimeProjects: string[]; usedAi?: boolean | null };
export type StartState = { linked: boolean; shells: number; paid: boolean; minHours: number };
type Tracked = { name: string; seconds: number };
type Idea = { title: string; about: string };
type Actions<P> = {
  connect: () => void;
  start: (name: string) => Promise<void>;
  track: (project: P, name: string) => Promise<void>;
  edit: (project: P) => void;
  shipButton: (project: P) => HTMLButtonElement;
  loadTracked: () => Promise<Tracked[]>;
  busy: (button: HTMLButtonElement, action: () => Promise<void>) => Promise<void>;
};

const IDEAS_SHOWN = matchMedia("(max-width:599px)").matches ? 4 : 6;
const CHOICES_SHOWN = 6;
const HOUR = 3600;
const TICK = '<svg viewBox="0 0 12 12" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true"><path d="M9 2h2v2H9zM7 4h2v2H7zM5 6h2v2H5zM3 8h2v2H3zM1 6h2v2H1z"/></svg>';

const shellText = (shells: number) => `${shells} ${shells === 1 ? "shell" : "shells"}`;
const hoursOf = (seconds: number) => Math.floor(seconds / (HOUR / 10)) / 10;
const button = (label: string, look = "") => h("button", { class: `btn ${look}`.trim(), type: "button" }, label);
const row = (...children: Child[]) => h("div", { class: "actions" }, ...children);

function shuffled<T>(list: T[]) {
  const pool = [...list];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

async function loadIdeas(): Promise<Idea[]> {
  const data = await fetch("/ideas.json").then((res) => (res.ok ? res.json() : null)).catch(() => null);
  const lines: unknown[] = Array.isArray(data?.ideas) ? data.ideas : [];
  return lines
    .filter((text): text is string => typeof text === "string")
    .map((text) => {
      const [, title, about] = /^([^:,]+)[:,]\s*(.*)$/.exec(text) ?? [null, text, ""];
      return { title: title!.trim(), about: about!.trim() };
    })
    .filter((idea) => hasPreview(idea.title));
}

function missingToShip(project: StartProject) {
  return [!project.codeUrl && "code link", !project.demoUrl && "playable link", !project.screenshotUrl && "screenshot", typeof project.usedAi !== "boolean" && "whether you used AI"].filter((part): part is string => Boolean(part));
}

export function startSteps<P extends StartProject>(root: HTMLElement, actions: Actions<P>) {
  let state: StartState | null = null;
  let project: P | null = null;
  let tracked: Tracked[] | null = null;
  let ideas: Idea[] = [];
  let picked: Idea | "own" | null = null;

  function linkStep() {
    const link = button("Link Hackatime", "primary");
    link.addEventListener("click", actions.connect);
    return [h("p", {}, "It counts the time you spend coding."), row(link)];
  }

  function nameIdea(idea: Idea | null) {
    const name = h("input", { name: "startName", required: "", maxlength: "80", autocomplete: "off", placeholder: "my-app", "aria-label": "Project name", value: idea?.title ?? "" });
    const start = h("button", { class: "btn primary", type: "submit" }, "Start it");
    const back = button("Back", "quiet");
    back.addEventListener("click", () => {
      picked = null;
      draw();
    });
    const form = h("form", { class: "start-name" }, idea && preview(idea.title), h("div", {}, h("label", { class: "field" }, "Give it a name", name), idea?.about ? h("p", { class: "about" }, `${idea.about[0].toUpperCase()}${idea.about.slice(1)}`) : null, row(start, back)));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = name.value.trim();
      if (value) void actions.busy(start, () => actions.start(value));
    });
    queueMicrotask(() => name.isConnected && name.select());
    return [form];
  }

  function ideaStep() {
    if (picked) return nameIdea(picked === "own" ? null : picked);
    const grid = h("div", { class: "ideas" });
    const deal = () =>
      grid.replaceChildren(
        ...shuffled(ideas).slice(0, IDEAS_SHOWN).map((idea) => {
          const tile = h("button", { class: "idea", type: "button" }, preview(idea.title), h("span", {}, idea.title));
          tile.addEventListener("click", () => {
            picked = idea;
            draw();
          });
          return tile;
        }),
      );
    deal();
    const own = button("I have my own idea");
    own.addEventListener("click", () => {
      picked = "own";
      draw();
    });
    const others = button("Show others", "quiet");
    others.addEventListener("click", deal);
    return [grid, row(own, ideas.length > IDEAS_SHOWN && others)];
  }

  function trackStep(current: P, seconds: number) {
    if (!tracked) return [h("p", {}, "Checking your time...")];
    if (!current.hackatimeProjects.length && !tracked.length) {
      return [h("p", {}, "Add Hackatime to your editor, then start coding. Your time shows up here."), row(h("a", { class: "btn primary", href: "https://hackatime.hackclub.com", target: "_blank", rel: "noopener noreferrer" }, "Set up Hackatime"), h("a", { class: "btn quiet", href: "/guides/start" }, "Read the guide"))];
    }
    if (!current.hackatimeProjects.length) {
      const choices = tracked.slice(0, CHOICES_SHOWN).map((item) => {
        const choice = h("button", { class: "folder", type: "button" }, h("span", {}, item.name), h("span", { class: "time" }, `${hoursOf(item.seconds)}h`));
        choice.addEventListener("click", () => void actions.busy(choice, () => actions.track(current, item.name)));
        return choice;
      });
      return [h("p", {}, `Which folder are you building ${current.name} in?`), h("div", { class: "folders" }, ...choices), h("p", { class: "about" }, "Not here yet? Code in it for a few minutes and come back.")];
    }
    const goal = state!.minHours * HOUR;
    const share = Math.min(100, (seconds / goal) * 100);
    return [
      h("div", { class: "meter", role: "progressbar", "aria-label": "Time tracked", "aria-valuemin": "0", "aria-valuemax": String(state!.minHours), "aria-valuenow": String(hoursOf(seconds)) }, h("span", { style: `width:${share.toFixed(1)}%` })),
      h("p", {}, h("strong", {}, `${hoursOf(seconds)}h`), ` of ${state!.minHours}h`),
    ];
  }

  function shipStep(current: P) {
    const missing = missingToShip(current);
    if (!missing.length) return [h("p", {}, "Everything is in. A reviewer looks at it next."), row(actions.shipButton(current))];
    const add = button("Add them", "primary");
    add.addEventListener("click", () => actions.edit(current));
    return [h("p", {}, `Still missing: ${missing.join(", ")}.`), row(add, h("a", { class: "btn quiet", href: "/guides/start" }, "Read the guide"))];
  }

  function draw() {
    if (!state) return void (root.hidden = true);
    const names = new Set(project?.hackatimeProjects);
    const seconds = (tracked ?? []).filter((item) => names.has(item.name)).reduce((sum, item) => sum + item.seconds, 0);
    const done = [state.linked, Boolean(project), hoursOf(seconds) >= state.minHours];
    const now = done.includes(false) ? done.indexOf(false) : 3;
    const steps: { title: string; side?: string; body: () => Child[] }[] = [
      { title: "Link Hackatime", body: linkStep },
      { title: "Pick an idea", side: state.paid ? `${shellText(state.shells)} added` : done[1] ? "" : `${state.shells} free ${state.shells === 1 ? "shell" : "shells"}`, body: ideaStep },
      { title: `Code for ${state.minHours} hours`, body: () => trackStep(project!, seconds) },
      { title: "Ship it", side: "earn more shells", body: () => shipStep(project!) },
    ];
    root.replaceChildren(
      ...steps.map((step, index) => {
        const isDone = done[index] ?? false;
        const mark = h("span", { class: "mark", "aria-hidden": "true" }, String(index + 1));
        if (isDone) mark.innerHTML = TICK;
        return h(
          "li",
          { "data-step": isDone ? "done" : index === now ? "now" : "next", ...(index === now && { "aria-current": "step" }) },
          mark,
          h("h2", {}, step.title, isDone && h("span", { class: "sr" }, ", done")),
          step.side ? h("span", { class: "side" }, step.side) : null,
          index === now && h("div", { class: "step-body" }, ...step.body()),
        );
      }),
    );
    root.dataset.now = String(now + 1);
    root.hidden = false;
  }

  async function refreshTracked() {
    if (!state?.linked) return;
    tracked = await actions.loadTracked().catch(() => tracked ?? []);
    draw();
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && project && !root.hidden) void refreshTracked();
  });

  return async (next: StartState | null, current: P | null) => {
    const isFirst = !state;
    state = next;
    project = current;
    if (!state) return draw();
    if (!project && !ideas.length) ideas = await loadIdeas();
    draw();
    if (project && (isFirst || !tracked)) await refreshTracked();
  };
}
