/**
 * Inspect forms, map values to fields with a dry run, then fill.
 * Consequential actions (orders, deletions, payments, ...) require approval:
 * by default they are denied, here an approval handler decides.
 */
import { ApprovalRequiredError, BashirWeb } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const approved = new Set<string>(); // what the "human" approves in this demo
const bw = await new BashirWeb({
  configFile: false,
  config: { runtime: { dataDir: tempDataDir() }, security: { approval: { mode: 'prompt' } } },
  approvalHandler: async (request) => {
    console.log(`  approval requested: ${request.action} "${request.target}" [${request.categories.join(', ')}]`);
    return approved.has(request.target);
  },
}).initialize();

try {
  const page = await bw.openPage(`${site.url}/forms.html`);

  section('Inspect');
  const form = await page.smart.inspectForm('profile');
  console.log(form.fields.map((f) => `${f.label ?? f.name} (${f.type})`).join(', '));

  section('Dry run, then fill');
  const data = { 'Full name': 'Amina Uwase', Country: 'Rwanda', Plan: 'Pro', 'Short bio': 'Builds tools.' };
  const plan = await page.smart.fillForm(data, { form: 'profile', dryRun: true });
  console.log('mapping:', plan.mapping);
  const done = await page.smart.fillForm(data, { form: 'profile' });
  console.log('filled:', done.filled.length, 'submitted:', done.submitted);

  section('Consequential action without approval');
  try {
    await page.smart.click('Place order');
  } catch (error) {
    if (!(error instanceof ApprovalRequiredError)) throw error;
    console.log('blocked:', error.message);
  }

  section('With approval');
  approved.add('Place order');
  await page.smart.click('Place order');
  console.log('ordered:', await page.textContent('#ordered'));
  await page.close();
} finally {
  await bw.shutdown();
  await site.close();
}
