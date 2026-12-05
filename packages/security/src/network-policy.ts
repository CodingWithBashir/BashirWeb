import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { SecurityError, hostMatches } from '@dream_engine/core';
import { METADATA_HOSTNAMES, classifyAddress, parseLooseIPv4, type AddressClass } from './ip.js';

export interface NetworkPolicyOptions {
  /** Allow RFC1918 / ULA / link-local / CGNAT destinations. */
  allowPrivateNetwork?: boolean;
  /** Allow loopback destinations (localhost, 127.0.0.0/8, ::1). */
  allowLocalhost?: boolean;
  /** Block cloud metadata endpoints even when private networks are allowed. Default true. */
  blockMetadataEndpoints?: boolean;
  /** Hosts explicitly trusted even if they resolve to private addresses. Supports "*.example.com". */
  allowedHosts?: string[];
  /** Hosts that are always blocked. Supports "*.example.com". */
  blockedHosts?: string[];
  /** When true, only `allowedHosts` may be contacted. */
  restrictToAllowedHosts?: boolean;
  /** Allowed URL protocols. Default http: and https:. */
  allowedProtocols?: string[];
  /** Custom resolver (for tests). Defaults to dns.lookup with all addresses. */
  resolver?: (hostname: string) => Promise<LookupAddress[]>;
}

export interface PolicyDecision {
  allowed: boolean;
  reason?: string;
  addressClass?: AddressClass;
  addresses?: string[];
}

const PRIVATE_CLASSES = new Set<AddressClass>(['private', 'link-local', 'carrier-grade-nat', 'unique-local']);
const ALWAYS_BLOCKED = new Set<AddressClass>(['unspecified', 'multicast', 'broadcast', 'reserved', 'invalid']);

const defaultResolver = (hostname: string): Promise<LookupAddress[]> =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => (err ? reject(err) : resolve(addresses)));
  });

/**
 * Network destination policy used to prevent SSRF and unwanted egress.
 *
 * `checkUrl` validates a URL statically; `checkUrlResolved` additionally resolves DNS;
 * `createLookup` returns a `lookup` function for sockets so validation happens at connection time
 * against the exact address being connected to (defeating DNS rebinding).
 */
export class NetworkPolicy {
  readonly options: Required<Omit<NetworkPolicyOptions, 'resolver'>> & Pick<NetworkPolicyOptions, 'resolver'>;

  constructor(options: NetworkPolicyOptions = {}) {
    this.options = {
      allowPrivateNetwork: options.allowPrivateNetwork ?? false,
      allowLocalhost: options.allowLocalhost ?? false,
      blockMetadataEndpoints: options.blockMetadataEndpoints ?? true,
      allowedHosts: options.allowedHosts ?? [],
      blockedHosts: options.blockedHosts ?? [],
      restrictToAllowedHosts: options.restrictToAllowedHosts ?? false,
      allowedProtocols: options.allowedProtocols ?? ['http:', 'https:'],
      resolver: options.resolver,
    };
  }

  /** A permissive policy for trusted local development (still blocks metadata endpoints). */
  static permissive(): NetworkPolicy {
    return new NetworkPolicy({ allowPrivateNetwork: true, allowLocalhost: true });
  }

  /** A strict policy for hosted/untrusted jobs: public internet only. */
  static strict(extra: NetworkPolicyOptions = {}): NetworkPolicy {
    return new NetworkPolicy({ allowPrivateNetwork: false, allowLocalhost: false, blockMetadataEndpoints: true, ...extra });
  }

  private isExplicitlyAllowed(host: string): boolean {
    return this.options.allowedHosts.some((p) => hostMatches(host, p));
  }

