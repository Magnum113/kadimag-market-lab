import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
} from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AssistantGenerationInput,
  AssistantGenerationResult,
  AssistantProviderStatus,
} from './types.ts';

const AUTH = 'https://auth.openai.com';
const API = 'https://api.openai.com/v1';
const RESOURCE = API;
const SCOPE =
  'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const BOOTSTRAP_CLIENT = 'dynamic_agent_client';
const validClientId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-zA-Z0-9_-]{8,200}$/.test(value) &&
  value !== BOOTSTRAP_CLIENT;
export type RegistrationMode =
  | 'approved-private'
  | 'personal-local'
  | 'opensource-selfhosted';
type Registration = {
  id: string;
  clientId: string;
  createdAt: number;
  subject?: string;
  label?: string;
};
type Account = {
  id: string;
  label: string;
  subject: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  idToken: string;
  expiresAt: number;
  scopes: string[];
  model: string | null;
  revoked?: boolean;
  handoffId?: string;
};
export type ConnectionTransferReceipt = {
  transferId: string;
  accountId: string;
  sha256: string;
  sourceHostId: string;
  targetHostId: string;
};
type ConnectionTransfer = {
  schema: 'kadimag-market-lab-connection';
  version: 1;
  appName: string;
  transferId: string;
  sourceHostId: string;
  targetHostId: string;
  createdAt: number;
  expiresAt: number;
  account: Account;
  registration: Registration;
};
type ExportedConnection = {
  receipt: ConnectionTransferReceipt;
  accountFingerprint: string;
  bundle?: ConnectionTransfer;
  detached?: boolean;
};
const HOST_ID =
  /^urn:uuid:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TRANSFER_ID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_TRANSFER_BYTES = 256 * 1024;
const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
function transferParent(path: string) {
  if (!isAbsolute(path))
    throw new AssistantProviderError('invalid_transfer_path');
  const parent = lstatSync(dirname(path));
  if (
    !parent.isDirectory() ||
    parent.isSymbolicLink() ||
    parent.mode & 0o077 ||
    (process.getuid && parent.uid !== process.getuid())
  )
    throw new AssistantProviderError('unsafe_transfer_permissions');
}
function writeTransfer(path: string, payload: string) {
  transferParent(path);
  if (Buffer.byteLength(payload) > MAX_TRANSFER_BYTES)
    throw new AssistantProviderError('invalid_transfer');
  const fd = openSync(
    path,
    constants.O_CREAT |
      constants.O_EXCL |
      constants.O_WRONLY |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const bytes = Buffer.from(payload);
    let written = 0;
    while (written < bytes.length)
      written += writeSync(fd, bytes, written, bytes.length - written);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    unlinkSync(path);
    throw error;
  }
  closeSync(fd);
}
function readTransfer(path: string) {
  transferParent(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.mode & 0o077 ||
      info.nlink !== 1 ||
      info.size > MAX_TRANSFER_BYTES ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw new AssistantProviderError('unsafe_transfer_permissions');
    const bytes = Buffer.alloc(MAX_TRANSFER_BYTES + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, null);
      if (!read) break;
      count += read;
    }
    if (count > MAX_TRANSFER_BYTES)
      throw new AssistantProviderError('invalid_transfer');
    return bytes.subarray(0, count).toString('utf8');
  } finally {
    closeSync(fd);
  }
}
function exactObject(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}
function transferBundle(
  value: unknown,
  expectedAppName: string,
): ConnectionTransfer {
  if (
    !exactObject(value, [
      'schema',
      'version',
      'appName',
      'transferId',
      'sourceHostId',
      'targetHostId',
      'createdAt',
      'expiresAt',
      'account',
      'registration',
    ]) ||
    value.schema !== 'kadimag-market-lab-connection' ||
    value.version !== 1 ||
    value.appName !== expectedAppName ||
    typeof value.transferId !== 'string' ||
    !TRANSFER_ID.test(value.transferId) ||
    typeof value.sourceHostId !== 'string' ||
    !HOST_ID.test(value.sourceHostId) ||
    typeof value.targetHostId !== 'string' ||
    !HOST_ID.test(value.targetHostId) ||
    value.sourceHostId === value.targetHostId ||
    !Number.isSafeInteger(value.createdAt) ||
    !Number.isSafeInteger(value.expiresAt) ||
    Number(value.expiresAt) - Number(value.createdAt) !== 24 * 3600_000 ||
    Number(value.createdAt) > Date.now() + 60_000
  )
    throw new AssistantProviderError('invalid_transfer');
  const account = value.account,
    registration = value.registration;
  if (
    !exactObject(account, [
      'id',
      'label',
      'subject',
      'clientId',
      'accessToken',
      'refreshToken',
      'idToken',
      'expiresAt',
      'scopes',
      'model',
      'revoked',
    ]) ||
    typeof account.id !== 'string' ||
    !/^[a-f0-9]{64}$/.test(account.id) ||
    typeof account.label !== 'string' ||
    !account.label ||
    account.label.length > 200 ||
    typeof account.subject !== 'string' ||
    !account.subject ||
    account.subject.length > 4096 ||
    !validClientId(account.clientId) ||
    !['accessToken', 'refreshToken', 'idToken'].every(
      (key) =>
        typeof account[key] === 'string' &&
        (account[key] as string).length > 0 &&
        (account[key] as string).length <= 32_768,
    ) ||
    !Number.isSafeInteger(account.expiresAt) ||
    Number(account.expiresAt) <= 0 ||
    Number(account.expiresAt) > Date.now() + 366 * 86_400_000 ||
    !Array.isArray(account.scopes) ||
    account.scopes.length > 32 ||
    !account.scopes.every(
      (scope) =>
        typeof scope === 'string' && scope.length > 0 && scope.length <= 200,
    ) ||
    !account.scopes.includes('chatgpt.tokens.use.direct') ||
    !(
      account.model === null ||
      (typeof account.model === 'string' && account.model.length <= 200)
    ) ||
    (account.revoked !== undefined && account.revoked !== false) ||
    account.id !==
      createHash('sha256')
        .update(`${account.clientId}\0${account.subject}`)
        .digest('hex')
  )
    throw new AssistantProviderError('invalid_transfer');
  if (
    !exactObject(registration, [
      'id',
      'clientId',
      'createdAt',
      'subject',
      'label',
    ]) ||
    registration.id !== account.clientId ||
    registration.clientId !== account.clientId ||
    registration.subject !== account.subject ||
    (registration.label !== undefined &&
      registration.label !== account.label) ||
    !Number.isSafeInteger(registration.createdAt) ||
    Number(registration.createdAt) <= 0
  )
    throw new AssistantProviderError('invalid_transfer');
  return value as unknown as ConnectionTransfer;
}
type Pending = {
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
  clientId: string;
  registrationMode: RegistrationMode;
  expectedSubject?: string;
  phase: 'awaiting' | 'exchanging';
  binding?: string;
  selectionFingerprint: string;
};
type CompletedSignIn = {
  callbackHash: string;
  id: string;
  label: string;
  expiresAt: number;
  registrationMode: RegistrationMode;
  clientId: string;
};
export class AssistantProviderError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
export type AssistantProviderOptions = {
  directory: string;
  approvedClientId?: string;
  approvedClientIds?: string[];
  /** Explicit eligible deployment mode; closed applications default to approved-private. */
  registrationMode?: RegistrationMode;
  appName?: string;
  model?: string;
  fetch?: typeof fetch;
};

