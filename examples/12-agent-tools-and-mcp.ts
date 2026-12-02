/**
 * Agent tools with structured results, and the same tools served over MCP (JSON-RPC).
 * To expose them to an MCP client (e.g. a desktop assistant), configure it to run: `bashirweb mcp`.
 */
import { PassThrough } from 'node:stream';
import { BashirWeb } from 'bashirweb';
import { demoSite, section, tempDataDir } from './_shared.ts';

const site = await demoSite();
const bw = await new BashirWeb({ configFile: false, config: { runtime: { dataDir: tempDataDir() } } }).initialize();

try {
  section('Available tools');
  console.log(((await bw.agent.listTools()) as Array<{ name: string }>).map((t) => t.name).join(', '));

  section('Structured results');
  console.log(await bw.agent.call('browser_navigate', { url: `${site.url}/forms.html` }));
  const ambiguous = await bw.agent.call('browser_click', { target: 'Delete' });
  console.log('ok:', ambiguous.ok, 'error:', ambiguous.error?.code, '-', ambiguous.error?.message);
  const extract = await bw.agent.call('web_extract', { url: `${site.url}/articles/hydro.html`, format: 'text', maxLength: 200 });
  console.log(extract.data);

  section('MCP over a stream pair (stdio in real use)');
  const input = new PassThrough();
  const output = new PassThrough();
  output.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) console.log('  ←', line.slice(0, 160));
  });
  const serving = bw.mcp().serve(input, output);
  const send = (m: unknown) => input.write(`${JSON.stringify(m)}\n`);
  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'example', version: '1' } },
  });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'web_search', arguments: { query: 'solar', mode: 'local' } } });
  input.end();
  await serving;
} finally {
  await bw.shutdown();
  await site.close();
}
