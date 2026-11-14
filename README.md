# Ngwg-ext-seo

Ngwg 的官方 SEO helper 插件，提供 meta/URL helpers，并在 afterDeploy 生成 sitemap、
RSS 和 Atom。入口为 `src/index.ts`；本插件没有 npm 运行时依赖。

## 启用

在 ngwg.yaml 中声明插件；把仓库 URL 换成本地路径也可直接开发：

```yaml
url: https://example.com
baseurl: /
plugins:
  seo:
    url: https://github.com/Ngwgers/Ngwg-ext-seo
    option:
      generateSitemap: true
      generateRSS: true
      generateAtom: true
```

`option` 值经 ngwg-option-v1 的 ctx.options.self 传入。兼容旧的 `plugin.seo` 配置，
合并时 option 同键值优先；只在一个位置维护配置可避免混淆。

三个开关只有布尔 false 才关闭。generateSitemap / generateRSS 默认开启；
generateAtom 未设置时跟随 generateRSS，可单独启用或禁用。

## 产物与数据

| 能力 | 当前行为 |
| --- | --- |
| `sitemap.xml` | 首页、可见文章、普通页面、归档、标签和分类 URL；不列分页列表页 |
| `rss.xml` | site.posts 前 20 项的 RSS 2.0 |
| `atom.xml` | site.posts 前 20 项的 Atom 1.0，含 HTML content |
| `seoMeta(page, site)` | description、OpenGraph、Twitter Card，以及有站点 origin 时的 canonical/og:url |
| `absoluteUrl(path, site)` | 拼接站点 origin、baseurl 和站内路径 |

site.posts 由 Core 按置顶优先、日期降序排序，所以 feed 的前 20 项不一定是独立按
日期选出的最新 20 篇。hidden 文章不会进入列表/feed/sitemap。普通页面不在 feed 中。

`buildData` 发布的 site.extra.seo 形如：

```js
site.extra.seo = {
  generateSitemap: true,
  generateRSS: true,
  generateAtom: true,
  rssPath: "/rss.xml",
  atomPath: "/atom.xml",
  sitemapPath: "/sitemap.xml",
  siteUrl: "https://example.com"
};
```

当前三个产物文件名固定，siteUrl 来自站点顶层 url。虽然 option 单元的 public 列表
中还有 rssPath、atomPath、sitemapPath、siteUrl，buildData/afterDeploy **并不使用这些
选项覆盖输出路径或站点 origin**。不要把它们作为已实现的自定义配置项。

## 模板使用

mustache 风格：

```html
{{#if @ size site.extra.seo }}{{{ @ seoMeta page site }}}{{/if }}
{{#if site.extra.seo.generateRSS }}
<link rel="alternate" type="application/rss+xml" href="{{ site.extra.seo.rssPath }}">
{{/if }}
{{#if site.extra.seo.generateAtom }}
<link rel="alternate" type="application/atom+xml" href="{{ site.extra.seo.atomPath }}">
{{/if }}
```

EJS 使用 `<%- h.seoMeta(page, site) %>`。主题把本插件作为可选依赖时，应检查 helper
或 site.extra.seo 是否存在，避免未加载插件时调用未知函数。size 由 Ngwg-feature
提供。

seoMeta 的标题取 page.meta.title、标签/分类名称或站点标题；description 优先文章
meta.description，再取正文摘要或站点 description。cover/image 原样作为 og:image
值；不会自动转为绝对 URL。

`og:locale` 优先使用文章 lang/language，再回退模板根上下文 language；
multi_language 的其他语言键会生成 og:locale:alternate。RSS/Atom 的语言来自
DeployEnv.language 或主题 default_language，未必等于 deployer 最终回退选中的语言。

## URL 与限制

配置 url 应为 `https://example.com` 这样的 origin，baseurl 可提供 URL 前缀。
RSS/Atom 的 self 链接和站内条目使用此拼接方式；插件不会替主题改写 CSS、JS、导航或
图片路径，设置 baseurl 不表示整站即可部署到子目录。

当前 Core 的首页分页、归档、标签、分类任务的 page 没有 url。seoMeta 对缺失 url
回退为 `/`，所以直接调用时这些列表页的 canonical/og:url 会指向首页。自定义主题
可在调用 helper 时传入带正确 url 的页面对象；这不是插件当前自动修正的行为。

absoluteUrl 处理的是站内路径，不会识别并原样返回外部完整 URL。没有配置 url 时，
canonical/og:url 被省略，但生成器仍可能写出相对 sitemap/feed URL；公开发布前应配置
站点 origin 并检查产物。

## 文档与许可证

[配置说明](https://github.com/Ngwgers/Ngwg-docs/blob/main/configuration.md) ·
[主题开发](https://github.com/Ngwgers/Ngwg-docs/blob/main/theme-development.md)

[GNU General Public License v3.0 (GPL-3.0)](LICENSE)。
