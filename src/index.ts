// Ngwg-ext-seo — SEO extension plugin implementing exactly one protocol:
//
//   ngwg-helper-v1
//     helpers     : seoMeta(page, site)   → OpenGraph/Twitter/canonical meta block
//                   (emits og:locale from the page's i18n context when present)
//     buildData   : exposes the plugin options to themes via site.extra.seo
//                   (generateSitemap / generateRSS / generateAtom / rssPath /
//                   atomPath / sitemapPath / siteUrl)
//     afterDeploy : writes sitemap/RSS/Atom files and frontmatter aliases
//                   after the primary deployer finished (Core invokes the
//                   optional hook; both feeds get a language from
//                   DeployEnv.language)
//
// Options (defaults true). Two equivalent channels:
//   plugins:                    # new: object declaration + ngwg-option-v1
//     seo:
//       url: …
//       option:
//         generateSitemap: true
//         generateRSS: true
//         generateAtom: true
//   plugin:                     # legacy: read straight from the site config
//     seo:
//       generateSitemap: true
//       generateRSS: true
//       generateAtom: true
// generateAtom defaults to the generateRSS value: turning feeds off removes
// both, while Atom can be enabled on its own with generateAtom: true.
// The ngwg-option-v1 unit below declares the public option keys (other
// opted-in plugins may collaborate on them via ctx.options.shared).
//
// Themes read site.extra.seo.* to decide whether to render RSS/Sitemap
// footer links, and call {{{ @ seoMeta page site }}} in <head> (guarded by
// {{#if @ size site.extra.seo }} so the theme still works without the plugin).

import { mkdir, writeFile } from "node:fs/promises";
import { collectRedirects, validateOutputs } from "./redirects.ts";
import * as path from "node:path";

// --- small self-contained utilities (plugins stay dependency-free) ----------

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(s: string): string {
  return escapeHtml(s);
}

function slugify(s: string): string {
  return (
    String(s)
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "untitled"
  );
}

function parseDate(v: any): Date {
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

function excerptOf(post: any, length = 160): string {
  const src = String(post?.meta?.description ?? post?.html ?? post?.body ?? "");
  return src
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, length);
}

interface SeoSite {
  title?: string;
  description?: string;
  baseurl?: string;
  extra?: {
    seo?: {
      siteUrl?: string;
      generateSitemap?: boolean;
      generateRSS?: boolean;
      generateAtom?: boolean;
      rssPath?: string;
      atomPath?: string;
      sitemapPath?: string;
      index_hidden?: boolean;
    };
  };
}

interface SeoPage {
  url?: string;
  kind?: "post" | "page" | "asset";
  meta?: Record<string, any>;
  html?: string;
}

function joinUrl(base: string, p: string): string {
  if (!base || base === "/") return p;
  return base.replace(/\/+$/, "") + (p.startsWith("/") ? p : "/" + p);
}

function absolute(site: SeoSite, p: string): string {
  const origin = String(site?.extra?.seo?.siteUrl ?? "").replace(/\/+$/, "");
  return origin + joinUrl(site?.baseurl ?? "/", p);
}

function htmlWithBaseurl(html: string, baseurl: string | undefined): string {
  const base = `/${String(baseurl ?? "/").replace(/^\/+|\/+$/g, "")}`.replace(/^\/$/, "");
  if (!base) return html;
  const rewrite = (url: string) => {
    if (!url.startsWith("/") || url.startsWith("//")) return url;
    const pathname = url.split(/[?#]/, 1)[0];
    return pathname === base || pathname.startsWith(`${base}/`) ? url : `${base}${url}`;
  };
  const srcset = (value: string) => value.replace(/(^|,)\s*([^\s,]+)(\s+[^,]*)?/g,
    (_match, prefix: string, url: string, suffix = "") => `${prefix}${prefix ? " " : ""}${rewrite(url)}${suffix}`);
  let output = "";
  let cursor = 0;
  while (cursor < html.length) {
    const open = html.indexOf("<", cursor);
    if (open < 0) return output + html.slice(cursor);
    output += html.slice(cursor, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end < 0) return output + html.slice(open);
      output += html.slice(open, end + 3);
      cursor = end + 3;
      continue;
    }
    if (!/^<[A-Za-z][\w:-]*\b/.test(html.slice(open))) {
      output += "<";
      cursor = open + 1;
      continue;
    }
    let end = open + 1;
    let quote = "";
    for (; end < html.length; end++) {
      const char = html[end];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === "\"" || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      }
    }
    if (end >= html.length) return output + html.slice(open);
    output += html.slice(open, end + 1).replace(
      /(\s)(href|src|poster|srcset)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
      (_match, space: string, name: string, equals: string, double?: string, single?: string, bare?: string) => {
        const value = double ?? single ?? bare ?? "";
        const updated = name.toLowerCase() === "srcset" ? srcset(value) : rewrite(value);
        const quoteChar = double !== undefined ? '"' : single !== undefined ? "'" : "";
        return `${space}${name}${equals}${quoteChar}${updated}${quoteChar}`;
      },
    );
    cursor = end + 1;
  }
  return output;
}

