import { test } from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { controls } from './control.mjs';
import { settingsServer } from './settings.mjs';

const auth =
  'https://auth.openai.com/api/accounts/authorize?state=synthetic&redirect_uri=' +
  encodeURIComponent('http://127.0.0.1:8796/auth/callback');
test('the dashboard opens only OpenAI, confirms locally, and gets no callback fields', async () => {
  let time = 100000,
    active = null,
    enabled = null,
    visited,
    approve;
  const provider = {
    getPendingSignIn: () => null,
    beginSignIn: () => auth,
    finishSignIn: async () => {
      active = 'one';
    },
    status: () => ({
      status: active ? 'ready' : 'not_configured',
      activeAccountId: active,
    }),
  };
  const opts = {
    provider,
    getEnabled: () => enabled,
    setEnabled: (id) => {
      enabled = id;
    },
  };
  const control = controls({
    ...opts,
    open: async (url) => {
      visited = url;
      return true;
    },
    now: () => time,
    confirm: () =>
      new Promise((resolve) => {
        approve = resolve;
      }),
  });
  assert.equal(await control.run('status'), 'off');
  assert.equal(await control.run('connect'), 'waiting');
  assert.equal(visited, auth);
  assert.equal(await control.run('connect'), 'busy');
  assert.equal(
    control.matches('http://127.0.0.1:8796/auth/callback?state=wrong'),
    false,
  );
  const port = 18797;
  const app = settingsServer({ ...opts, control, port });
  app.listen(port, '127.0.0.1');
  await once(app, 'listening');
  try {
    const c = await fetch(
      'http://127.0.0.1:' + port + '/auth/callback?state=synthetic&code=secret',
      { redirect: 'manual' },
    );
    assert.equal(c.status, 303);
    assert.equal(
      c.headers.get('location'),
      'https://kadimag.ru/me/trading#astra',
    );
    assert.equal(c.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(await control.run('status'), 'paused');
    time += 11000;
    assert.equal(await control.run('enable'), 'confirm');
    assert.equal(enabled, null);
    active = 'two';
    approve(true);
    await new Promise(setImmediate);
    assert.equal(enabled, null);
    time += 11000;
    assert.equal(await control.run('enable'), 'confirm');
    approve(true);
    await new Promise(setImmediate);
    assert.equal(enabled, 'two');
    assert.equal(await control.run('status'), 'active');
    time += 11000;
    assert.equal(await control.run('pause'), 'confirm');
    approve(false);
    await new Promise(setImmediate);
    assert.equal(enabled, 'two');
  } finally {
    app.closeAllConnections();
    app.close();
    await once(app, 'close');
  }
});
test('unsafe destinations and unexpected actions are rejected without launching an app', async () => {
  for (const bad of [
    auth.replace('auth.openai.com', 'example.test'),
    auth.replace('8796', '9999'),
  ]) {
    let opens = 0;
    const control = controls({
      provider: { getPendingSignIn: () => null, beginSignIn: () => bad },
      open: () => {
        opens++;
      },
    });
    assert.equal(await control.run('disconnect'), 'failed');
    assert.equal(await control.run('connect'), 'failed');
    assert.equal(opens, 0);
  }
});

test('actual provider requests a local PKCE callback and handles declined consent', async () => {
  const { createAssistantProvider } = await import('./provider.ts');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(tmpdir() + '/market-auth-');
  try {
    const provider = createAssistantProvider({
      directory: dir,
      registrationMode: 'personal-local',
    });
    let auth;
    const control = controls({
      provider,
      getEnabled: () => null,
      open: async (url) => {
        auth = new URL(url);
        return true;
      },
    });
    assert.equal(await control.run('connect'), 'waiting');
    assert.equal(auth.origin, 'https://auth.openai.com');
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    const callback = new URL(auth.searchParams.get('redirect_uri'));
    assert.equal(callback.href, 'http://127.0.0.1:8796/auth/callback');
    callback.searchParams.set('state', auth.searchParams.get('state'));
    callback.searchParams.set('error', 'access_denied');
    assert.ok(control.matches(callback.href));
    await assert.rejects(provider.finishSignIn(callback.href));
    control.finished(false);
    assert.equal(await control.run('status'), 'failed');
    assert.notEqual(provider.status().status, 'ready');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cold launch never blocks SSH or replaces a completed sign-in with a late error', async () => {
  let finish,
    now = 0;
  const control = controls({
    provider: {
      getPendingSignIn: () => null,
      beginSignIn: () => auth,
      status: () => ({ status: 'ready', activeAccountId: 'one' }),
    },
    open: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    getEnabled: () => null,
    now: () => now,
  });
  assert.equal(await control.run('connect'), 'waiting');
  assert.equal(await control.run('status'), 'waiting');
  control.finished(true);
  finish(false);
  await new Promise(setImmediate);
  assert.equal(await control.run('status'), 'paused');
  now += 20000;
  assert.equal(await control.run('connect'), 'waiting');
  finish(false);
  await new Promise(setImmediate);
  assert.equal(await control.run('status'), 'failed');
});
