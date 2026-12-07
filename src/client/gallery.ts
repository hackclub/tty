import { setUpSite } from "./site";
import { track } from "../lib/track";

type Entry = { id: string; name: string; description: string; maker: string; codeUrl: string; demoUrl: string; screenshot: string; approvedAt: string };
type Page = { projects: Entry[]; page: number; total: number; nextPage: number | null };

const grid = document.querySelector<HTMLElement>("[data-grid]")!;
const status = document.querySelector<HTMLElement>("[data-status]")!;
const more = document.querySelector<HTMLButtonElement>("[data-more]")!;
const template = document.querySelector<HTMLTemplateElement>("[data-card]")!;

let next: number | null = 1;
let loading = false;

const dateText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

function setLink(card: ParentNode, selector: string, url: string) {
  const a = card.querySelector<HTMLAnchorElement>(selector)!;
  if (!/^https?:\/\//i.test(url)) return;
  a.href = url;
  a.hidden = false;
}

function addCard(entry: Entry) {
  const card = template.content.cloneNode(true) as DocumentFragment;
  card.querySelector("img")!.src = entry.screenshot;
  card.querySelector("h2")!.textContent = entry.name;
  card.querySelector(".by")!.textContent = `by ${entry.maker}, approved ${dateText(entry.approvedAt)}`;
  const desc = card.querySelector<HTMLElement>(".desc")!;
  desc.textContent = entry.description;
  desc.hidden = !entry.description;
  setLink(card, "[data-code]", entry.codeUrl);
  setLink(card, "[data-demo]", entry.demoUrl);
  grid.append(card);
}

async function load() {
  if (loading || next === null) return;
  loading = true;
  more.disabled = true;
  try {
    const res = await fetch(`/api/gallery?page=${next}`);
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as Page;
    for (const entry of data.projects) addCard(entry);
    next = data.nextPage;
    status.hidden = grid.children.length > 0;
    status.textContent = "No approved projects yet. Ship yours from the projects page.";
    more.hidden = next === null;
  } catch {
    status.hidden = false;
    status.textContent = "Could not load the gallery, try again in a minute.";
  } finally {
    loading = false;
    more.disabled = false;
  }
}

more.addEventListener("click", () => void load());
setUpSite();
track("gallery_viewed");
void load();
