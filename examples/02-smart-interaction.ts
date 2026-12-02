/**
 * Deterministic smart interaction: target elements by what a person sees (role, label, text).
 * When several elements match equally well BashirWeb raises AmbiguousElementError instead of guessing.
 */
import { AmbiguousElementError, BashirWeb } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: tempDataDir() } } }).initialize();

try {
  const page = await bw.openPage(`${site.url}/forms.html`);

  section('Fill by label');
  await page.smart.fill('Email address', 'amina@example.com');
  await page.smart.fill('Password', 'correct horse battery staple', { sensitive: true });
  await page.smart.check('Remember me');
  await page.smart.select('Country', 'Rwanda');
  console.log('email field now contains:', (await page.smart.find('Email address')).value);

  section('Find with diagnostics');
  const el = await page.smart.find('Increment counter button');
  console.log({ role: el.role, name: el.name, score: el.score, reasons: el.reasons, selector: el.selector });

  section('Ambiguity is an error, not a coin flip');
  try {
    await page.smart.click('Delete');
  } catch (error) {
    if (!(error instanceof AmbiguousElementError)) throw error;
    console.log(error.message);
  }
  // Disambiguate explicitly: by nearby text (DOM proximity), by container ({ within }), or by { index }.
  const target = await page.smart.find({ text: 'Delete', near: 'Report B' });
  console.log('resolved:', target.selector);
  console.log('why:', target.reasons.join('; '));
  // Clicking "Delete" is a consequential action: it is denied unless approval is configured (see example 03).
  await page.close();
} finally {
  await bw.shutdown();
  await site.close();
}
