/** Screenshots, visible-element maps, layout inspection, annotation and pixel comparison — no CV model needed. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BashirWeb, annotateScreenshot, compareScreenshots } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const dataDir = tempDataDir();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir } } }).initialize();

try {
  const page = await bw.openPage(`${site.url}/forms.html`);

  section('Layout');
  const layout = await page.visual.inspectLayout();
  console.log(
    'viewport:',
    layout.viewport,
    'regions:',
    layout.regions.map((r) => r.role),
  );

  section('Visible interactive elements');
  const elements = await page.visual.getVisibleElements({ interactiveOnly: true, limit: 8 });
  for (const e of elements) console.log(`  ${e.role.padEnd(9)} ${JSON.stringify(e.name)} @ ${JSON.stringify(e.pageBox)}`);

  section('Annotated screenshot');
  const before = await page.screenshot();
  const annotated = annotateScreenshot(
    before.buffer,
    elements.map((e) => ({ box: e.screenshotBox })),
  );
  writeFileSync(join(dataDir, 'annotated.png'), annotated);
  console.log('written', join(dataDir, 'annotated.png'));

  section('Compare before/after an interaction');
  await page.smart.click('Increment counter');
  const after = await page.screenshot();
  const diff = compareScreenshots(before.buffer, after.buffer);
  console.log({ identical: diff.identical, diffPixels: diff.diffPixels, region: diff.changedRegion });
  await page.close();
} finally {
  await bw.shutdown();
  await site.close();
}
