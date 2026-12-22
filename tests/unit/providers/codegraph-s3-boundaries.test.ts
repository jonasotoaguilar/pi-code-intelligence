import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { prepareCodegraphIndex } from '../../../benchmarks/agents/workspace.ts';
import { registerCodeIntelligence } from '../../../lib/pi/index.ts';
import { createCodegraphProvider } from '../../../lib/providers/codegraph.ts';
import { CODEGRAPH_STORE_ENV } from '../../../lib/workspace/codegraph-store.ts';
import { createFakeHost, emit } from '../pi/support.ts';
import { commandResult, contextFor, makeTempTree, scriptedRunner, sha256Hex } from '../workspace/support.ts';

const store = mkdtempSync(join(tmpdir(), 's3-store-'));
process.env[CODEGRAPH_STORE_ENV] = store;
after(() => rmSync(store, { recursive: true, force: true }));
function fake(bin: string, program: string) {
  writeFileSync(join(bin, 'codegraph'), `#!/bin/sh\n${program}\n`, { mode: 0o755 });
  const old = process.env.PATH;
  process.env.PATH = `${bin}:${old ?? ''}`;
  return () => { process.env.PATH = old; };
}

test('benchmark does not report a supported CLI when authoritative post-init status reports an older CLI', async (t) => {
  const tree = makeTempTree(); t.after(tree.cleanup);
  const bin = tree.path('bin'); mkdirSync(bin);
  t.after(fake(bin, `printf '%s\\n' "$1" >> calls
case "$1" in
 status) if [ -f .codegraph/index.db ]; then
 printf '{"initialized":true,"projectPath":"%s","version":"1.6.4","index":{"state":"complete","builtWithVersion":"1.6.7","reindexRecommended":true}}\\n' "$PWD"
 else printf '{"initialized":false,"projectPath":"%s","version":"1.6.7"}\\n' "$PWD"; fi ;;
 init) mkdir .codegraph && printf 'created by compatible init' > .codegraph/index.db ;;
 *) exit 87 ;;
esac`));
  const prep = await prepareCodegraphIndex(tree.root);
  const index = readFileSync(tree.path('.codegraph/index.db'), 'utf8');
  const calls = readFileSync(tree.path('calls'), 'utf8');
  console.log({ prep, calls, index });
  assert.equal(index, 'created by compatible init');
  assert.match(prep.failure ?? '', /1\.6\.4.*1\.6\.5.*codegraph upgrade/);
});

test('known fallback survives lazy open and the next operation in the same request; query-only unknown is refused', async (t) => {
  const tree = makeTempTree(); t.after(tree.cleanup);
  const source = tree.write('src/math.ts', 'export function report() { return 17; }\n');
  let initialized = false;
  const runner = scriptedRunner((_cmd, req) => {
    switch (req.args[0]) {
      case 'status': return commandResult({ stdout: JSON.stringify({ initialized, projectPath: tree.root,
        ...(initialized ? { index: { state: 'complete', builtWithVersion: '1.6.9' } } : {}) }) });
      case '--version': return commandResult({ stdout: '1.6.5\n' });
      case 'init': initialized = true; writeFileSync(tree.path('.codegraph/index.db'), 'created index'); return commandResult();
      case 'query': return commandResult({ stdout: JSON.stringify([{ node: { id: 'report', kind: 'function', name: 'report',
        qualifiedName: 'report', filePath: 'src/math.ts', startLine: 1, endLine: 1 } }]) });
      case 'sync': return commandResult({ exitCode: 87, stderr: 'unexpected attempt to mutate index' });
      default: throw new Error(req.args.join(' '));
    }
  });
  const ctx = contextFor(tree.root);
  const provider = createCodegraphProvider({ runner, allowLazyIndex: true, syncBeforeQuery: false });
  const opened = await provider.open(ctx);
  const next = await provider.search(ctx, { term: 'report' });
  const index = tree.path('.codegraph/index.db');
  const before = sha256Hex(readFileSync(index));
  const unknown = await createCodegraphProvider({ runner }).synchronize(contextFor(tree.root));
  const calls = runner.calls.map(({ request }) => request.args[0]);
  console.log({ opened, next, unknown, calls, hash: before });
  assert.equal(sha256Hex(readFileSync(index)), before);
  assert.equal(readFileSync(source, 'utf8'), 'export function report() { return 17; }\n');
  assert.ok(opened.status === 'ready');
  assert.ok(next.status === 'ok');
  assert.equal(next.value.items.length, 1);
  assert.equal(opened.cliVersion, '1.6.5');
  assert.equal(opened.index.indexVersion, '1.6.9');
  assert.equal(unknown.status, 'unsupported');
  assert.deepEqual(calls, ['status', '--version', 'init', 'status', 'status', 'query', 'status']);
});

test('real doctor command reports old CLI and separate existing index diagnostics without mutation', async (t) => {
  const tree = makeTempTree(); t.after(tree.cleanup);
  const root = tree.path('project'); mkdirSync(root);
  const bin = tree.path('bin'); mkdirSync(bin);
  const agent = tree.path('agent');
  tree.write('agent/code-intelligence/config.json', JSON.stringify({ features: { explore: true }, providers: { structural: 'codegraph' }, telemetry: { enabled: false } }));
  const index = tree.write('project/.codegraph/index.db', 'untouched index');
  const source = tree.write('project/src/math.ts', 'export function report() { return 17; }\n');
  t.after(fake(bin, `printf '%s\\n' "$1" >> calls
[ "$1" = status ] || exit 87
printf '{"initialized":true,"projectPath":"%s","version":"1.6.4","index":{"state":"complete","builtWithVersion":"1.6.7","reindexRecommended":true}}\\n' "$PWD"`));
  const host = createFakeHost();
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => ['read', 'grep', 'explore'];
  const notices: string[] = [];
  const ctx = { cwd: root, model: { provider: 'example', id: 'model-default' },
    sessionManager: { getSessionId: () => 's3-doctor', getLeafId: () => 'leaf' },
    isProjectTrusted: () => false, ui: { notify: (msg: string) => notices.push(msg) } };
  registerCodeIntelligence(host.pi as never, { agentDir: () => agent });
  await emit(host, 'session_start', { type: 'session_start', reason: 'startup' }, ctx);
  const handler = host.commandHandlers.get('code-intelligence'); assert.ok(handler);
  const before = [index, source].map((p) => sha256Hex(readFileSync(p)));
  await handler('doctor', ctx as never);
  const report = notices.at(-1) ?? '';
  console.log(report.split('\n').filter((line) => /explore|read|grep|upgrade/i.test(line)).join('\n'));
  assert.deepEqual([index, source].map((p) => sha256Hex(readFileSync(p))), before);
  assert.equal(readFileSync(join(root, 'calls'), 'utf8'), 'status\n');
  assert.match(report, /codegraph: unavailable.*cli: 1\.6\.4.*min 1\.6\.5.*tested 1\.6\.7/);
  assert.match(report, /codegraph upgrade/);
  assert.match(report, /built with: 1\.6\.7; reindex recommended: yes/);
});
