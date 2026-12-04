import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BashirWeb, type BashirWebOptions, type BashirWebUserConfig } from 'bashirweb';

/** Creates an initialized BashirWeb instance with an isolated temporary data directory. */
export async function createTestBw(config: BashirWebUserConfig = {}, options: Omit<BashirWebOptions, 'config'> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'bw-test-'));
  const bw = new BashirWeb({
    configFile: false,
    ...options,
    config: {
      ...config,
      runtime: { dataDir, ...(config.runtime ?? {}) },
      crawler: { perDomainDelay: 0, ...(config.crawler ?? {}) },
      logging: { level: 'silent', ...(config.logging ?? {}) },
    },
  });
  await bw.initialize();
  return {
    bw,
    dataDir,
    async cleanup() {
      await bw.shutdown();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
