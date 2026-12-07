import { build } from "esbuild";
import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";

const adminDir = fileURLToPath(new URL("../src/admin/", import.meta.url));
const entry = path.join(adminDir, "main.tsx");
const stylesheet = path.join(adminDir, "styles.css");

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function compileCss() {
  const source = await readFile(stylesheet, "utf8");
  const compiler = await compile(source, { base: adminDir, from: stylesheet, onDependency: () => {} });
  const scanner = new Scanner({ sources: compiler.sources });
  const css = compiler.build(scanner.scan());
  return optimize(css, { file: stylesheet, minify: true }).code;
}

function shell({ title, iconVersion, script, style }) {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#000000">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="/ico.png?v=${iconVersion}" type="image/png" sizes="64x64">
<link rel="preload" href="/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${style}">
<script type="module" src="${script}"></script>
</head>
<body>
<div id="root"></div>
</body>
</html>
`;
}

export async function buildAdmin({ distDir, iconVersion }) {
  const out = new URL("admin/assets/", distDir);
  await mkdir(out, { recursive: true });
  const bundle = await build({
    entryPoints: [entry],
    outdir: fileURLToPath(out),
    entryNames: "admin-[hash]",
    chunkNames: "chunk-[hash]",
    splitting: true,
    bundle: true,
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    minify: true,
    legalComments: "none",
    metafile: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  const entryOutput = Object.entries(bundle.metafile.outputs).find(([, output]) => output.entryPoint)?.[0];
  const script = `/admin/assets/${path.basename(entryOutput)}`;
  const css = await compileCss();
  const styleName = `admin-${createHash("sha256").update(css).digest("hex").slice(0, 8).toUpperCase()}.css`;
  await writeFile(new URL(styleName, out), css);
  await writeFile(new URL("admin/index.html", distDir), shell({ title: "tty admin", iconVersion, script, style: `/admin/assets/${styleName}` }));
}
