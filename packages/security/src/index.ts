export * from './ip.js';
export * from './network-policy.js';
export * from './egress-proxy.js';
export * from './paths.js';
export * from './approval.js';
export * from './policy.js';
export * from './untrusted.js';

import type { BashirWebConfig } from '@dream_engine/core';
import { NetworkPolicy } from './network-policy.js';

/** Builds a NetworkPolicy from resolved configuration. */
export function networkPolicyFromConfig(config: BashirWebConfig, overrides: { hosted?: boolean } = {}): NetworkPolicy {
  const hosted = overrides.hosted ?? false;
  return new NetworkPolicy({
    allowPrivateNetwork: hosted ? config.server.allowPrivateNetwork : config.network.allowPrivateNetwork,
    allowLocalhost: hosted ? config.server.allowPrivateNetwork : config.network.allowLocalhost,
    blockMetadataEndpoints: config.network.blockMetadataEndpoints,
    allowedHosts: config.network.allowedHosts,
    blockedHosts: config.network.blockedHosts,
  });
}
