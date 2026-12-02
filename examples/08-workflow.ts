/** Define, validate, save (versioned), run and export a JSON workflow. */
import { BashirWeb, type WorkflowDefinition } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: tempDataDir() } } }).initialize();

const workflow: WorkflowDefinition = {
  id: 'profile-update',
  name: 'Update profile',
  description: 'Fills the demo profile form and reads back the result.',
  inputs: { name: { type: 'string', required: true } },
  permissions: { allowedDomains: [new URL(site.url).hostname] },
  steps: [
    { type: 'navigate', url: `${site.url}/forms.html` },
    { type: 'fill', target: 'Full name', value: '{{inputs.name}}' },
    { type: 'select', target: 'Country', value: 'Kenya' },
    { type: 'repeat', times: 3, steps: [{ type: 'click', target: 'Increment counter' }] },
    { type: 'verify', condition: { textContains: 'Account forms' } },
    { type: 'extract', selector: '#clicks', format: 'text', saveAs: 'clicks' },
    { type: 'log', message: 'Counter is at {{vars.clicks}}' },
  ],
};

try {
  section('Validate');
  console.log(bw.workflows.validate(workflow));
  console.log('invalid example:', bw.workflows.validate({ name: 'x', steps: [{ type: 'click' }] }).issues);

  section('Save (versioned) and run by id');
  bw.workflows.save(workflow);
  const record = await bw.workflows.run('profile-update', { inputs: { name: 'Amina' } });
  console.log(`status=${record.status} duration=${record.durationMs}ms vars=`, record.vars);
  for (const s of record.steps) console.log(`  ${s.path.padEnd(8)} ${s.type.padEnd(9)} ${s.status} (${s.durationMs}ms)`);

  section('History and export');
  console.log(bw.workflows.history({ limit: 3 }).map((r) => `${r.runId} ${r.status}`));
  console.log(bw.workflows.export('profile-update').slice(0, 120), '…');
} finally {
  await bw.shutdown();
  await site.close();
}