/** Credentials never enter the market journal database, public DTO, browser, or logs. */
export function createAssistantProvider(options: AssistantProviderOptions) {
  if (!isAbsolute(options.directory))
    throw new AssistantProviderError('invalid_credentials_path');
  const request = options.fetch ?? fetch;
  const clientId = options.approvedClientId;
  const registrationMode = options.registrationMode ?? 'approved-private';
  if (
    !['approved-private', 'personal-local', 'opensource-selfhosted'].includes(
      registrationMode,
    )
  )
    throw new AssistantProviderError('invalid_registration_mode');
  const dynamic = registrationMode !== 'approved-private';
  const appName = options.appName ?? 'Kadimag Market Lab';
  if (
    !appName.trim() ||
    appName.length > 100 ||
    appName
      .split('')
      .some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
  )
    throw new AssistantProviderError('invalid_app_name');
  // An issued ID in this database is never admission for the private VPS mode.
  const allowedClients = new Set(
    [clientId, ...(options.approvedClientIds ?? [])].filter(
      (id): id is string => validClientId(id),
    ),
  );
  const approved = dynamic || allowedClients.size > 0;
  function open() {
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(/* turbopackIgnore: true */ options.directory);
    if (!info.isDirectory() || info.isSymbolicLink() || info.mode & 0o077)
      throw new AssistantProviderError('unsafe_credentials_permissions');
    const keyPath = join(options.directory, 'credentials.key');
    if (!existsSync(/* turbopackIgnore: true */ keyPath)) {
      try {
        const fd = openSync(
          keyPath,
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_WRONLY |
            constants.O_NOFOLLOW,
          0o600,
        );
        try {
          writeSync(fd, randomBytes(32));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    for (const path of [
      keyPath,
      join(options.directory, 'connections.sqlite'),
    ]) {
      if (!existsSync(/* turbopackIgnore: true */ path)) continue;
      const stat = lstatSync(/* turbopackIgnore: true */ path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077)
        throw new AssistantProviderError('unsafe_credentials_permissions');
    }
    const key = readFileSync(/* turbopackIgnore: true */ keyPath);
    if (key.length !== 32)
      throw new AssistantProviderError('invalid_credentials_key');
    const path = join(options.directory, 'connections.sqlite');
    // Open the first file with restrictive permissions before SQLite creates its journal.
    const fd = openSync(
      path,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    fchmodSync(fd, 0o600);
    closeSync(fd);
    const db = new DatabaseSync(path);
    db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,body TEXT NOT NULL,lease TEXT,lease_until INTEGER NOT NULL DEFAULT 0);',
    );
    db.exec(
      'CREATE TABLE IF NOT EXISTS account_commands(request_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,at INTEGER NOT NULL);',
    );
    function seal(value: unknown) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from('kadimag-assistant-connection-v1'));
      return Buffer.concat([
        iv,
        cipher.update(JSON.stringify(value), 'utf8'),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString('base64');
    }
    function unseal<T>(value: string): T {
      const raw = Buffer.from(value, 'base64');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        raw.subarray(0, 12),
      );
      decipher.setAAD(Buffer.from('kadimag-assistant-connection-v1'));
      decipher.setAuthTag(raw.subarray(-16));
      return JSON.parse(
        Buffer.concat([
          decipher.update(raw.subarray(12, -16)),
          decipher.final(),
        ]).toString('utf8'),
      );
    }
    function setting(name: string) {
      return (
        db.prepare('SELECT value FROM settings WHERE key=?').get(name) as
          | { value: string }
          | undefined
      )?.value;
    }
    function set(name: string, value: string) {
      db.prepare(
        'INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run(name, value);
    }
    // Concurrent first use must never replace the installation's host identity.
    db.prepare(
      "INSERT OR IGNORE INTO settings(key,value) VALUES('host',?)",
    ).run(`urn:uuid:${randomUUID()}`);
    const account = (id: string): Account | undefined => {
      const row = db.prepare('SELECT body FROM accounts WHERE id=?').get(id) as
        | { body: string }
        | undefined;
      return row ? unseal<Account>(row.body) : undefined;
    };
    function save(value: Account, freshConnection = false) {
      db.prepare(
        freshConnection
          ? 'INSERT INTO accounts(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,lease=NULL,lease_until=0'
          : 'INSERT INTO accounts(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
      ).run(value.id, seal(value));
    }
    const registration = (id: string): Registration | undefined => {
      const value = setting(`registration:${id}`);
      return value ? unseal<Registration>(value) : undefined;
    };
    function registrations() {
      return (
        db
          .prepare("SELECT value FROM settings WHERE key LIKE 'registration:%'")
          .all() as Array<{
          value: string;
        }>
      ).map((row) => unseal<Registration>(row.value));
    }
    function isAllowedClient(id: string) {
      return (
        validClientId(id) &&
        (allowedClients.has(id) ||
          (dynamic && registration(id)?.clientId === id))
      );
    }
    return {
      db,
      seal,
      unseal,
      setting,
      set,
      account,
      save,
      registration,
      registrations,
      isAllowedClient,
    };
  }
  async function json(url: string, init?: RequestInit) {
    const response = await request(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      cache: 'no-store',
    });
    if (!response.ok) {
      // Never include upstream body: it may contain private values, access tokens or prompts.
      let invalidGrant = false;
      if (response.status === 400) {
        try {
          invalidGrant =
            JSON.parse(await boundedText(response, 16_384)).error ===
            'invalid_grant';
        } catch {
          /* Keep only the safe category. */
        }
      }
      throw new AssistantProviderError(
        response.status === 401 || invalidGrant
          ? 'auth_required'
          : response.status === 429
            ? 'usage_limit'
            : response.status === 403
              ? 'access_denied'
              : 'provider_unavailable',
      );
    }
    const text = await boundedText(response, 1024 * 1024);
    try {
      return JSON.parse(text);
    } catch {
      throw new AssistantProviderError('invalid_provider_response');
    }
  }
  async function validateIdentity(
    token: string,
    nonce: string | undefined,
    expectedSubject?: string,
    expectedClientId = clientId,
    allowHistoricExpiry = false,
  ) {
    if (token.length > 32_768)
      throw new AssistantProviderError('invalid_identity');
    try {
      const parts = token.split('.');
      if (parts.length !== 3) throw Error();
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      if (header.alg !== 'RS256' || typeof header.kid !== 'string')
        throw Error();
      const jwks = await json(`${AUTH}/.well-known/jwks.json`);
      const jwk = jwks.keys?.find(
        (value: { kid: string; kty: string; alg?: string; use?: string }) =>
          value.kid === header.kid &&
          value.kty === 'RSA' &&
          (!value.alg || value.alg === 'RS256') &&
          (!value.use || value.use === 'sig'),
      );
      if (
        !jwk ||
        !verify(
          'RSA-SHA256',
          Buffer.from(`${parts[0]}.${parts[1]}`),
          createPublicKey({ key: jwk, format: 'jwk' }),
          Buffer.from(parts[2], 'base64url'),
        )
      )
        throw Error();
      if (
        claims.iss !== AUTH ||
        !(Array.isArray(claims.aud)
          ? claims.aud.includes(expectedClientId)
          : claims.aud === expectedClientId) ||
        !Number.isFinite(claims.exp) ||
        (!allowHistoricExpiry && claims.exp * 1000 <= Date.now()) ||
        (claims.nbf !== undefined &&
          (!Number.isFinite(claims.nbf) ||
            claims.nbf * 1000 > Date.now() + 60_000)) ||
        (claims.iat !== undefined &&
          (!Number.isFinite(claims.iat) ||
            claims.iat * 1000 > Date.now() + 60_000)) ||
        (claims.azp !== undefined && claims.azp !== expectedClientId) ||
        (Array.isArray(claims.aud) &&
          claims.aud.length > 1 &&
          claims.azp !== expectedClientId) ||
        (nonce !== undefined && claims.nonce !== nonce) ||
        typeof claims.sub !== 'string' ||
        !claims.sub ||
        (expectedSubject && claims.sub !== expectedSubject)
      )
        throw Error();
      return {
        subject: claims.sub as string,
        label:
          typeof claims.email === 'string'
            ? claims.email.slice(0, 200)
            : 'Аккаунт ChatGPT',
      };
    } catch {
      throw new AssistantProviderError('invalid_identity');
    }
  }
  async function bearer(id: string, forceRefresh = false) {
    const state = open();
    let account: Account;
    const lease = randomUUID();
    try {
      const saved = state.account(id);
      if (
        !approved ||
        !saved ||
        !state.isAllowedClient(saved.clientId) ||
        saved.revoked ||
        !saved.scopes.includes('chatgpt.tokens.use.direct')
      )
        throw new AssistantProviderError('auth_required');
      if (saved.handoffId)
        throw new AssistantProviderError('transfer_in_progress');
      account = saved;
      if (!forceRefresh && account.expiresAt > Date.now() + 60_000)
        return account;
      const acquired = state.db
        .prepare(
          'UPDATE accounts SET lease=?,lease_until=? WHERE id=? AND lease_until<?',
        )
        .run(lease, Date.now() + 90_000, id, Date.now());
      if (Number(acquired.changes) !== 1)
        throw new AssistantProviderError('busy');
    } finally {
      state.db.close();
    }
    try {
      const tokens = await json(`${AUTH}/api/accounts/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: account.clientId,
          refresh_token: account.refreshToken,
          resource: RESOURCE,
        }),
      });
      if (
        typeof tokens.access_token !== 'string' ||
        !tokens.access_token ||
        tokens.access_token.length > 32_768 ||
        (tokens.refresh_token !== undefined &&
          (typeof tokens.refresh_token !== 'string' ||
            !tokens.refresh_token ||
            tokens.refresh_token.length > 32_768)) ||
        (tokens.token_type !== undefined &&
          String(tokens.token_type).toLowerCase() !== 'bearer') ||
        !Number.isFinite(tokens.expires_in) ||
        tokens.expires_in <= 0 ||
        (tokens.id_token !== undefined &&
          (typeof tokens.id_token !== 'string' || !tokens.id_token)) ||
        (tokens.scope !== undefined &&
          (typeof tokens.scope !== 'string' ||
            !tokens.scope.split(/\s+/).includes('chatgpt.tokens.use.direct')))
      )
        throw new AssistantProviderError('auth_required');
      const next = {
        ...account,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? account.refreshToken,
        idToken: tokens.id_token ?? account.idToken,
        expiresAt: Date.now() + tokens.expires_in * 1000,
        scopes: tokens.scope?.split(/\s+/) ?? account.scopes,
      };
      if (tokens.id_token)
        await validateIdentity(
          tokens.id_token,
          undefined,
          account.subject,
          account.clientId,
        );
      const updated = open();
      try {
        // A disconnect during refresh wins: never resurrect removed credentials.
        const changed = updated.db
          .prepare('UPDATE accounts SET body=? WHERE id=? AND lease=?')
          .run(updated.seal(next), id, lease);
        if (Number(changed.changes) !== 1)
          throw new AssistantProviderError('auth_required');
        return next;
      } finally {
        updated.db.close();
      }
    } catch (error) {
      if (
        error instanceof AssistantProviderError &&
        error.code === 'auth_required'
      ) {
        const failed = open();
        try {
          const value = failed.account(id);
          // A newer sign-in clears this lease; an old refresh must not revoke it.
          if (value)
            failed.db
              .prepare('UPDATE accounts SET body=? WHERE id=? AND lease=?')
              .run(failed.seal({ ...value, revoked: true }), id, lease);
        } finally {
          failed.db.close();
        }
      }
      throw error;
    } finally {
      const release = open();
      try {
        release.db
          .prepare(
            'UPDATE accounts SET lease=NULL,lease_until=0 WHERE id=? AND lease=?',
          )
          .run(id, lease);
      } finally {
        release.db.close();
      }
    }
  }
  function authorizationUrl(pending: Pending, host: string) {
    const params = new URLSearchParams({
      client_id: pending.clientId,
      ext_agent_host_id: host,
      response_type: 'code',
      redirect_uri: pending.redirectUri,
      scope: SCOPE,
      resource: RESOURCE,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256')
        .update(pending.verifier)
        .digest('base64url'),
    });
    if (dynamic && pending.clientId === BOOTSTRAP_CLIENT) params.set('agent_name_hint', appName);
    return `${AUTH}/api/accounts/authorize?${params}`;
  }
  function validateBinding(binding: unknown) {
    if (
      binding !== undefined &&
      (typeof binding !== 'string' || !/^[A-Za-z0-9_:-]{1,200}$/.test(binding))
    )
      throw new AssistantProviderError('invalid_callback');
  }
  return {
    prepareTransferHost() {
      if (registrationMode !== 'opensource-selfhosted')
        throw new AssistantProviderError('invalid_transfer_mode');
      const state = open();
      try {
        const hostId = state.setting('host')!;
        state.set('prepared-transfer-host', hostId);
        return { hostId, registrationMode };
      } finally {
        state.db.close();
      }
    },
    exportConnectionToFile(
      path: string,
      selection: { targetHostId: string; accountId?: string },
    ) {
      if (!dynamic) throw new AssistantProviderError('approval_required');
      if (!HOST_ID.test(selection.targetHostId))
        throw new AssistantProviderError('invalid_transfer');
      const state = open();
      let created = false;
      try {
        state.db.exec('BEGIN IMMEDIATE');
        const sourceHostId = state.setting('host')!;
        if (sourceHostId === selection.targetHostId)
          throw new AssistantProviderError('invalid_transfer');
        const accountId = selection.accountId ?? state.setting('active');
        const account = accountId ? state.account(accountId) : undefined;
        if (
          !account ||
          account.revoked ||
          !state.isAllowedClient(account.clientId)
        )
          throw new AssistantProviderError('auth_required');
        if (account.handoffId) {
          const value = state.setting(`exported-transfer:${account.handoffId}`);
          const exported = value
            ? state.unseal<ExportedConnection>(value)
            : undefined;
          if (
            !exported?.bundle ||
            exported.receipt.targetHostId !== selection.targetHostId
          )
            throw new AssistantProviderError('transfer_conflict');
          const payload = JSON.stringify(exported.bundle);
          if (existsSync(path)) {
            if (
              createHash('sha256').update(readTransfer(path)).digest('hex') !==
              exported.receipt.sha256
            )
              throw new AssistantProviderError('transfer_conflict');
          } else {
            writeTransfer(path, payload);
            created = true;
          }
          state.db.exec('COMMIT');
          return exported.receipt;
        }
        const lease = state.db
          .prepare('SELECT lease_until FROM accounts WHERE id=?')
          .get(account.id) as { lease_until: number };
        const pending = state.setting('pending');
        if (
          lease.lease_until > Date.now() ||
          (pending && state.unseal<Pending>(pending).expiresAt > Date.now())
        )
          throw new AssistantProviderError('busy');
        const registration = state.registration(account.clientId);
        if (!registration || registration.subject !== account.subject)
          throw new AssistantProviderError('invalid_registration');
        const transferId = randomUUID();
        const createdAt = Date.now();
        const bundle = transferBundle(
          {
            schema: 'kadimag-market-lab-connection',
            version: 1,
            appName,
            transferId,
            sourceHostId,
            targetHostId: selection.targetHostId,
            createdAt,
            expiresAt: createdAt + 24 * 3600_000,
            account,
            registration,
          },
          appName,
        );
        const payload = JSON.stringify(bundle);
        const receipt: ConnectionTransferReceipt = {
          transferId,
          accountId: account.id,
          sha256: createHash('sha256').update(payload).digest('hex'),
          sourceHostId,
          targetHostId: selection.targetHostId,
        };
        state.save({ ...account, handoffId: transferId }, true);
        state.set(
          `exported-transfer:${transferId}`,
          state.seal({
            receipt,
            bundle,
            accountFingerprint: fingerprint(account),
          } satisfies ExportedConnection),
        );
        writeTransfer(path, payload);
        created = true;
        state.db.exec('COMMIT');
        return receipt;
      } catch (error) {
        state.db.exec('ROLLBACK');
        if (created) {
          try {
            unlinkSync(path);
          } catch {
            /* Preserve the original failure. */
          }
        }
        throw error;
      } finally {
        state.db.close();
      }
    },
    async importConnectionFromFile(path: string) {
      if (registrationMode !== 'opensource-selfhosted')
        throw new AssistantProviderError('invalid_transfer_mode');
      const raw = readTransfer(path);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new AssistantProviderError('invalid_transfer');
      }
      const bundle = transferBundle(parsed, appName);
      const digest = createHash('sha256').update(raw).digest('hex');
      const receipt: ConnectionTransferReceipt = {
        transferId: bundle.transferId,
        accountId: bundle.account.id,
        sha256: digest,
        sourceHostId: bundle.sourceHostId,
        targetHostId: bundle.targetHostId,
      };
      const before = open();
      try {
        if (
          before.setting('prepared-transfer-host') !== before.setting('host') ||
          before.setting('host') !== bundle.targetHostId
        )
          throw new AssistantProviderError('transfer_host_mismatch');
        const prior = before.setting(`imported-transfer:${bundle.transferId}`);
        if (prior) {
          const imported = before.unseal<ConnectionTransferReceipt>(prior);
          if (imported.sha256 !== digest)
            throw new AssistantProviderError('transfer_conflict');
          return imported;
        }
      } finally {
        before.db.close();
      }
      if (bundle.expiresAt <= Date.now())
        throw new AssistantProviderError('transfer_expired');
      // A transferred ID token is historical signed identity, not fresh admission.
      // Current authority must be checked with explicit VM refresh + completed smoke before activation.
      const identity = await validateIdentity(
        bundle.account.idToken,
        undefined,
        bundle.account.subject,
        bundle.account.clientId,
        true,
      );
      if (identity.label !== bundle.account.label)
        throw new AssistantProviderError('invalid_identity');
      const state = open();
      try {
        state.db.exec('BEGIN IMMEDIATE');
        if (
          state.setting('prepared-transfer-host') !== state.setting('host') ||
          state.setting('host') !== bundle.targetHostId
        )
          throw new AssistantProviderError('transfer_host_mismatch');
        const prior = state.setting(`imported-transfer:${bundle.transferId}`);
        if (prior) {
          const imported = state.unseal<ConnectionTransferReceipt>(prior);
          if (imported.sha256 !== digest)
            throw new AssistantProviderError('transfer_conflict');
          state.db.exec('COMMIT');
          return imported;
        }
        const pending = state.setting('pending');
        const registration = state.registration(bundle.account.clientId);
        if (
          state.account(bundle.account.id) ||
          (registration?.subject &&
            registration.subject !== bundle.account.subject) ||
          (pending && state.unseal<Pending>(pending).expiresAt > Date.now())
        )
          throw new AssistantProviderError('transfer_conflict');
        state.set(
          `registration:${bundle.registration.id}`,
          state.seal(bundle.registration),
        );
        state.save(bundle.account, true);
        state.set('active', bundle.account.id);
        state.set(
          `imported-transfer:${bundle.transferId}`,
          state.seal(receipt),
        );
        state.db.exec('COMMIT');
        return receipt;
      } catch (error) {
        state.db.exec('ROLLBACK');
        throw error;
      } finally {
        state.db.close();
      }
    },
    detachTransferredConnection(transferId: string, sha256: string) {
      if (!dynamic) throw new AssistantProviderError('approval_required');
      if (!TRANSFER_ID.test(transferId) || !/^[a-f0-9]{64}$/.test(sha256))
        throw new AssistantProviderError('invalid_transfer');
      const state = open();
      try {
        state.db.exec('BEGIN IMMEDIATE');
        const value = state.setting(`exported-transfer:${transferId}`);
        const exported = value
          ? state.unseal<ExportedConnection>(value)
          : undefined;
        if (!exported || exported.receipt.sha256 !== sha256)
          throw new AssistantProviderError('transfer_conflict');
        const account = state.account(exported.receipt.accountId);
        if (!exported.detached) {
          if (!account || account.handoffId !== transferId)
            throw new AssistantProviderError('transfer_conflict');
          const { handoffId: _hold, ...original } = account;
          if (fingerprint(original) !== exported.accountFingerprint)
            throw new AssistantProviderError('transfer_conflict');
          state.db.prepare('DELETE FROM accounts WHERE id=?').run(account.id);
          if (state.setting('active') === account.id) state.set('active', '');
          state.set(
            `exported-transfer:${transferId}`,
            state.seal({
              receipt: exported.receipt,
              accountFingerprint: exported.accountFingerprint,
              detached: true,
            } satisfies ExportedConnection),
          );
        }
        state.db.exec('COMMIT');
        return { detached: true, accountId: exported.receipt.accountId };
      } catch (error) {
        state.db.exec('ROLLBACK');
        throw error;
      } finally {
        state.db.close();
      }
    },
    status(): AssistantProviderStatus {
      const state = open();
      try {
        const activeId = state.setting('active') ?? null;
        const active = activeId ? state.account(activeId) : undefined;
        const storedAccounts = (
          state.db
            .prepare('SELECT id FROM accounts ORDER BY rowid')
            .all() as Array<{ id: string }>
        ).map(({ id }) => state.account(id)!);
        const transferring = storedAccounts.some(
          (account) => !!account.handoffId,
        );
        const accounts = storedAccounts.map((a) => ({
          id: a.id,
          label: a.label,
          status:
            a.handoffId || a.revoked || !state.isAllowedClient(a.clientId)
              ? ('auth_required' as const)
              : ('ready' as const),
        }));
        return {
          configured: !!active && state.isAllowedClient(active.clientId),
          status: !approved
            ? 'not_configured'
            : !active
              ? 'not_configured'
              : active.handoffId
                ? 'unavailable'
                : active.revoked || !state.isAllowedClient(active.clientId)
                  ? 'auth_required'
                  : 'ready',
          activeAccountId: active?.id ?? null,
          activeAccountLabel: active?.label ?? null,
          provider: 'chatgpt-plan',
          model: active?.model ?? null,
          accounts,
          canConnect: approved && !transferring,
          registrationMode,
          registrations: dynamic
            ? state.registrations().map((registration) => ({
                id: registration.id,
                label: registration.label ?? appName,
                hasAccount: storedAccounts.some((account) => account.clientId === registration.clientId),
                status: registration.subject
                  ? ('connected' as const)
                  : ('registered' as const),
              }))
            : [],
          connectionReason: !approved
            ? 'approval_required'
            : !active || active.revoked
              ? 'sign_in_required'
              : null,
        };
      } finally {
        state.db.close();
      }
    },
    async accountAction(
      action: 'select' | 'disconnect',
      id: string,
      requestId: string = randomUUID(),
    ) {
      const state = open();
      let value: Account | undefined;
      try {
        state.db.exec('BEGIN IMMEDIATE');
        if (state.account(id)?.handoffId)
          throw new AssistantProviderError('transfer_in_progress');
        const fingerprint = `${action}:${id}`;
        const replay = state.db
          .prepare(
            'SELECT fingerprint FROM account_commands WHERE request_id=?',
          )
          .get(requestId) as { fingerprint: string } | undefined;
        if (replay) {
          if (replay.fingerprint !== fingerprint)
            throw new AssistantProviderError('invalid_account');
          state.db.exec('COMMIT');
          return;
        }
        const count = state.db
          .prepare('SELECT COUNT(*) n FROM account_commands WHERE at>?')
          .get(Date.now() - 3600_000) as { n: number };
        if (Number(count.n) >= 30)
          throw new AssistantProviderError('rate_limited');
        state.db
          .prepare('INSERT INTO account_commands VALUES(?,?,?)')
          .run(requestId, fingerprint, Date.now());
        state.db
          .prepare('DELETE FROM account_commands WHERE at<?')
          .run(Date.now() - 30 * 86_400_000);
        const account = state.account(id);
        if (!account) {
          if (action === 'disconnect') {
            state.db.exec('COMMIT');
            return;
          }
          throw new AssistantProviderError('invalid_account');
        }
        value = account;
        if (action === 'select') {
          state.set('active', id);
          state.db.exec('COMMIT');
          return;
        }
        // Remove locally even if revocation is unavailable. The owner history is in another database.
        state.db.prepare('DELETE FROM accounts WHERE id=?').run(id);
        if (state.setting('active') === id) state.set('active', '');
        state.db.exec('COMMIT');
      } catch (error) {
        state.db.exec('ROLLBACK');
        throw error;
      } finally {
        state.db.close();
      }
      try {
        await request(`${AUTH}/api/accounts/oauth/revoke`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            token: value!.refreshToken,
            token_type_hint: 'refresh_token',
            client_id: value!.clientId,
          }),
        });
      } catch {
        /* Local sign-out remains effective. */
      }
    },
    getPendingSignIn(binding?: string) {
      validateBinding(binding);
      const state = open();
      try {
        const value = state.setting('pending');
        const pending = value ? state.unseal<Pending>(value) : undefined;
        return approved &&
          pending &&
          pending.expiresAt > Date.now() &&
          pending.registrationMode === registrationMode &&
          pending.phase === 'awaiting' &&
          pending.binding === binding
          ? {
              authorizeUrl: authorizationUrl(pending, state.setting('host')!),
              expiresAt: pending.expiresAt,
            }
          : null;
      } finally {
        state.db.close();
      }
    },
    beginSignIn(
      redirectUri: string,
      selection: {
        accountId?: string;
        registrationId?: string;
        binding?: string;
      } = {},
    ) {
      if (!approved) throw new AssistantProviderError('approval_required');
      validateBinding(selection.binding);
      let callback: URL;
      try {
        callback = new URL(redirectUri);
      } catch {
        throw new AssistantProviderError('invalid_callback');
      }
      if (
        callback.protocol !== 'http:' ||
        callback.hostname !== '127.0.0.1' ||
        callback.pathname !== '/auth/callback' ||
        callback.search ||
        callback.hash ||
        callback.username ||
        callback.password ||
        callback.origin + callback.pathname !== redirectUri
      )
        throw new AssistantProviderError('invalid_callback');
      if (selection.accountId && selection.registrationId)
        throw new AssistantProviderError('invalid_account');
      const selectionFingerprint = createHash('sha256')
        .update(
          JSON.stringify({
            redirectUri,
            registrationMode,
            accountId: selection.accountId ?? null,
            registrationId: selection.registrationId ?? null,
          }),
        )
        .digest('hex');
      const state = open();
      try {
        state.db.exec('BEGIN IMMEDIATE');
        const held = (
          state.db.prepare('SELECT id FROM accounts').all() as Array<{
            id: string;
          }>
        ).some(({ id }) => !!state.account(id)?.handoffId);
        if (held) throw new AssistantProviderError('transfer_in_progress');
        if (selection.binding) {
          const completed = state.setting(
            `completed-sign-in:${selection.binding}`,
          );
          if (
            completed &&
            state.unseal<CompletedSignIn>(completed).expiresAt > Date.now()
          )
            throw new AssistantProviderError('invalid_callback');
        }
        const existing = state.setting('pending');
        const attempt = existing ? state.unseal<Pending>(existing) : undefined;
        if (
          attempt &&
          attempt.expiresAt > Date.now() &&
          attempt.binding !== undefined
        ) {
          if (
            selection.binding !== attempt.binding ||
            attempt.phase !== 'awaiting' ||
            attempt.registrationMode !== registrationMode ||
            attempt.redirectUri !== redirectUri
          )
            throw new AssistantProviderError('busy');
          if (attempt.selectionFingerprint !== selectionFingerprint)
            throw new AssistantProviderError('invalid_callback');
          state.db.exec('COMMIT');
          return authorizationUrl(attempt, state.setting('host')!);
        }
        let selectedClientId = dynamic ? BOOTSTRAP_CLIENT : clientId;
        let expectedSubject: string | undefined;
        if (selection.accountId) {
          const account = state.account(selection.accountId);
          if (!account || !state.isAllowedClient(account.clientId))
            throw new AssistantProviderError('invalid_account');
          selectedClientId = account.clientId;
          expectedSubject = account.subject;
        } else if (selection.registrationId) {
          const registration = state.registration(selection.registrationId);
          if (
            !dynamic ||
            !registration ||
            !state.isAllowedClient(registration.clientId)
          )
            throw new AssistantProviderError('invalid_registration');
          selectedClientId = registration.clientId;
          expectedSubject = registration.subject;
        }
        if (!selectedClientId)
          throw new AssistantProviderError('approval_required');
        const pending: Pending = {
          state: randomBytes(32).toString('base64url'),
          nonce: randomBytes(32).toString('base64url'),
          verifier: randomBytes(48).toString('base64url'),
          redirectUri,
          expiresAt: Date.now() + 600_000,
          clientId: selectedClientId,
          expectedSubject,
          registrationMode,
          phase: 'awaiting',
          binding: selection.binding,
          selectionFingerprint,
        };
        state.set('pending', state.seal(pending));
        state.db.exec('COMMIT');
        return authorizationUrl(pending, state.setting('host')!);
      } catch (error) {
        state.db.exec('ROLLBACK');
        throw error;
      } finally {
        state.db.close();
      }
    },
    cancelSignIn(options: { binding?: string } = {}) {
      validateBinding(options.binding);
      const state = open();
      try {
        state.db.exec('BEGIN IMMEDIATE');
        const value = state.setting('pending');
        const pending = value ? state.unseal<Pending>(value) : undefined;
        if (pending && pending.binding !== options.binding)
          throw new AssistantProviderError('invalid_callback');
        state.db.prepare("DELETE FROM settings WHERE key='pending'").run();
        state.db.exec('COMMIT');
      } catch (error) {
        state.db.exec('ROLLBACK');
        throw error;
      } finally {
        state.db.close();
      }
    },
    async finishSignIn(
      callbackUrl: string,
      options: { binding?: string } = {},
    ) {
      if (!approved) throw new AssistantProviderError('approval_required');
      validateBinding(options.binding);
      let callback: URL;
      try {
        callback = new URL(callbackUrl);
      } catch {
        throw new AssistantProviderError('invalid_callback');
      }
      // Reject malformed callbacks before consuming the valid pending attempt.
      if (
        callbackUrl.length > 32_768 ||
        callback.hash ||
        callback.username ||
        callback.password ||
        callback.searchParams.getAll('state').length !== 1 ||
        callback.searchParams.getAll('code').length > 1 ||
        callback.searchParams.getAll('client_id').length > 1 ||
        callback.searchParams.getAll('error').length > 1 ||
        (callback.searchParams.has('error') &&
          callback.searchParams.has('code'))
      )
        throw new AssistantProviderError('invalid_callback');
      const state = open();
      const callbackHash = createHash('sha256')
        .update(callbackUrl)
        .digest('hex');
      let pending: Pending;
      let exchangeClientId: string;
      let denied = false;
      try {
        state.db.exec('BEGIN IMMEDIATE');
        if (options.binding) {
          const completed = state.setting(
            `completed-sign-in:${options.binding}`,
          );
          if (completed) {
            const result = state.unseal<CompletedSignIn>(completed);
            if (result.expiresAt > Date.now()) {
              if (
                result.callbackHash !== callbackHash ||
                result.registrationMode !== registrationMode ||
                !state.isAllowedClient(result.clientId)
              )
                throw new AssistantProviderError('invalid_callback');
              state.db.exec('COMMIT');
              return { id: result.id, label: result.label };
            }
          }
        }
        const encrypted = state.setting('pending');
        if (!encrypted) throw new AssistantProviderError('invalid_callback');
        pending = state.unseal<Pending>(encrypted);
        if (
          callback.origin + callback.pathname !== pending.redirectUri ||
          callback.searchParams.get('state') !== pending.state ||
          pending.expiresAt <= Date.now() ||
          pending.registrationMode !== registrationMode ||
          pending.phase !== 'awaiting' ||
          pending.binding !== options.binding
        )
          throw new AssistantProviderError('invalid_callback');
        denied = callback.searchParams.has('error');
        const issued = callback.searchParams.get('client_id');
        const code = callback.searchParams.get('code');
        if (!denied && (!code || code.length > 16_384))
          throw new AssistantProviderError('invalid_callback');
        if (pending.clientId === BOOTSTRAP_CLIENT) {
          if (!dynamic || (!denied && !validClientId(issued)))
            throw new AssistantProviderError('invalid_callback');
          exchangeClientId = issued ?? '';
        } else {
          if (
            !validClientId(pending.clientId) ||
            !state.isAllowedClient(pending.clientId) ||
            (issued !== null && issued !== pending.clientId)
          )
            throw new AssistantProviderError('invalid_callback');
          exchangeClientId = pending.clientId;
        }
        if (denied) {
          state.db.prepare("DELETE FROM settings WHERE key='pending'").run();
        } else {
          // The issued concrete registration survives token/network failures and process restarts.
          // It grants no account access until a signed ID token has been validated.
          if (dynamic) {
            const registration = state.registration(exchangeClientId);
            if (!registration && state.registrations().length >= 32)
              throw new AssistantProviderError('registration_limit');
            state.set(
              `registration:${exchangeClientId}`,
              state.seal(
                registration ??
                  ({
                    id: exchangeClientId,
                    clientId: exchangeClientId,
                    createdAt: Date.now(),
                  } satisfies Registration),
              ),
            );
          }
          state.set('pending', state.seal({ ...pending, phase: 'exchanging' }));
        }
        state.db.exec('COMMIT');
      } catch (error) {
        state.db.exec('ROLLBACK');
        throw error;
      } finally {
        state.db.close();
      }
      if (denied) throw new AssistantProviderError('access_denied');
      try {
        const tokens = await json(`${AUTH}/api/accounts/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: exchangeClientId,
            code: callback.searchParams.get('code')!,
            code_verifier: pending.verifier,
            redirect_uri: pending.redirectUri,
            resource: RESOURCE,
          }),
        });
        if (
          typeof tokens.id_token !== 'string' ||
          !tokens.id_token ||
          typeof tokens.access_token !== 'string' ||
          !tokens.access_token ||
          tokens.access_token.length > 32_768 ||
          typeof tokens.refresh_token !== 'string' ||
          !tokens.refresh_token ||
          tokens.refresh_token.length > 32_768 ||
          (tokens.token_type !== undefined &&
            String(tokens.token_type).toLowerCase() !== 'bearer') ||
          !Number.isFinite(tokens.expires_in) ||
          tokens.expires_in <= 0 ||
          typeof tokens.scope !== 'string' ||
          !tokens.scope.split(/\s+/).includes('chatgpt.tokens.use.direct')
        )
          throw new AssistantProviderError('auth_required');
        const identity = await validateIdentity(
          tokens.id_token,
          pending.nonce,
          pending.expectedSubject,
          exchangeClientId,
        );
        const id = createHash('sha256')
          .update(`${exchangeClientId}\0${identity.subject}`)
          .digest('hex');
        const saved = open();
        try {
          saved.db.exec('BEGIN IMMEDIATE');
          const current = saved.setting('pending');
          const attempt = current ? saved.unseal<Pending>(current) : undefined;
          if (
            attempt?.state !== pending.state ||
            attempt.phase !== 'exchanging' ||
            attempt.expiresAt <= Date.now()
          )
            throw new AssistantProviderError('invalid_callback');
          const registration = dynamic
            ? saved.registration(exchangeClientId)
            : undefined;
          if (
            registration?.subject &&
            registration.subject !== identity.subject
          )
            throw new AssistantProviderError('invalid_identity');
          saved.save(
            {
              id,
              ...identity,
              clientId: exchangeClientId,
              accessToken: tokens.access_token,
              refreshToken: tokens.refresh_token,
              idToken: tokens.id_token,
              expiresAt: Date.now() + tokens.expires_in * 1000,
              scopes: tokens.scope.split(/\s+/),
              model: null,
            },
            true,
          );
          if (registration)
            saved.set(
              `registration:${exchangeClientId}`,
              saved.seal({ ...registration, ...identity }),
            );
          saved.set('active', id);
          if (pending.binding) {
            saved.set(
              `completed-sign-in:${pending.binding}`,
              saved.seal({
                callbackHash,
                id,
                label: identity.label,
                expiresAt: Date.now() + 30 * 86_400_000,
                registrationMode,
                clientId: exchangeClientId,
              } satisfies CompletedSignIn),
            );
            const completions = saved.db
              .prepare(
                "SELECT key,value FROM settings WHERE key LIKE 'completed-sign-in:%'",
              )
              .all() as Array<{ key: string; value: string }>;
            for (const completion of completions) {
              if (
                saved.unseal<CompletedSignIn>(completion.value).expiresAt <=
                Date.now()
              )
                saved.db
                  .prepare('DELETE FROM settings WHERE key=?')
                  .run(completion.key);
            }
          }
          saved.db.prepare("DELETE FROM settings WHERE key='pending'").run();
          saved.db.exec('COMMIT');
        } catch (error) {
          saved.db.exec('ROLLBACK');
          throw error;
        } finally {
          saved.db.close();
        }
        return { id, label: identity.label };
      } finally {
        const cleanup = open();
        try {
          cleanup.db.exec('BEGIN IMMEDIATE');
          const value = cleanup.setting('pending');
          if (value && cleanup.unseal<Pending>(value).state === pending.state)
            cleanup.db
              .prepare("DELETE FROM settings WHERE key='pending'")
              .run();
          cleanup.db.exec('COMMIT');
        } catch {
          // Preserve the exchange outcome. An interrupted cleanup leaves a non-replayable
          // exchanging attempt, which expires or can be explicitly cancelled.
          try {
            cleanup.db.exec('ROLLBACK');
          } catch {
            /* The database may already be unavailable. */
          }
        } finally {
          cleanup.db.close();
        }
      }
    },
    /** Explicit local connection check. Rotates the selected credentials without exposing them. */
    async refreshConnection(accountId?: string) {
      if (!approved) throw new AssistantProviderError('approval_required');
      const state = open();
      let id: string | undefined;
      try {
        id = accountId ?? state.setting('active');
      } finally {
        state.db.close();
      }
      if (!id) throw new AssistantProviderError('auth_required');
      const account = await bearer(id, true);
      return {
        accountId: account.id,
        status: 'ready' as const,
        provider: 'chatgpt-plan' as const,
      };
    },
    async generate(
      input: AssistantGenerationInput,
    ): Promise<AssistantGenerationResult> {
      if (!approved) throw new AssistantProviderError('approval_required');
      const state = open();
      let id: string | undefined;
      try {
        id = state.setting('active');
      } finally {
        state.db.close();
      }
      if (!id || (input.expectedAccountId && input.expectedAccountId !== id))
        throw new AssistantProviderError('auth_required');
      const account = await bearer(id); // Capture this account for the entire operation, including concurrent switches.
      const catalog = await json(`${API}/models`, {
        headers: { Authorization: `Bearer ${account.accessToken}` },
      });
      const models = (
        Array.isArray(catalog.models) ? catalog.models : []
      ).filter(
        (value: { visibility: string; slug: string }) =>
          value.visibility === 'list' && typeof value.slug === 'string',
      );
      const model = options.model
        ? models.find((value: { slug: string }) => value.slug === options.model)
            ?.slug
        : models[0]?.slug;
      if (!model) throw new AssistantProviderError('model_unavailable');
      const response = await request(`${API}/responses`, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(120_000)])
          : AbortSignal.timeout(120_000),
        headers: {
          Authorization: `Bearer ${account.accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          model,
          instructions: input.instructions,
          input: [{ role: 'user', content: input.input }],
          store: false,
          stream: true,
        }),
      });
      if (!response.ok)
        throw new AssistantProviderError(
          response.status === 401
            ? 'auth_required'
            : response.status === 429
              ? 'usage_limit'
              : response.status === 403
                ? 'access_denied'
                : 'provider_unavailable',
        );
      // The direct plan route can omit this header while returning valid SSE.
      // A present incompatible type still fails; headerless bodies must pass the
      // same bounded parser and explicit terminal-completion checks below.
      const contentType = response.headers.get('content-type');
      if (contentType !== null && !contentType.startsWith('text/event-stream'))
        throw new AssistantProviderError('invalid_provider_response');
      const text = await completedText(response);
      return {
        text,
        model,
        accountId: account.id,
        provider: 'chatgpt-plan',
        requestId: response.headers.get('x-request-id') ?? undefined,
      };
    },
  };
}

async function boundedText(response: Response, limit: number) {
  if (!response.body)
    throw new AssistantProviderError('invalid_provider_response');
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const value = await reader.read();
      if (value.done) break;
      size += value.value.length;
      if (size > limit) {
        await reader.cancel();
        throw new AssistantProviderError('response_too_large');
      }
      parts.push(value.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts).toString('utf8');
}
export async function completedText(response: Response) {
  if (!response.body) throw new AssistantProviderError('incomplete_response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '',
    size = 0,
    text = '',
    complete = false;
  function event(raw: string) {
    const data = raw
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') return;
    let value;
    try {
      value = JSON.parse(data);
    } catch {
      throw new AssistantProviderError('invalid_provider_response');
    }
    if (
      value.type === 'response.failed' ||
      value.type === 'response.incomplete' ||
      value.type === 'error'
    )
      throw new AssistantProviderError('incomplete_response');
    if (
      value.type === 'response.output_text.delta' &&
      typeof value.delta === 'string'
    ) {
      text += value.delta;
      if (text.length > 48_000)
        throw new AssistantProviderError('response_too_large');
    }
    if (value.type === 'response.completed') {
      if (value.response?.status && value.response.status !== 'completed')
        throw new AssistantProviderError('incomplete_response');
      complete = true;
    }
  }
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 1024 * 1024)
        throw new AssistantProviderError('response_too_large');
      buffer = (buffer + decoder.decode(chunk.value, { stream: true })).replace(
        /\r\n/g,
        '\n',
      );
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        event(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) event(buffer);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!complete || !text.trim())
    throw new AssistantProviderError('incomplete_response');
  return text.trim();
}
