import { isIP } from 'node:net';

export type AddressClass =
  | 'public'
  | 'loopback'
  | 'private'
  | 'link-local'
  | 'unspecified'
  | 'multicast'
  | 'reserved'
  | 'carrier-grade-nat'
  | 'metadata'
  | 'documentation'
  | 'benchmark'
  | 'broadcast'
  | 'unique-local'
  | 'invalid';

/** Well-known cloud metadata endpoints (AWS, GCP, Azure, Alibaba, Oracle, OpenStack...). */
export const METADATA_ADDRESSES = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', '192.0.0.192', 'fd00:ec2::254']);
export const METADATA_HOSTNAMES = new Set(['metadata.google.internal', 'metadata.goog', 'metadata', 'instance-data', 'instance-data.ec2.internal']);

/** Parses dotted IPv4 to a 32-bit unsigned number. */
export function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

function inV4(n: number, cidr: string): boolean {
  const [base, bitsStr] = cidr.split('/');
  const b = ipv4ToNumber(base ?? '');
  const bits = Number(bitsStr);
  if (b === null) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (n & mask) >>> 0 === (b & mask) >>> 0;
}

/** Expands an IPv6 address into 8 16-bit groups. Supports embedded IPv4 and zone ids. */
export function parseIPv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  const zone = addr.indexOf('%');
  if (zone >= 0) addr = addr.slice(0, zone);
  const lastColon = addr.lastIndexOf(':');
  if (lastColon < 0) return null;
  const maybeV4 = addr.slice(lastColon + 1);
  if (maybeV4.includes('.')) {
    const n = ipv4ToNumber(maybeV4);
    if (n === null) return null;
    addr = `${addr.slice(0, lastColon + 1)}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const parts = addr.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const rest = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  let groups: string[];
  if (parts.length === 2) {
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...new Array<string>(fill).fill('0'), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

function classifyV4(ip: string): AddressClass {
  const n = ipv4ToNumber(ip);
  if (n === null) return 'invalid';
  if (METADATA_ADDRESSES.has(ip)) return 'metadata';
  if (inV4(n, '0.0.0.0/8')) return 'unspecified';
  if (inV4(n, '127.0.0.0/8')) return 'loopback';
  if (inV4(n, '10.0.0.0/8') || inV4(n, '172.16.0.0/12') || inV4(n, '192.168.0.0/16')) return 'private';
  if (inV4(n, '169.254.0.0/16')) return 'link-local';
  if (inV4(n, '100.64.0.0/10')) return 'carrier-grade-nat';
  if (inV4(n, '192.0.0.0/24')) return 'reserved';
  if (inV4(n, '192.0.2.0/24') || inV4(n, '198.51.100.0/24') || inV4(n, '203.0.113.0/24')) return 'documentation';
  if (inV4(n, '198.18.0.0/15')) return 'benchmark';
  if (inV4(n, '224.0.0.0/4')) return 'multicast';
  if (n === 0xffffffff) return 'broadcast';
  if (inV4(n, '240.0.0.0/4')) return 'reserved';
  return 'public';
}

function classifyV6(ip: string): AddressClass {
  const g = parseIPv6(ip);
  if (!g) return 'invalid';
  const canonical = g.map((x) => x.toString(16)).join(':');
  if (canonical === 'fd00:ec2:0:0:0:0:0:254') return 'metadata';
  if (g.every((x) => x === 0)) return 'unspecified';
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return 'loopback';
  const first = g[0] ?? 0;
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return classifyV4(embeddedV4(g[6] ?? 0, g[7] ?? 0));
  }
  // NAT64 64:ff9b::/96
  if (first === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return classifyV4(embeddedV4(g[6] ?? 0, g[7] ?? 0));
  // 6to4 2002::/16 embeds IPv4 in groups 1-2
  if (first === 0x2002) return classifyV4(embeddedV4(g[1] ?? 0, g[2] ?? 0)) === 'public' ? 'public' : 'reserved';
  if ((first & 0xfe00) === 0xfc00) return 'unique-local';
  if ((first & 0xffc0) === 0xfe80) return 'link-local';
  if ((first & 0xffc0) === 0xfec0) return 'private'; // deprecated site-local
  if ((first & 0xff00) === 0xff00) return 'multicast';
  if (first === 0x2001 && g[1] === 0x0db8) return 'documentation';
  if (first === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return 'reserved'; // discard prefix
  return 'public';
}

function embeddedV4(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

/** Classifies an IP address literal. */
export function classifyAddress(ip: string): AddressClass {
  const clean = ip.replace(/^\[|\]$/g, '');
  const family = isIP(clean.split('%')[0] ?? '');
  if (family === 4) return classifyV4(clean);
  if (family === 6) return classifyV6(clean);
  return 'invalid';
}

/** Returns true when the address is loopback. */
export function isLoopback(ip: string): boolean {
  return classifyAddress(ip) === 'loopback';
}

/**
 * Parses non-canonical IPv4 host forms that browsers accept (e.g. "2130706433", "0x7f.1", "017700000001")
 * so they cannot be used to smuggle internal addresses past string checks.
 */
export function parseLooseIPv4(host: string): string | null {
  const parts = host.split('.');
  if (parts.length === 0 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (part === '') return null;
    let v: number;
    if (/^0x[0-9a-f]+$/i.test(part)) v = parseInt(part.slice(2), 16);
    else if (/^0[0-7]+$/.test(part)) v = parseInt(part, 8);
    else if (/^\d+$/.test(part)) v = parseInt(part, 10);
    else return null;
    if (!Number.isFinite(v)) return null;
    nums.push(v);
  }
  let n: number;
  const last = nums[nums.length - 1] ?? 0;
  if (nums.length === 1) n = last;
  else {
    const lastMax = 256 ** (5 - nums.length);
    if (last >= lastMax) return null;
    n = 0;
    for (let i = 0; i < nums.length - 1; i++) {
      const v = nums[i] ?? 0;
      if (v > 255) return null;
      n = n * 256 + v;
    }
    n = n * lastMax + last;
  }
  if (n > 0xffffffff || n < 0) return null;
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}
