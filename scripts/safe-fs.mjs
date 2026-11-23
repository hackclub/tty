import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toPath = (target) => (target instanceof URL ? fileURLToPath(target) : target);

export async function assertRegularFile(file, container) {
  const filePath = toPath(file);
  const info = await lstat(filePath);
  if (info.isSymbolicLink()) throw new Error(`${filePath}: symlinks are not allowed`);
  if (!info.isFile()) throw new Error(`${filePath}: must be a regular file`);
  const base = await realpath(toPath(container));
  const resolved = await realpath(filePath);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new Error(`${filePath}: resolves outside ${path.basename(base)}/`);
  }
  return info;
}

export async function readRegularFile(file, container, encoding) {
  await assertRegularFile(file, container);
  return readFile(toPath(file), encoding);
}

export async function assertNoSymlinks(dir) {
  for (const entry of await readdir(toPath(dir), { withFileTypes: true })) {
    const full = path.join(toPath(dir), entry.name);
    if (entry.isSymbolicLink()) throw new Error(`${full}: symlinks are not allowed`);
    if (entry.isDirectory()) await assertNoSymlinks(full);
  }
}
