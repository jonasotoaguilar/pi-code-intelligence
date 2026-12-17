import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createCodegraphProvider } from '../../../lib/providers/codegraph.ts';
import { commandResult, contextFor, makeTempTree, scriptedRunner, sha256Hex } from '../workspace/support.ts';

test('S3 fallback stays in the open-led phase chain even if a provider and signal are reused for another call', async (t) => {
  const tree = makeTempTree();
  t.after(tree.cleanup);
  const bytes = () => sha256Hex(readFileSync(indexPath));
  const indexPath = tree.write('.codegraph/index.db', 'existing index');
  tree.write('src/math.ts', 'export function report() { return 17; }\n');
  const hash = bytes();
  const runner = scriptedRunner((_cmd, req) => {
    switch (req.args[0]) {
      case 'status': return commandResult({ stdout: JSON.stringify({ initialized: true, projectPath: tree.root,
        index: { state: 'complete', builtWithVersion: '1.6.9' } }) });
      case '--version': return commandResult({ stdout: '1.6.5\n' });
      case 'query': return commandResult({ stdout: JSON.stringify([{ node: { id: 'report', kind: 'function', name: 'report',
        qualifiedName: 'report', filePath: 'src/math.ts', startLine: 1, endLine: 1 } }]) });
      default: assert.fail(`unexpected CLI call: ${req.args.join(' ')}`);
    }
  });
  const ctx = contextFor(tree.root);
  const provider = createCodegraphProvider({ runner, syncBeforeQuery: false });
  t.after(() => provider.close());
  const opened = await provider.open({ ...ctx, deadlineMs: 4500 });
  const next = await provider.search({ ...ctx, deadlineMs: 4000 }, { term: 'report' });
  const other = await provider.synchronize({ ...ctx, callId: 'another-call-same-signal' });
  const fresh = await provider.synchronize({ ...ctx, signal: new AbortController().signal });
  const verbs = runner.calls.map(({ request }) => request.args[0]);
  console.log({ opened: opened.status, cli: opened.cliVersion, next: next.status, other, fresh, verbs, before: hash, after: bytes() });
  assert.ok(opened.status === 'ready');
  assert.equal(opened.cliVersion, '1.6.5');
  assert.equal(opened.index.indexVersion, '1.6.9');
  assert.ok(next.status === 'ok');
  assert.equal(next.value.items.length, 1);
  for (const rejected of [other, fresh]) {
    assert.deepEqual(rejected, { status: 'unsupported', capability: 'codegraph-cli-version',
      detail: 'CodeGraph CLI version is unknown (found unknown, required >= 1.6.5); run `codegraph upgrade` (preferred/tested 1.6.7)' });
  }
  assert.deepEqual(verbs, ['status', '--version', 'status', 'query', 'status', 'status']);
  assert.equal(bytes(), hash);
});
