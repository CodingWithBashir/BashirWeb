export interface PageMetadata {
  title: string;
  description: string | null;
  canonicalUrl: string | null;
  language: string | null;
  author: string | null;
  /** Publication date as found in the page (ISO string when parseable). Never invented. */
  publishedAt: string | null;
  modifiedAt: string | null;
  keywords: string[];
  robots: string | null;
  favicon: string | null;
  siteName: string | null;
  openGraph: Record<string, string>;
  twitter: Record<string, string>;
  meta: Record<string, string>;
  feeds: Array<{ type: string; url: string; title: string | null }>;
}

export interface ExtractedLink {
  url: string;
  text: string;
  rel: string | null;
  internal: boolean;
  nofollow: boolean;
}

export interface ExtractedImage {
  src: string;
  alt: string | null;
  title: string | null;
  width: number | null;
  height: number | null;
  srcset: string | null;
  loading: string | null;
}

export interface ExtractedHeading {
  level: number;
  text: string;
  id: string | null;
}

export interface ExtractedTable {
  caption: string | null;
  headers: string[];
  rows: string[][];
}

export interface ExtractedList {
  ordered: boolean;
  items: string[];
}

/** The complete structured result of content extraction. */
export interface ExtractedDocument {
  url: string | null;
  title: string;
  metadata: PageMetadata;
  /** Main content as plain text. */
  text: string;
  /** Main content as Markdown. */
  markdown: string;
  /** Main content as sanitised HTML (scripts, styles and event handlers removed). */
  html: string;
  headings: ExtractedHeading[];
  paragraphs: string[];
  lists: ExtractedList[];
  tables: ExtractedTable[];
  links: ExtractedLink[];
  images: ExtractedImage[];
  structuredData: unknown[];
  wordCount: number;
  /** How the main content was located. */
  contentStrategy: 'article' | 'main' | 'role-main' | 'scored' | 'body';
}

export type ExtractFormat = 'text' | 'markdown' | 'html' | 'json' | 'structured';

export interface ExtractOptions {
  /** Base URL used to resolve relative links. */
  url?: string;
  /** Restrict extraction to the main content (default true). When false, the whole body is used. */
  mainContent?: boolean;
  /** CSS selector limiting extraction to a part of the page. */
  selector?: string;
  /** Maximum number of links/images returned (default 500). */
  maxItems?: number;
}
