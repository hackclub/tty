import * as React from "react"
import { Marked } from "marked"

const escapeAttr = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

function resolve(href: string, base: string) {
  try {
    const url = new URL(href, base)
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null
  } catch {
    return null
  }
}

function renderer(base: string) {
  return new Marked({
    gfm: true,
    async: false,
    renderer: {
      html() {
        return ""
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens)
        const target = resolve(href, base)
        return target ? `<a href="${escapeAttr(target)}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>` : text
      },
      image({ href, text }) {
        const target = resolve(href, base)
        const label = escapeAttr(text || "image")
        return target ? `<a class="readme-image" href="${escapeAttr(target)}" target="_blank" rel="noopener noreferrer nofollow">[image: ${label}]</a>` : `[image: ${label}]`
      },
    },
  })
}

const TAGS = new Set(["A", "P", "BR", "HR", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "CODE", "EM", "STRONG", "DEL", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "INPUT", "SPAN"])
const ATTRS: Record<string, Set<string>> = { A: new Set(["href", "target", "rel", "class"]), INPUT: new Set(["type", "checked", "disabled"]), TH: new Set(["align"]), TD: new Set(["align"]), CODE: new Set(["class"]) }

function clean(html: string) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html")
  for (const el of [...doc.body.querySelectorAll("*")]) {
    if (!TAGS.has(el.tagName) || (el.tagName === "INPUT" && el.getAttribute("type") !== "checkbox")) {
      el.replaceWith(...el.childNodes)
      continue
    }
    for (const attr of [...el.attributes]) if (!ATTRS[el.tagName]?.has(attr.name)) el.removeAttribute(attr.name)
    if (el.tagName === "A" && !/^https?:\/\//.test(el.getAttribute("href") ?? "")) el.removeAttribute("href")
  }
  return doc.body.innerHTML
}

export function Readme({ text, base }: { text: string; base: string }) {
  const html = React.useMemo(() => clean(renderer(base).parse(text) as string), [text, base])
  return <div className="readme" dangerouslySetInnerHTML={{ __html: html }} />
}
