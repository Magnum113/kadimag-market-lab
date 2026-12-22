import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { vmWorker } from './vm.mjs';
import { H, model } from './market.mjs';
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'vm-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cutoff = Math.floor(Date.now() / H) * H;
  let user = 'private-id',
    calls = 0,
    now = cutoff + 60000,
    fail = false;
  const provider = {
    status: () => ({ status: 'ready', activeAccountId: user }),
    generate: async ({ expectedAccountId }) => {
      assert.equal(user, expectedAccountId);
      calls++;
      if (fail) throw Error('usage_limit');
      return { model, text: '{"up":0.44,"reason":"test"}', accountId: user };
    },
  };
  const prices = async () =>
    Array.from({ length: 60 }, (_, i) => [
      cutoff + (i - 60) * H,
      4,
      5,
      3,
      4,
      1,
    ]);
  const worker = vmWorker({ dir, provider, prices, clock: () => now });
  return {
    ...worker,
    calls: () => calls,
    change: () => (user = 'other'),
    late: () => (now += 12 * 60000),
    fail: () => (fail = true),
    output: () => readFileSync(join(dir, 'dashboard.json'), 'utf8'),
  };
}
test('consent binds to one VM account; journal is clean and timer is idempotent', async (t) => {
  const w = setup(t);
  assert.equal(await w.run(), 'disabled');
  assert.equal(w.control('enable'), 'active');
  assert.equal(await w.run(), 'issued');
  assert.equal(await w.run(), 'already_issued');
  assert.equal(w.calls(), 1);
  assert.doesNotMatch(w.output(), /private-id|accountId/);
  assert.equal(JSON.parse(w.output()).records[0].model, model);
  assert.equal(w.control('pause'), 'paused');
  w.control('enable');
  w.change();
  assert.equal(w.state(), 'paused');
  assert.throws(() => w.control('forecast'));
});
test('failed inference does not cause a second model call', async (t) => {
  const w = setup(t);
  w.control('enable');
  w.fail();
  await assert.rejects(w.run());
  assert.equal(w.state(), 'failed');
  assert.equal(await w.run(), 'already_attempted');
  assert.equal(w.calls(), 1);
});
test('scheduled runs cannot invent missed forecasts', async (t) => {
  const w = setup(t);
  w.late();
  w.control('enable');
  assert.equal(await w.run(), 'outside_window');
  assert.equal(w.calls(), 0);
});
