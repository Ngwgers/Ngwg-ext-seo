# Ngwg SEO

Ngwg SEO is an official helper plugin. It provides SEO metadata and absolute URL helpers and writes sitemap, RSS, and Atom feeds after deployment.

## Enable

```yaml
url: https://example.com
plugins:
  seo:
    url: https://github.com/Ngwgers/Ngwg-ext-seo
    option:
      generateSitemap: true
      generateRSS: true
      generateAtom: true
```

All three generation options default to enabled; only `false` disables one. `generateAtom` follows `generateRSS` when unset.

The plugin publishes `site.extra.seo` with output paths and site URL. Templates can guard optional use with `{{#if @ size site.extra.seo }}` and call `seoMeta` or `absoluteUrl`. Hidden posts are excluded from feeds and sitemaps.

## License

[GPL-3.0](LICENSE)
