/** Isolated sessions (separate cookies/storage), persistence and restore. */
import { BashirWeb } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: tempDataDir() } } }).initialize();

try {
  const sessions = bw.local.sessions;
  const alice = await sessions.create({ name: 'alice' });
  const bob = await sessions.create({ name: 'bob' });

  section('Isolation');
  const pa = await alice.newPage();
  await pa.goto(`${site.url}/forms.html`);
  await alice.context.addCookies([{ name: 'sid', value: 'alice-session', url: site.url }]);
  const pb = await bob.newPage();
  await pb.goto(`${site.url}/forms.html`);
  console.log(
    'alice cookies:',
    (await alice.context.cookies()).map((c) => c.name),
  );
  console.log(
    'bob cookies:  ',
    (await bob.context.cookies()).map((c) => c.name),
  );

  section('Persist and restore');
  await sessions.save(alice.id);
  await sessions.destroy(alice.id);
  const restored = await sessions.restore(alice.id, { id: 'alice-restored' });
  console.log(
    'restored cookies:',
    (await restored.context.cookies()).map((c) => `${c.name}=${c.value}`),
  );
  console.log(sessions.list().map((s) => `${s.id} ${s.status}`));
} finally {
  await bw.shutdown();
  await site.close();
}
