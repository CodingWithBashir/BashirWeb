/** Long-running workflows: timeouts, cancellation and resuming from the last checkpoint. */
import { BashirWeb, type WorkflowDefinition } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: tempDataDir() } } }).initialize();

const workflow: WorkflowDefinition = {
  id: 'resumable',
  name: 'Resumable',
  inputs: { ready: { type: 'boolean', default: false } },
  steps: [
    { type: 'navigate', url: `${site.url}/forms.html` },
    { type: 'fill', target: 'Full name', value: 'Before the checkpoint' },
    { type: 'checkpoint', name: 'form-filled' },
    { type: 'verify', condition: { variable: { path: 'inputs.ready', equals: true } }, message: 'not ready yet' },
    { type: 'click', target: 'Increment counter' },
  ],
};

try {
  section('First run fails after the checkpoint');
  const first = await bw.workflows.run(workflow);
  console.log(
    first.status,
    first.error?.message,
    'checkpoints:',
    first.checkpoints.map((c) => c.name),
  );

  section('Resume from the checkpoint with new inputs');
  const resumed = await bw.workflows.resume(first.runId, { inputs: { ready: true } });
  const done = await resumed.done;
  console.log(done.status, 'resumedFrom:', done.resumedFrom);

  section('Cancel a running workflow');
  const handle = await bw.workflows.start({ name: 'Waits', steps: [{ type: 'wait', time: 30_000 }] });
  setTimeout(() => handle.cancel(), 300);
  console.log((await handle.done).status);

  section('Timeout');
  const timed = await bw.workflows.run({ name: 'Too slow', timeout: 500, steps: [{ type: 'wait', time: 5_000 }] });
  console.log(timed.status, timed.error?.message);
} finally {
  await bw.shutdown();
  await site.close();
}
