import * as path from "node:path";
import { lstat, mkdir, readdir } from "node:fs/promises";

type Output = { file: string; content: string; directory?: string };

function invalid(value: unknown): never {
  throw new Error(`invalid aliases path ${JSON.stringify(value)}. Use a local /path/ or /path.html without traversal, scheme, query, or fragment in frontmatter; rerun ngwg build.`);
}

function localPath(value: unknown): string {
  if (typeof value !== "string" || value !== value.trim() || !value.startsWith("/") || value.startsWith("//")) invalid(value);
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { invalid(value); }
  if (/[?#\\\u0000-\u0020\u007f%]/u.test(decoded) || decoded.startsWith("//") || decoded.includes("//") || decoded.split("/").some((part) => part === "." || part === "..")) invalid(value);
  return decoded;
}

function resolvedOutput(root: string, relative: string): string {
  const file = path.resolve(root, relative);
  const rel = path.relative(root, file);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) invalid(relative);
  return file;
}

function aliasFile(root: string, value: unknown): string {
  const decoded = localPath(value);
  const relative = decoded.slice(1);
  return resolvedOutput(root, decoded.endsWith("/") || !path.posix.extname(relative) ? path.posix.join(relative, "index.html") : relative);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function html(target: string): string {
  const escaped = escapeHtml(target.replace(/'/g, "%27"));
  // A quoted refresh URL keeps semicolons in a local path part of the URL.
  return `<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url='${escaped}'"><link rel="canonical" href="${escaped}"><title>Redirecting</title></head><body><p><a href="${escaped}">Continue to ${escaped}</a></p></body></html>\n`;
}

function publishable(page: any, now: number): boolean {
  if (page?.meta?.draft === true) return false;
  const raw = page?.meta?.publish_at;
  if (raw === undefined || raw === null || raw === "") return true;
  const time = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isFinite(time) && time <= now;
}

/** Plan redirects only for pages whose primary HTML is deployed. */
export function collectRedirects(publicDir: string, site: any): Output[] {
  const root = path.resolve(publicDir);
  const now = Date.now();
  const primaryOutputs = new Set<string>();
  for (const page of [...(site?.posts ?? []), ...(site?.hiddenPosts ?? []), ...(site?.pages ?? [])]) {
    if (publishable(page, now) && typeof page?.url === "string") {
      primaryOutputs.add(resolvedOutput(root, path.posix.join(page.url.replace(/^\//, ""), "index.html")));
    }
  }
  const outputs: Output[] = [];
  for (const page of [...(site?.posts ?? []), ...(site?.hiddenPosts ?? []), ...(site?.pages ?? [])]) {
    if (!publishable(page, now) || page?.meta?.aliases === undefined) continue;
    const aliases = typeof page.meta.aliases === "string" ? [page.meta.aliases] : page.meta.aliases;
    if (!Array.isArray(aliases)) throw new Error(`aliases for ${page.url} must be a string or string[]. Fix frontmatter and rerun ngwg build.`);
    localPath(page.url);
    const base = site?.baseurl || "/";
    if (base !== "/") localPath(base);
    const target = base === "/" ? page.url : base.replace(/\/+$/, "") + page.url;
    for (const alias of aliases) {
      const file = aliasFile(root, alias);
      if (primaryOutputs.has(file)) collision(file, root);
      const decoded = localPath(alias);
      const isDirectory = decoded.endsWith("/") || !path.posix.extname(decoded);
      outputs.push({ file, content: html(target), directory: isDirectory ? path.dirname(file) : undefined });
    }
  }
  return outputs;
}

function collision(file: string, root: string): never {
  throw new Error(`SEO output collision at ${path.relative(root, file)} (aliases, feeds, or deployed path). Change aliases/frontmatter or plugins.seo.option output paths, then rerun ngwg build.`);
}

function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);
}

/** Check every planned output before writing; symlinks are never traversed. */
export async function validateOutputs(publicDir: string, outputs: Output[]): Promise<void> {
  const root = path.resolve(publicDir);
  await mkdir(root, { recursive: true });
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) collision(root, root);
  const existing: Array<{ file: string; directory: boolean }> = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      existing.push({ file, directory: entry.isDirectory() });
      if (entry.isDirectory()) await visit(file);
    }
  }
  await visit(root);
  for (let i = 0; i < outputs.length; i++) {
    const { file, directory } = outputs[i];
    resolvedOutput(root, path.relative(root, file));
    for (const other of outputs.slice(0, i)) {
      if (overlaps(file, other.file) || (directory && other.file.startsWith(`${directory}${path.sep}`)) || (other.directory && file.startsWith(`${other.directory}${path.sep}`))) collision(file, root);
    }
    for (const entry of existing) {
      if (entry.file === directory || entry.file === file || entry.file.startsWith(`${file}${path.sep}`) || (!entry.directory && file.startsWith(`${entry.file}${path.sep}`))) collision(file, root);
    }
  }
}
