# Content extraction

Extraction turns a web page (or raw HTML) into clean, structured content: text, markdown, headings,
paragraphs, lists, tables, links, images and metadata. BashirWeb's extractor is used both on a
rendered `BashirPage` and on raw HTML, and is exposed through the facade, the page API, the agent
tools and the HTTP API.

## Overview

The extractor lives in the `@bashirweb/extraction` package. It accepts HTML and an optional set of
options, and returns either a plain string (`text`, `markdown` or `html`) or a structured
`ExtractedDocument` (`json` or `structured`). By default it focuses on the **main content** of the
page — stripping navigation, chrome and boilerplate — using a content-scoring strategy.

## Extract from a page

```ts fragment
const page = await bw.openPage('https://example.com/article');
const doc = await page.extract({ format: 'json' });
console.log(doc.title, doc.headings.length, doc.wordCount);
console.log(doc.markdown.slice(0, 200));
```

`page.extract()` returns a string for the `text`, `markdown` and `html` formats, and an
`ExtractedDocument` for `json` and `structured`:

```ts fragment
const text = await page.extract({ format: 'markdown' });
const html = await page.extract({ format: 'html' });
const structured = await page.extract({ format: 'structured' });
```

## Extract from a URL (facade)

`bw.extract(url)` fetches the URL and returns an `ExtractedDocument`. Pass `render: true` for
JavaScript-heavy pages:

```ts fragment
const doc = await bw.extract('https://example.com');
// For a JS-rendered page:
const rendered = await bw.extract('https://example.com/spa', { render: true });
```

## Extract from raw HTML

The `extract()` function works on raw HTML strings too, which is useful for testing or when you
already have the HTML:

```ts
import { extract } from 'bashirweb';

const html = '<html><body><article><h1>Title</h1><p>Hello world.</p></article></body></html>';
const doc = extract(html, { format: 'json' });
const markdown = extract(html, { format: 'markdown' });
```

## Extract options

| Option        | Type                                                       | Default  | Description                                                                    |
| ------------- | ---------------------------------------------------------- | -------- | ------------------------------------------------------------------------------ |
| `url`         | `string`                                                   | —        | Base URL used to resolve relative links.                                       |
| `mainContent` | `boolean`                                                  | `true`   | Restrict extraction to the main content. When `false`, the whole body is used. |
| `selector`    | `string`                                                   | —        | CSS selector limiting extraction to a part of the page.                        |
| `maxItems`    | `number`                                                   | `500`    | Maximum number of links/images returned.                                       |
| `format`      | `'text' \| 'markdown' \| 'html' \| 'json' \| 'structured'` | `'json'` | Output format.                                                                 |

## The `ExtractedDocument`

When you request a structured format, the result is an `ExtractedDocument`:

| Field             | Type                                                       | Description                                            |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| `url`             | `string \| null`                                           | The page URL (when known).                             |
| `title`           | `string`                                                   | The document title.                                    |
| `metadata`        | `PageMetadata`                                             | Description, author, language, charset, viewport, etc. |
| `text`            | `string`                                                   | Plain-text body.                                       |
| `markdown`        | `string`                                                   | Markdown rendering of the body.                        |
| `html`            | `string`                                                   | Normalised body HTML.                                  |
| `headings`        | `ExtractedHeading[]`                                       | Headings with level and text.                          |
| `paragraphs`      | `string[]`                                                 | Paragraph text.                                        |
| `lists`           | `ExtractedList[]`                                          | Lists (ordered/unordered) with items.                  |
| `tables`          | `ExtractedTable[]`                                         | Tables with rows and cells.                            |
| `links`           | `ExtractedLink[]`                                          | Links with text and href.                              |
| `images`          | `ExtractedImage[]`                                         | Images with alt text and src.                          |
| `structuredData`  | `unknown[]`                                                | JSON-LD / microdata blocks.                            |
| `wordCount`       | `number`                                                   | Word count of the body.                                |
| `contentStrategy` | `'article' \| 'main' \| 'role-main' \| 'scored' \| 'body'` | How the main content was identified.                   |

## Content strategies

The extractor picks the main content with one of five strategies, in order of preference:

1. **`article`** — a `<article>` element.
2. **`main`** — a `<main>` element.
3. **`role-main`** — an element with `role="main"`.
4. **`scored`** — scores candidate containers (by text density, link density, element type) and
   picks the best.
5. **`body`** — the whole body, used as a fallback.

The chosen strategy is reported in `doc.contentStrategy`, so you can tell how much chrome was
stripped.

## Extracting a specific region

Use the `selector` option to limit extraction to a part of the page — for example, just the
article body or a specific section:

```ts fragment
const doc = await page.extract({ format: 'json', selector: 'article' });
```

## Extraction in agent tools and HTTP

The agent tools `web_extract` and `browser_extract` wrap extraction and **mark the returned page
content as untrusted** — the agent engine treats retrieved content as data, never as instructions.
The hosted server exposes extraction over HTTP at `POST /v1/extract` (see [Server](server.md)).

```bash
bashirweb extract https://example.com --format markdown
bashirweb extract https://example.com/spa --render --format json
```

See [CLI](cli.md) for all flags and [Security](security.md) for how untrusted content is handled.
