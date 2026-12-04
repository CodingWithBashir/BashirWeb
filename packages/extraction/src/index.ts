export * from './types.js';
export {
  extractDocument,
  extractMetadata,
  extractJsonLd,
  extractLinks,
  extractImages,
  extractHeadings,
  extractTables,
  extractLists,
  findMainContent,
  parseHtml,
  toPlainText,
  collapse,
} from './extract.js';
export { nodeToMarkdown, type MarkdownOptions } from './markdown.js';

import { extractDocument } from './extract.js';
import type { ExtractedDocument, ExtractOptions } from './types.js';

/** Converts HTML to Markdown (main content by default). */
export function htmlToMarkdown(html: string, options: ExtractOptions = {}): string {
  return extractDocument(html, options).markdown;
}

/** Converts HTML to plain text (main content by default). */
export function htmlToText(html: string, options: ExtractOptions = {}): string {
  return extractDocument(html, options).text;
}

export function extract(html: string, options: ExtractOptions & { format: 'text' | 'markdown' | 'html' }): string;
export function extract(html: string, options?: ExtractOptions & { format?: 'json' | 'structured' }): ExtractedDocument;
/** Extracts content in the requested format. `json` and `structured` return the full document object. */
export function extract(html: string, options: ExtractOptions & { format?: string } = {}): string | ExtractedDocument {
  const doc = extractDocument(html, options);
  switch (options.format) {
    case 'text':
      return doc.text;
    case 'markdown':
      return doc.markdown;
    case 'html':
      return doc.html;
    default:
      return doc;
  }
}