function pageTitle(page: SeoPage, site: SeoSite): string {
  return (
    page?.meta?.title ??
    (page?.tag ? `#${page.tag}` : undefined) ??
    (page?.category ? `/${page.category}` : undefined) ??
    site?.title ??
    ""
  );
}

function descriptionOf(page: SeoPage, site: SeoSite): string {
  return (
    page?.meta?.description ??
    (excerptOf(page) || site?.description || "")
  );
}

// --- helper functions exposed to themes -------------------------------------

/**
 * Full SEO meta block for the current page: description, canonical, OpenGraph, Twitter Card.
 * `og:locale` prefers the page's own `lang`/`language` frontmatter (Astro
 * Firefly's per-post language) and falls back to the deployment language the
 * template engine injects into the root context (`this.language`, lang_REGION
 * form). Direct calls without either simply omit the locale tag.
 */
export function seoMeta(this: any, page: SeoPage, site: SeoSite): string {
  const title = pageTitle(page, site);
  const description = descriptionOf(page, site);
  const url = absolute(site, page?.url ?? "/");
  const isPost = page?.kind === "post";
  const ogType = isPost ? "article" : "website";
  const image = page?.meta?.cover ?? page?.meta?.image;
  const locale = normalizeLangTag(page?.meta?.lang ?? page?.meta?.language ?? this?.language) || undefined;

  const tags: string[] = [
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:type" content="${ogType}">`,
    `<meta property="og:site_name" content="${escapeHtml(site?.title ?? "")}">`,
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
  ];
  if (locale) tags.push(`<meta property="og:locale" content="${escapeHtml(locale)}">`);
  const translations = page?.meta?.multi_language;
  if (translations && typeof translations === "object" && !Array.isArray(translations)) {
    for (const code of Object.keys(translations)) {
      const alt = normalizeLangTag(code);
      if (alt && alt !== locale) tags.push(`<meta property="og:locale:alternate" content="${escapeHtml(alt)}">`);
    }
  }
  if (originOf(site)) {
    tags.push(`<link rel="canonical" href="${escapeHtml(url)}">`);
    tags.push(`<meta property="og:url" content="${escapeHtml(url)}">`);
  }
  if (image) tags.push(`<meta property="og:image" content="${escapeHtml(absoluteImage(site, String(image)))}">`);
  if (isPost && page?.meta?.date) {
    tags.push(`<meta property="article:published_time" content="${parseDate(page.meta.date).toISOString()}">`);
  }
  return tags.join("\n  ");
}

function originOf(site: SeoSite): string {
  return String(site?.extra?.seo?.siteUrl ?? "").replace(/\/+$/, "");
}

/** Resolve site-local image paths for social crawlers while preserving remote URLs. */
function absoluteImage(site: SeoSite, image: string): string {
  if (/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(image) || /^[a-z][a-z\d+.-]*:/i.test(image)) return image;
  return absolute(site, image);
}

// --- plugin -----------------------------------------------------------------

const RSS_ITEMS = 20;

function normalizeLangTag(raw: string | undefined | null): string {
  if (typeof raw !== "string") return "";
  const s = raw.trim().split(/[.@]/)[0];
  const parts = s.replace(/-/g, "_").split("_").filter(Boolean);
  if (parts.length === 0 || !/^[a-z]+$/i.test(parts[0])) return "";
  const lang = parts[0].toLowerCase();
  if (parts[1] === undefined) return lang;
  return /^[a-z0-9]+$/i.test(parts[1]) ? `${lang}_${parts[1].toUpperCase()}` : lang;
}

function outputFile(publicDir: string, configured: unknown, fallback: string): string {
  const urlPath = typeof configured === "string" && configured.trim() ? configured.trim() : fallback;
  const relativePath = urlPath.replace(/^[/\\]+/, "");
  const root = path.resolve(publicDir);
  const file = path.resolve(root, relativePath);
  const relative = path.relative(root, file);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`SEO output path "${urlPath}" must resolve to a file inside publicDir`);
  }
  return file;
}

