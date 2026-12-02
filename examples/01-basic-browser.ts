/** Launch Chromium, navigate, read the page, take a screenshot and close cleanly. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BashirWeb } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const dataDir = tempDataDir();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir }, logging: { level: 'warn' } } }).initialize();

try {
  const page = await bw.openPage(`${site.url}/articles/solar.html`);
  section('Page');
  console.log('title:', await page.title());
  console.log('url:  ', page.url());

  const nav = await page.goto(`${site.url}/redirect?to=/articles/wind.html`);
  console.log('redirect chain:', nav.redirects, '→', nav.url, `(HTTP ${nav.status})`);

  section('Screenshot');
  const shot = await page.screenshot({ fullPage: true });
  const file = join(dataDir, 'wind.png');
  writeFileSync(file, shot.buffer);
  console.log(`${shot.width}x${shot.height} PNG written to ${file}`);

  section('Network summary');
  console.log(page.network.summary());
  await page.close();
} finally {
  await bw.shutdown();
  await site.close();
}
