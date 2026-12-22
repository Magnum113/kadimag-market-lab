import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

// Run fixed local UI code via stdin. Never put the OAuth URL in argv or SSH.
function macUI(source) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 100000,
    });
    let result = '';
    child.stdout.on('data', (data) => {
      result += data;
    });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve(result.trim() === 'true')
        : reject(Error('mac_ui_failed')),
    );
    child.stdin.end(source + '\n');
  });
}
function openBrowser(url) {
  return macUI(
    "ObjC.import('AppKit'); Boolean($.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(" +
      JSON.stringify(url) +
      ')))',
  );
}
function ask(enable, label) {
  const button = enable ? 'Включить' : 'Приостановить';
  const message = enable
    ? 'Разрешить прогнозы BTC/USDT каждые 4 часа? До шести запросов в сутки за счёт лимита ChatGPT. Модель получает только публичные свечи Bybit.'
    : 'Приостановить прогнозы BTC/USDT?';
  const text = message + '\n\nАккаунт ChatGPT · ' + label;
  return macUI(`const app=Application.currentApplication(); app.includeStandardAdditions=true; app.activate();
 const answer=app.displayDialog(${JSON.stringify(text)}, {withTitle:'Market Lab',buttons:['Отмена','${button}'],defaultButton:'Отмена',givingUpAfter:90});
 !answer.gaveUp && answer.buttonReturned==='${button}'`);
}
export function controls({
  provider,
  getEnabled,
  setEnabled,
  open = openBrowser,
  confirm = ask,
  now = Date.now,
}) {
  const callback = 'http://127.0.0.1:8796/auth/callback';
  let pending,
    confirming = false,
    nextAction = 0,
    errorUntil = 0;
  function status() {
    if (confirming) return 'confirm';
    if (errorUntil > now()) return 'failed';
    if (pending?.expiresAt > now()) return 'waiting';
    const s = provider.status();
    if (s.status !== 'ready' || !s.activeAccountId) return 'off';
    return getEnabled() === s.activeAccountId ? 'active' : 'paused';
  }
  function failed() {
    errorUntil = now() + 15000;
  }
  return {
    matches(url) {
      return (
        !!pending && pending.state === new URL(url).searchParams.get('state')
      );
    },
    finished(success) {
      pending = null;
      nextAction = 0;
      errorUntil = 0;
      if (!success) failed();
    },
    async run(action) {
      if (action === 'status') return status();
      if (!['connect', 'enable', 'pause'].includes(action)) return 'failed';
      if (confirming || nextAction > now()) return 'busy';
      nextAction = now() + 10000;
      errorUntil = 0;
      if (action === 'connect') {
        const previous = provider.getPendingSignIn();
        const url = new URL(
          previous?.authorizeUrl || provider.beginSignIn(callback),
        );
        const state = url.searchParams.get('state');
        if (
          url.origin !== 'https://auth.openai.com' ||
          url.pathname !== '/api/accounts/authorize' ||
          !state ||
          url.searchParams.get('redirect_uri') !== callback ||
          url.username ||
          url.password
        )
          return 'failed';
        const attempt = {
          state,
          expiresAt: previous?.expiresAt || now() + 600000,
        };
        pending = attempt;
        // A cold browser can take longer than the relay timeout. Acknowledge
        // locally queued work now, then report launch errors on the next poll.
        const launchFailure = () => {
          if (pending !== attempt) return;
          pending = null;
          failed();
        };
        Promise.resolve()
          .then(() => open(url.href))
          .then((opened) => {
            if (!opened) launchFailure();
          }, launchFailure);
        return 'waiting';
      }
      const enable = action === 'enable';
      if (status() !== (enable ? 'paused' : 'active')) return 'failed';
      const { activeAccountId: id, activeAccountLabel: label } =
        provider.status();
      confirming = true;
      confirm(enable, label || 'Market Lab')
        .then((yes) => {
          const current = provider.status();
          if (
            yes &&
            id === current.activeAccountId &&
            current.status === 'ready' &&
            (enable || getEnabled() === id)
          )
            setEnabled(enable ? id : null);
        })
        .catch(failed)
        .finally(() => {
          confirming = false;
        });
      return 'confirm';
    },
  };
}
export function connectDashboard(dir, control) {
  const target = process.env.LAB_CONTROL_TARGET;
  if (!target) return;
  if (!/^[a-z0-9][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(target))
    throw Error('control_target');
  function start() {
    const proc = spawn(
      '/usr/bin/ssh',
      [
        '-F',
        '/dev/null',
        '-T',
        '-i',
        join(dir, 'market-control'),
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
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=2',
        target,
        'market',
      ],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    proc.once('close', () => setTimeout(start, 10000));
    proc.on('error', () => proc.kill());
    proc.stdin.on('error', () => proc.kill());
    const lines = createInterface({ input: proc.stdout });
    lines.on('line', async (line) => {
      const match = /^(status|connect|enable|pause) ([0-9]{13})$/.exec(line);
      let result = 'failed';
      if (match && Math.abs(Number(match[2]) - Date.now()) < 10000) {
        try {
          result = await control.run(match[1]);
        } catch {}
      }
      proc.stdin.write(result + '\n');
    });
  }
  start();
}
