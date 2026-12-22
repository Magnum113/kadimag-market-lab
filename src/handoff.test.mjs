import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { transfer } from './handoff.mjs';
test('paired handoff cleans both success and failure and detaches only on matching receipt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'market-pair-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let detached = false;
  const provider = {
    exportConnectionToFile(file, { targetHostId }) {
      assert.equal(targetHostId, 'vm');
      writeFileSync(file, 'fixture');
      return { sha256: 'receipt', transferId: 'transfer' };
    },
    detachTransferredConnection(id, sha) {
      assert.equal(id, 'transfer');
      assert.equal(sha, 'receipt');
      detached = true;
    },
  };
  const args = { provider, dir, hostId: 'vm' };
  await assert.rejects(transfer({ ...args, send: async () => 'wrong' }));
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(detached, false);
  await transfer({
    ...args,
    send: async (data) => {
      assert.equal(data.toString(), 'fixture');
      return 'receipt';
    },
  });
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(detached, true);
});
