/** Lowercases, removes diacritics and punctuation, collapses whitespace. */
export function normalizeText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Splits normalised text into tokens. */
export function tokenize(input: string): string[] {
  const n = normalizeText(input);
  return n ? n.split(' ') : [];
}

/** Levenshtein edit distance (iterative, O(n*m) time, O(m) memory). */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length] ?? 0;
}

/** Normalised similarity in [0,1] based on edit distance. */
export function stringSimilarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na && !nb) return 1;
  if (!na || !nb) return 0;
  const max = Math.max(na.length, nb.length);
  return 1 - levenshtein(na, nb) / max;
}

/** Jaccard similarity of token sets in [0,1]. */
export function tokenOverlap(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Fraction of query tokens present in the candidate text, in [0,1]. */
export function queryCoverage(query: string, candidate: string): number {
  const tq = tokenize(query);
  if (!tq.length) return 0;
  const tc = new Set(tokenize(candidate));
  let hit = 0;
  for (const t of tq) if (tc.has(t)) hit++;
  return hit / tq.length;
}

/** Truncates text on a word boundary. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return text.slice(0, Math.max(0, max));
  // Reserve one character for the ellipsis so the result never exceeds `max`.
  const cut = text.slice(0, max - 1);
  const idx = cut.lastIndexOf(' ');
  return `${(idx > max * 0.6 ? cut.slice(0, idx) : cut).trimEnd()}…`;
}

/** 64-bit FNV-1a hash as a hex string (fast, non-cryptographic). */
export function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * 64-bit SimHash over word 3-shingles. Near-duplicate documents produce hashes with a small Hamming distance.
 */
export function simhash(text: string): bigint {
  const tokens = tokenize(text);
  const weights = new Array<number>(64).fill(0);
  const shingles = tokens.length < 3 ? [tokens.join(' ')] : tokens.slice(0, -2).map((_, i) => tokens.slice(i, i + 3).join(' '));
  for (const shingle of shingles) {
    const h = BigInt(`0x${fnv1a64(shingle)}`);
    for (let bit = 0; bit < 64; bit++) {
      weights[bit] = (weights[bit] ?? 0) + (((h >> BigInt(bit)) & 1n) === 1n ? 1 : -1);
    }
  }
  let out = 0n;
  for (let bit = 0; bit < 64; bit++) if ((weights[bit] ?? 0) > 0) out |= 1n << BigInt(bit);
  return out;
}

/** Hamming distance between two 64-bit hashes. */
export function hammingDistance(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x) {
    x &= x - 1n;
    count++;
  }
  return count;
}
