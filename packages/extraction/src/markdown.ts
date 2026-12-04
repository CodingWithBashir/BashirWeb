import type { AnyNode, Element, Text } from 'domhandler';

export interface MarkdownOptions {
  baseUrl?: string | undefined;
}

// Form controls without visible text (inputs, selects, textareas) are skipped; button labels are kept.
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'head', 'select', 'textarea', 'option', 'datalist']);

/** Placeholder for <br>, turned into a Markdown hard break (two trailing spaces) after cleanup. */
const HARD_BREAK = '\u0000br\u0000';

function resolve(href: string | undefined, base: string | undefined): string {
  if (!href) return '';
  try {
    return base ? new URL(href, base).toString() : href;
  } catch {
    return href;
  }
}

function escapeInline(text: string): string {
  return text.replace(/([\\`*_[\]])/g, '\\$1');
}

function children(el: Element, ctx: Ctx): string {
  return el.children.map((c) => render(c, ctx)).join('');
}

interface Ctx {
  base: string | undefined;
  listDepth: number;
  inPre: boolean;
}

function inlineText(el: Element, ctx: Ctx): string {
  return children(el, ctx).replace(/\s+/g, ' ').trim();
}

function renderList(el: Element, ctx: Ctx, ordered: boolean): string {
  const items: string[] = [];
  let index = Number(el.attribs.start ?? 1) || 1;
  for (const child of el.children) {
    if (child.type !== 'tag' || (child as Element).tagName !== 'li') continue;
    const li = child as Element;
    const indent = '  '.repeat(ctx.listDepth);
    const marker = ordered ? `${index++}.` : '-';
    const nested: string[] = [];
    const inline: AnyNode[] = [];
    for (const c of li.children) {
      if (c.type === 'tag' && ((c as Element).tagName === 'ul' || (c as Element).tagName === 'ol'))
        nested.push(render(c, { ...ctx, listDepth: ctx.listDepth + 1 }));
      else inline.push(c);
    }
    const text = inline
      .map((c) => render(c, ctx))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    items.push(`${indent}${marker} ${text}${nested.length ? `\n${nested.join('\n').replace(/^\n+|\n+$/g, '')}` : ''}`);
  }
  return ctx.listDepth === 0 ? `\n\n${items.join('\n')}\n\n` : items.join('\n');
}

function cellText(el: Element, ctx: Ctx): string {
  return inlineText(el, ctx).replace(/\|/g, '\\|');
}

function renderTable(el: Element, ctx: Ctx): string {
  const rows: string[][] = [];
  let headerRow: string[] | null = null;
  const visit = (node: Element) => {
    for (const c of node.children) {
      if (c.type !== 'tag') continue;
      const t = c as Element;
      if (t.tagName === 'tr') {
        const cells = t.children.filter((x): x is Element => x.type === 'tag' && ((x as Element).tagName === 'td' || (x as Element).tagName === 'th'));
        const values = cells.map((cell) => cellText(cell, ctx));
        const isHeader = cells.length > 0 && cells.every((cell) => cell.tagName === 'th');
        if (!headerRow && (isHeader || node.tagName === 'thead')) headerRow = values;
        else rows.push(values);
      } else if (['thead', 'tbody', 'tfoot'].includes(t.tagName)) visit(t);
    }
  };
  visit(el);
  const header: string[] = headerRow ?? rows.shift() ?? [];
  if (!header.length) return '';
  const width = Math.max(header.length, ...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...new Array<string>(width - r.length).fill('')];
  const lines = [`| ${pad(header).join(' | ')} |`, `| ${new Array<string>(width).fill('---').join(' | ')} |`, ...rows.map((r) => `| ${pad(r).join(' | ')} |`)];
  return `\n\n${lines.join('\n')}\n\n`;
}

function render(node: AnyNode, ctx: Ctx): string {
  if (node.type === 'text') {
    const data = (node as Text).data;
    return ctx.inPre ? data : escapeInline(data.replace(/\s+/g, ' '));
  }
  if (node.type !== 'tag' && node.type !== 'root') return '';
  if (node.type === 'root') return (node as unknown as { children: AnyNode[] }).children.map((c) => render(c, ctx)).join('');
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (SKIP.has(tag)) return '';
  if (el.attribs.hidden !== undefined || el.attribs['aria-hidden'] === 'true') return '';
  switch (tag) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const text = inlineText(el, ctx);
      return text ? `\n\n${'#'.repeat(Number(tag[1]))} ${text}\n\n` : '';
    }
    case 'p': {
      const text = children(el, ctx)
        .replace(/[ \t]+/g, ' ')
        .trim();
      return text ? `\n\n${text}\n\n` : '';
    }
    case 'br':
      return `${HARD_BREAK}\n`;
    case 'hr':
      return '\n\n---\n\n';
    case 'strong':
    case 'b': {
      const t = inlineText(el, ctx);
      return t ? `**${t}**` : '';
    }
    case 'em':
    case 'i': {
      const t = inlineText(el, ctx);
      return t ? `*${t}*` : '';
    }
    case 'del':
    case 's':
      return `~~${inlineText(el, ctx)}~~`;
    case 'code':
      if (ctx.inPre) return children(el, ctx);
      return `\`${children(el, { ...ctx, inPre: true }).replace(/`/g, '\\`')}\``;
    case 'pre': {
      const codeEl = el.children.find((c): c is Element => c.type === 'tag' && (c as Element).tagName === 'code');
      const lang = /language-([\w-]+)/.exec(codeEl?.attribs.class ?? el.attribs.class ?? '')?.[1] ?? '';
      const code = children(el, { ...ctx, inPre: true }).replace(/\n+$/, '');
      return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
    }
    case 'blockquote': {
      const inner = children(el, ctx)
        .trim()
        .replace(/\n{3,}/g, '\n\n');
      return `\n\n${inner
        .split('\n')
        .map((l) => `> ${l}`.trimEnd())
        .join('\n')}\n\n`;
    }
    case 'a': {
      const text = inlineText(el, ctx);
      const href = el.attribs.href;
      if (!href || href.startsWith('javascript:')) return text;
      const url = resolve(href, ctx.base);
      return text ? `[${text}](${url})` : '';
    }
    case 'img': {
      const src = el.attribs.src ?? el.attribs['data-src'];
      if (!src) return '';
      return `![${escapeInline(el.attribs.alt ?? '')}](${resolve(src, ctx.base)})`;
    }
    case 'ul':
      return renderList(el, ctx, false);
    case 'ol':
      return renderList(el, ctx, true);
    case 'table':
      return renderTable(el, ctx);
    case 'dt':
      return `\n\n**${inlineText(el, ctx)}**\n`;
    case 'dd':
      return `: ${inlineText(el, ctx)}\n`;
    case 'figcaption':
      return `\n\n*${inlineText(el, ctx)}*\n\n`;
    case 'div':
    case 'section':
    case 'article':
    case 'main':
    case 'header':
    case 'footer':
    case 'aside':
    case 'nav':
    case 'figure':
    case 'details':
    case 'summary':
    case 'dl':
    case 'form':
    case 'fieldset':
      return `\n\n${children(el, ctx).trim()}\n\n`;
    case 'label': {
      // Each field label on its own line instead of running into the next one.
      const t = inlineText(el, ctx);
      return t ? `\n\n${t}\n\n` : '';
    }
    case 'legend': {
      const t = inlineText(el, ctx);
      return t ? `\n\n**${t}**\n\n` : '';
    }
    case 'button': {
      const t = inlineText(el, ctx);
      return t ? ` ${t} ` : '';
    }
    case 'input': {
      const type = (el.attribs.type ?? 'text').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'reset') {
        const t = (el.attribs.value ?? (type === 'submit' ? 'Submit' : '')).trim();
        return t ? ` ${escapeInline(t)} ` : '';
      }
      return '';
    }
    default:
      return children(el, ctx);
  }
}

/** Converts a DOM node (domhandler) to Markdown. */
export function nodeToMarkdown(node: AnyNode, options: MarkdownOptions = {}): string {
  const raw = render(node, { base: options.baseUrl, listDepth: 0, inPre: false });
  // Line cleanup outside code fences: drop whitespace-only lines and stray leading spaces
  // (nested list indentation is kept), keep two-space hard breaks.
  let inFence = false;
  const lines = raw.split('\n').map((line) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return line.trimStart();
    }
    if (inFence) return line.split(HARD_BREAK).join('');
    if (/^\s*$/.test(line) || line.trim() === HARD_BREAK) return '';
    const kept = (/^\s+([-*+]|\d+\.)\s/.test(line) ? line : line.trimStart()).replace(/[ \t]+$/, '').replace(/(\S)[ \t]{2,}(?=\S)/g, '$1 ');
    return kept.endsWith(HARD_BREAK) ? `${kept.slice(0, -HARD_BREAK.length).trimEnd()}  ` : kept.split(HARD_BREAK).join('');
  });
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
