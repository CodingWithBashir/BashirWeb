import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JsonDocumentStore, KeyValueStore, hasFts5, openDatabase } from '@dream_engine/storage';
import { extract, extractDocument, htmlToMarkdown } from '@dream_engine/extraction';

describe('storage', () => {
  it('stores JSON documents atomically and rejects unsafe ids', () => {
    const store = new JsonDocumentStore<{ a: number }>(mkdtempSync(join(tmpdir(), 'docs-')));
    store.save('one', { a: 1 });
    expect(store.get('one')).toEqual({ a: 1 });
    expect(store.list()).toEqual(['one']);
    expect(() => store.save('../evil', { a: 2 })).toThrow();
    expect(store.delete('one')).toBe(true);
  });
  it('provides SQLite with FTS5 and a TTL key/value store', async () => {
    const db = openDatabase(':memory:');
    expect(hasFts5(db)).toBe(true);
    const kv = new KeyValueStore(db, 'kv');
    kv.set('k', { v: 1 }, 20);
    expect(kv.get('k')).toEqual({ v: 1 });
    await new Promise((r) => setTimeout(r, 30));
    expect(kv.get('k')).toBeUndefined();
  });
});

const HTML = `<!doctype html><html lang="en"><head><title>T</title>
<meta name="description" content="D"><meta property="og:title" content="OG T"><link rel="canonical" href="/canon">
<script type="application/ld+json">{"@type":"Article","headline":"H","datePublished":"2023-01-02"}</script></head>
<body><nav><a href="/n">Nav</a></nav><article><h1>Main title</h1><p>First <strong>bold</strong> paragraph with <a href="/rel">a link</a>.</p>
<ul><li>One</li><li>Two<ul><li>Nested</li></ul></li></ul>
<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
<img src="/i.png" alt="An image"><script>alert(1)</script></article><footer>Footer</footer></body></html>`;

describe('extraction', () => {
  const doc = extractDocument(HTML, { url: 'https://example.com/page' });
  it('extracts metadata, OpenGraph, JSON-LD and canonical', () => {
    expect(doc.title).toBe('T');
    expect(doc.metadata.description).toBe('D');
    expect(doc.metadata.canonicalUrl).toBe('https://example.com/canon');
    expect(doc.metadata.openGraph['og:title'] ?? doc.metadata.openGraph['title']).toBe('OG T');
    expect(doc.metadata.publishedAt).toBe('2023-01-02T00:00:00.000Z');
    expect(doc.structuredData).toHaveLength(1);
  });
  it('finds main content, headings, lists, tables, links and images', () => {
    expect(doc.contentStrategy).toBe('article');
    expect(doc.text).not.toContain('Footer');
    expect(doc.headings[0]).toMatchObject({ level: 1, text: 'Main title' });
    expect(doc.lists[0]?.items).toEqual(['One', 'Two']);
    expect(doc.tables[0]).toMatchObject({ headers: ['A', 'B'], rows: [['1', '2']] });
    expect(doc.links.some((l) => l.url === 'https://example.com/rel')).toBe(true);
    expect(doc.images[0]?.src).toBe('https://example.com/i.png');
    expect(doc.html).not.toContain('<script');
  });
  it('renders Markdown and plain text', () => {
    const md = htmlToMarkdown(HTML, { url: 'https://example.com/page' });
    expect(md).toContain('# Main title');
    expect(md).toContain('**bold**');
    expect(md).toContain('[a link](https://example.com/rel)');
    expect(md).toContain('| A | B |');
    expect(extract(HTML, { format: 'text' })).toContain('First bold paragraph');
  });
  it('renders forms as one label per line and keeps button text', () => {
    const md = htmlToMarkdown(
      `<main><form><fieldset><legend>Sign in</legend>
        <label>Email <input type="email"></label> <label>Password <input type="password"></label>
        <select><option>Kenya</option></select><textarea>secret draft</textarea>
        <button>Sign in</button> <input type="submit" value="Go"></fieldset></form>
        <p>one<br>two</p><pre><code>  keep  indentation</code></pre></main>`,
    );
    expect(md).toBe('**Sign in**\n\nEmail\n\nPassword\n\nSign in Go\n\none  \ntwo\n\n```\n  keep  indentation\n```');
  });

  it('never invents a publication date', () => {
    expect(extractDocument('<html><body><p>No dates here</p></body></html>').metadata.publishedAt).toBeNull();
  });
});
