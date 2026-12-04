/** Extract structured content (metadata, headings, tables, links, JSON-LD) as JSON, Markdown or text. */
import { BashirWeb, extractDocument } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: tempDataDir() } } }).initialize();

try {
  section('From a rendered browser page');
  const page = await bw.openPage(`${site.url}/articles/solar.html`);
  const doc = await page.extract({ format: 'json' });
  console.log({ title: doc.title, author: doc.metadata.author, published: doc.metadata.publishedAt, canonical: doc.metadata.canonicalUrl });
  console.log(
    'headings:',
    doc.headings.map((h) => `${'#'.repeat(h.level)} ${h.text}`),
  );
  console.log(
    'json-ld types:',
    doc.structuredData.map((d) => (d as { '@type'?: string })['@type']),
  );

  section('Markdown');
  console.log((await page.extract({ format: 'markdown' })).slice(0, 400), '…');

  section('Tables');
  await page.goto(`${site.url}/table.html`);
  console.log((await page.extract({ format: 'json' })).tables[0]);
  await page.close();

  section('Over plain HTTP (no browser), robots.txt respected');
  const fetched = await bw.local.search.fetchDocument(`${site.url}/articles/wind.html`);
  console.log(fetched.url, fetched.status, fetched.document.wordCount, 'words');

  section('From an HTML string');
  const offline = extractDocument('<html><head><title>Hi</title></head><body><article><h1>Hello</h1><p>World</p></article></body></html>');
  console.log(offline.title, offline.text);
} finally {
  await bw.shutdown();
  await site.close();
}
