import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export async function transfer({ provider, dir, hostId, send }) {
  const temp = mkdtempSync(join(dir, 'transfer-'));
  try {
    const file = join(temp, 'connection');
    const receipt = provider.exportConnectionToFile(file, {
      targetHostId: hostId,
    });
    const digest = await send(readFileSync(file));
    if (digest !== receipt.sha256) throw Error('transfer_unconfirmed');
    provider.detachTransferredConnection(receipt.transferId, receipt.sha256);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function pairedTransfer(dir, provider) {
  const hostId = process.env.LAB_PAIRED_HOST_ID;
  if (!hostId) return;
  const target = process.env.LAB_CONTROL_TARGET;
  if (!/^[a-z0-9][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(target || ''))
    throw Error('invalid_target');
  const send = (data) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        '/usr/bin/ssh',
        [
          '-F',
          '/dev/null',
          '-T',
          '-i',
          join(dir, 'market-pair'),
          '-o',
          'IdentitiesOnly=yes',
          '-o',
          'UserKnownHostsFile=' + join(dir, 'upload-known-hosts'),
          '-o',
          'StrictHostKeyChecking=yes',
          '-o',
          'BatchMode=yes',
          '-o',
          'ClearAllForwardings=yes',
          '-o',
          'ConnectTimeout=8',
          target,
          'import-market',
        ],
        { stdio: ['pipe', 'pipe', 'ignore'], timeout: 130000 },
      );
      let text = '';
      child.on('error', reject);
      child.stdin.on('error', reject);
      child.stdout.on('data', (chunk) => {
        text += chunk;
        if (text.length > 128) child.kill();
      });
      child.on('close', (code) =>
        code === 0 ? resolve(text.trim()) : reject(Error('transfer_failed')),
      );
      child.stdin.end(data);
    });
  return () => transfer({ provider, dir, hostId, send });
}