  /** Checks a hostname (no DNS). */
  checkHost(rawHost: string): PolicyDecision {
    const host = rawHost
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '');
    if (!host) return { allowed: false, reason: 'empty host' };
    if (this.options.blockedHosts.some((p) => hostMatches(host, p))) return { allowed: false, reason: `host ${host} is blocked by policy` };
    const explicit = this.isExplicitlyAllowed(host);
    if (this.options.restrictToAllowedHosts && !explicit) return { allowed: false, reason: `host ${host} is not in the allowed host list` };
    if (this.options.blockMetadataEndpoints && METADATA_HOSTNAMES.has(host) && !explicit) {
      return { allowed: false, reason: `host ${host} is a cloud metadata endpoint`, addressClass: 'metadata' };
    }
    if ((host === 'localhost' || host.endsWith('.localhost')) && !explicit) {
      return this.options.allowLocalhost
        ? { allowed: true, addressClass: 'loopback' }
        : { allowed: false, reason: 'localhost access is not permitted', addressClass: 'loopback' };
    }
    const literal = isIP(host) ? host : parseLooseIPv4(host);
    if (literal) return this.checkAddress(literal, host);
    return { allowed: true };
  }

  /** Checks a resolved IP address. */
  checkAddress(address: string, host?: string): PolicyDecision {
    const cls = classifyAddress(address);
    const explicit = host ? this.isExplicitlyAllowed(host) || this.isExplicitlyAllowed(address) : this.isExplicitlyAllowed(address);
    if (cls === 'metadata') {
      if (this.options.blockMetadataEndpoints && !explicit)
        return { allowed: false, reason: `address ${address} is a cloud metadata endpoint`, addressClass: cls };
      return { allowed: true, addressClass: cls };
    }
    if (explicit && cls !== 'invalid') return { allowed: true, addressClass: cls };
    if (ALWAYS_BLOCKED.has(cls)) return { allowed: false, reason: `address ${address} is ${cls}`, addressClass: cls };
    if (cls === 'loopback' && !this.options.allowLocalhost)
      return { allowed: false, reason: `loopback address ${address} is not permitted`, addressClass: cls };
    if (cls === 'link-local' && this.options.blockMetadataEndpoints && !this.options.allowPrivateNetwork) {
      return { allowed: false, reason: `link-local address ${address} is not permitted`, addressClass: cls };
    }
    if (PRIVATE_CLASSES.has(cls) && !this.options.allowPrivateNetwork) {
      return { allowed: false, reason: `private network address ${address} (${cls}) is not permitted`, addressClass: cls };
    }
    return { allowed: true, addressClass: cls };
  }

  /** Static URL check: protocol, host lists and IP literals. */
  checkUrl(input: string): PolicyDecision {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      return { allowed: false, reason: 'invalid URL' };
    }
    if (!this.options.allowedProtocols.includes(url.protocol)) return { allowed: false, reason: `protocol ${url.protocol} is not permitted` };
    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'ws:' || url.protocol === 'wss:') return this.checkHost(url.hostname);
    return { allowed: true };
  }

  /** URL check including DNS resolution of every address the host resolves to. */
  async checkUrlResolved(input: string): Promise<PolicyDecision> {
    const staticDecision = this.checkUrl(input);
    if (!staticDecision.allowed) return staticDecision;
    const url = new URL(input);
    if (!url.hostname || !(url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'ws:' || url.protocol === 'wss:')) return staticDecision;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) || parseLooseIPv4(host)) return staticDecision;
    return this.checkResolvedHost(host);
  }

  /** Resolves a hostname and validates every returned address. */
  async checkResolvedHost(host: string): Promise<PolicyDecision> {
    let addresses: LookupAddress[];
    try {
      addresses = await (this.options.resolver ?? defaultResolver)(host);
    } catch (error) {
      return { allowed: false, reason: `DNS resolution failed for ${host}: ${(error as Error).message}` };
    }
    if (!addresses.length) return { allowed: false, reason: `no addresses for ${host}` };
    for (const a of addresses) {
      const d = this.checkAddress(a.address, host);
      if (!d.allowed) return { ...d, addresses: addresses.map((x) => x.address) };
    }
    return { allowed: true, addresses: addresses.map((x) => x.address) };
  }

  /** Throws SecurityError if the URL is not allowed (with DNS resolution). */
  async assertUrlAllowed(input: string): Promise<void> {
    const decision = await this.checkUrlResolved(input);
    if (!decision.allowed) {
      throw new SecurityError(`Blocked by network policy: ${decision.reason ?? 'not permitted'}`, {
        details: { url: input, addressClass: decision.addressClass },
      });
    }
  }

  /**
   * Returns a `lookup` function for `net.connect`/`http.Agent`. It resolves the host, validates every address,
   * and hands the validated address to the socket — so the address that is checked is the address that is used.
   */
  createLookup(): LookupFunction {
    const lookup = (hostname: string, options: unknown, callback: (...args: unknown[]) => void): void => {
      const opts = (typeof options === 'object' && options !== null ? options : {}) as { all?: boolean; family?: number };
      const hostDecision = this.checkHost(hostname);
      if (!hostDecision.allowed) {
        callback(new SecurityError(`Blocked by network policy: ${hostDecision.reason ?? 'not permitted'}`, { details: { host: hostname } }));
        return;
      }
      const literal = isIP(hostname) ? hostname : null;
      const resolveAll = literal
        ? Promise.resolve([{ address: literal, family: isIP(literal) }] as LookupAddress[])
        : (this.options.resolver ?? defaultResolver)(hostname);
      resolveAll
        .then((addresses) => {
          const filtered = opts.family ? addresses.filter((a) => a.family === opts.family) : addresses;
          if (!filtered.length) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
          for (const a of filtered) {
            const d = this.checkAddress(a.address, hostname);
            if (!d.allowed)
              throw new SecurityError(`Blocked by network policy: ${d.reason ?? 'not permitted'}`, { details: { host: hostname, address: a.address } });
          }
          if (opts.all) callback(null, filtered);
          else callback(null, filtered[0]?.address, filtered[0]?.family);
        })
        .catch((error: unknown) => callback(error));
    };
    return lookup as unknown as LookupFunction;
  }
}
