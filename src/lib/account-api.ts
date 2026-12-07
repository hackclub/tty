import { error, yellow } from "./ansi";
import { sanitize } from "./chat-types";
import type { Shell } from "./shell";

export async function accountGet<T>(shell: Shell, path: string): Promise<T | null> {
  try {
    const res = await fetch(path, { cache: "no-store" });
    if (res.status === 401) {
      shell.println(error(`log in first, run ${yellow("hc auth login")}`));
      return null;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      shell.println(error(sanitize(typeof data?.error === "string" ? data.error : `request failed (${res.status})`)));
      return null;
    }
    return data as T;
  } catch {
    shell.println(error("could not reach the server"));
    return null;
  }
}

export const dateText = (iso: string) => iso.slice(0, 10);

export function wrap(text: string, width: number) {
  const lines: string[] = [];
  for (const para of text.split("\n").map(sanitize)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (line && line.length + 1 + word.length > width) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
}
