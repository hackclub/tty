import { setUpSite } from "./site";
import { track } from "../lib/track";

function trackOutline(outline: HTMLElement) {
  const links = [...outline.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
  const headings = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))));
  let current: HTMLAnchorElement | undefined;
  let queued = false;

  const update = () => {
    queued = false;
    const atEnd = scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
    let index = -1;
    headings.forEach((heading, i) => {
      if (heading && heading.getBoundingClientRect().top <= innerHeight * 0.3) index = i;
    });
    const next = atEnd ? links[links.length - 1] : links[index];
    if (next === current) return;
    current?.removeAttribute("aria-current");
    next?.setAttribute("aria-current", "location");
    current = next;
  };

  addEventListener(
    "scroll",
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(update);
    },
    { passive: true },
  );
  update();
}

setUpSite();
const guide = location.pathname.match(/^\/guides\/([a-z0-9-]+)\/?$/)?.[1];
if (guide) track("guide_viewed", guide);

const outline = document.querySelector<HTMLElement>(".toc");
if (outline) trackOutline(outline);