export const helper = {
  name: "seo",
  version: "0.2.0",

  helpers: {
    seoMeta,
    /** absolute URL for a site path (origin + baseurl + path) */
    absoluteUrl(p: string, site: SeoSite): string {
      return absolute(site, p);
    },
  },

  /** step 7: publish the option values to themes via site.extra.seo */
  buildData(ctx: any) {
    const opts = { ...(ctx?.config?.plugin?.seo ?? {}), ...(ctx?.options?.self ?? {}) };
    const flag = (v: any) => v !== false; // default on
    const generateRSS = flag(opts.generateRSS);
    return {
      seo: {
        generateSitemap: flag(opts.generateSitemap),
        generateRSS,
        // feeds travel together unless Atom is set explicitly
        generateAtom: opts.generateAtom === undefined ? generateRSS : flag(opts.generateAtom),
        rssPath: typeof opts.rssPath === "string" && opts.rssPath.trim() ? opts.rssPath.trim() : "/rss.xml",
        atomPath: typeof opts.atomPath === "string" && opts.atomPath.trim() ? opts.atomPath.trim() : "/atom.xml",
        sitemapPath: typeof opts.sitemapPath === "string" && opts.sitemapPath.trim() ? opts.sitemapPath.trim() : "/sitemap.xml",
        index_hidden: opts.index_hidden === true,
        siteUrl: String(opts.siteUrl ?? ctx?.config?.url ?? "").replace(/\/+$/, ""),
      },
    };
  },

  /** after deploy: generate sitemap.xml and/or the RSS/Atom feeds into public/ */
  async afterDeploy(ctx: any, env: any) {
    // same merge order as buildData: legacy plugin.<name> settings first,
    // then the ngwg-option-v1 self options (object-form declaration)
    const opts = { ...(ctx?.config?.plugin?.seo ?? {}), ...(ctx?.options?.self ?? {}) };
    const wantSitemap = opts.generateSitemap !== false;
    const wantRss = opts.generateRSS !== false;
    const wantAtom = opts.generateAtom === undefined ? wantRss : opts.generateAtom !== false;
    const sitemapFile = outputFile(env.publicDir, opts.sitemapPath, "/sitemap.xml");
    const rssFile = outputFile(env.publicDir, opts.rssPath, "/rss.xml");
    const atomFile = outputFile(env.publicDir, opts.atomPath, "/atom.xml");
    // deployment language (lang_REGION) → feed language; env.language comes
    // from Core, falling back to the theme default
    const lang = normalizeLangTag(env.language ?? env.theme?.config?.default_language);

    const outputs = [
      ...(wantSitemap ? [{ file: sitemapFile, content: buildSitemap(env.site, opts.index_hidden === true) }] : []),
      ...(wantRss ? [{ file: rssFile, content: buildRss(env.site, lang || undefined) }] : []),
      ...(wantAtom ? [{ file: atomFile, content: buildAtom(env.site, lang || undefined) }] : []),
      ...collectRedirects(env.publicDir, env.site),
    ];
    await validateOutputs(env.publicDir, outputs);
    for (const { file, content } of outputs) {
      ctx.log.debug(`write ${file}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content, { flag: "wx" });
    }
  },
};

// --- generators ---------------------------------------------------------------

interface UrlEntry {
  loc: string;
  lastmod?: string;
}

export function collectUrls(site: SeoSite & { posts?: any[]; pages?: any[]; tags?: Record<string, any[]>; categories?: Record<string, any[]> }): UrlEntry[] {
  const base = site?.baseurl ?? "/";
  const indexHidden = site?.extra?.seo?.index_hidden === true;
  const entries: UrlEntry[] = [{ loc: joinUrl(base, "/") }];
  for (const post of site.posts ?? []) {
    if (post?.meta?.hidden && !indexHidden) continue;
    entries.push({ loc: joinUrl(base, post.url), lastmod: postDate(post) });
  }
  for (const page of site.pages ?? []) {
    if (page?.meta?.hidden && !indexHidden) continue;
    entries.push({ loc: joinUrl(base, page.url) });
  }
  entries.push({ loc: joinUrl(base, "/archives/") });
  for (const tag of Object.keys(site.tags ?? {})) {
    entries.push({ loc: joinUrl(base, `/tags/${slugify(tag)}/`) });
  }
  for (const cat of Object.keys(site.categories ?? {})) {
    entries.push({ loc: joinUrl(base, `/categories/${slugify(cat)}/`) });
  }
  return entries;
}

function postDate(post: any): string | undefined {
  if (!post?.meta?.date) return undefined;
  return parseDate(post.meta.date).toISOString().slice(0, 10);
}

export function buildSitemap(site: any, indexHidden = false): string {
  const urls = collectUrls({
    ...site,
    posts: [...(site?.posts ?? []), ...(indexHidden ? site?.hiddenPosts ?? [] : [])],
    extra: { ...site?.extra, seo: { ...site?.extra?.seo, index_hidden: indexHidden } },
  })
    .map((e) => {
      const abs = originOf(site) + e.loc;
      const mod = e.lastmod ? `\n    <lastmod>${e.lastmod}</lastmod>` : "";
      return `  <url>\n    <loc>${escapeXml(abs)}</loc>${mod}\n  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function buildRss(site: any, language?: string): string {
  const posts = (site?.posts ?? []).slice(0, RSS_ITEMS);
  const link = originOf(site) + joinUrl(site?.baseurl ?? "/", "/");
  // RSS 2.0 <language> uses hyphenated lowercase ("zh-cn", "en-us")
  const langLine =
    typeof language === "string" && language ? `    <language>${language.replace(/_/g, "-").toLowerCase()}</language>\n` : "";
  const items = posts
    .map((post: any) => {
      const url = originOf(site) + joinUrl(site?.baseurl ?? "/", post.url);
      return `    <item>
      <title>${escapeXml(post.meta?.title ?? post.meta?.slug ?? "untitled")}</title>
      <link>${escapeXml(url)}</link>
      <guid isPermaLink="true">${escapeXml(url)}</guid>
      <pubDate>${parseDate(post.meta?.date).toUTCString()}</pubDate>
      <description>${escapeXml(excerptOf(post))}</description>
    </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(site?.title ?? "untitled site")}</title>
    <link>${escapeXml(link)}</link>
    <description>${escapeXml(site?.description ?? "")}</description>
${langLine}    <atom:link href="${escapeXml(absolute(site, site?.extra?.seo?.rssPath ?? "/rss.xml"))}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

export function buildAtom(site: any, language?: string): string {
  const posts = (site?.posts ?? []).slice(0, RSS_ITEMS);
  const link = originOf(site) + joinUrl(site?.baseurl ?? "/", "/");
  const self = originOf(site) + joinUrl(site?.baseurl ?? "/", site?.extra?.seo?.atomPath ?? "/atom.xml");
  const langTag = normalizeLangTag(language);
  const langAttr = langTag ? ` xml:lang="${langTag.replace(/_/g, "-")}"` : "";

  // the feed's <updated> is the newest activity across the entries; a pinned
  // old post may lead the list, so do not simply read posts[0]
  const updatedAt = posts.reduce((max, post) => {
    const t = parseDate(post.meta?.updated ?? post.meta?.date).getTime();
    return Number.isFinite(t) && t > max ? t : max;
  }, 0);
  const updated = new Date(updatedAt).toISOString();

  const entries = posts
    .map((post: any) => {
      const url = originOf(site) + joinUrl(site?.baseurl ?? "/", post.url);
      const published = parseDate(post.meta?.date).toISOString();
      const modified = parseDate(post.meta?.updated ?? post.meta?.date).toISOString();
      const entryLang = normalizeLangTag(post.meta?.lang ?? post.meta?.language);
      const entryLangAttr = entryLang ? ` xml:lang="${entryLang.replace(/_/g, "-")}"` : "";
      const title = post.meta?.title ?? post.meta?.slug ?? "untitled";
      return `  <entry${entryLangAttr}>
    <title>${escapeXml(title)}</title>
    <link href="${escapeXml(url)}" rel="alternate" type="text/html"/>
    <id>${escapeXml(url)}</id>
    <published>${published}</published>
    <updated>${modified}</updated>
    <summary type="text">${escapeXml(excerptOf(post))}</summary>
    <content type="html">${escapeXml(htmlWithBaseurl(String(post.html ?? ""), site?.baseurl))}</content>
  </entry>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"${langAttr}>
  <title>${escapeXml(site?.title ?? "untitled site")}</title>
  <subtitle>${escapeXml(site?.description ?? "")}</subtitle>
  <link href="${escapeXml(link)}" rel="alternate" type="text/html"/>
  <link href="${escapeXml(self)}" rel="self" type="application/atom+xml"/>
  <id>${escapeXml(link)}</id>
  <updated>${updated}</updated>
  <generator uri="https://github.com/Ngwgers/Ngwg-core">Ngwg</generator>
  <author><name>${escapeXml(site?.title ?? "")}</name></author>
${entries}
</feed>
`;
}

// ngwg-option-v1: opts in to the option system; every option is public —
// themes already read them via site.extra.seo, so cross-plugin collaboration
// is safe; no secrets, nothing private.
export const options = {
  name: "seo-options",
  version: "1.1.0",
  public: ["generateSitemap", "generateRSS", "generateAtom", "rssPath", "atomPath", "sitemapPath", "siteUrl", "index_hidden"],
  private: [],
  readShared: false,
};

export default { helpers: [helper], options: [options] };
