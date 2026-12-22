import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { bars, model, predict, grade, H } from './market.mjs';
import { exportRecords } from './schedule.mjs';

// The host serializes forecast jobs. Control actions may run while a job is fetching data.
export function vmWorker({ dir, provider, prices = bars, clock = Date.now }) {
  const file = (name) => join(dir, name);
  function read(name, fallback = null) {
    return existsSync(file(name))
      ? JSON.parse(readFileSync(file(name), 'utf8'))
      : fallback;
  }
  function save(name, value) {
    const tmp = file(name + '.' + process.pid + '.new');
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file(name));
  }
  const ready = () => {
    const s = provider.status();
    return s.status === 'ready' ? s.activeAccountId : null;
  };
  const enabled = () => read('vm-enabled');
  const journal = () => read('journal.json', []);
  const publish = (rows) =>
    save('dashboard.json', {
      source: 'vm',
      generatedAt: new Date(clock()).toISOString(),
      records: exportRecords(rows),
    });
  function state() {
    const id = ready();
    if (!id) return 'off';
    if (enabled() !== id) return 'paused';
    if (read('fault')) return 'failed';
    return 'active';
  }
  function control(action) {
    if (action === 'status') return state();
    if (action === 'pause') save('vm-enabled', null);
    else if (action === 'enable') {
      const id = ready();
      if (!id) return 'off';
      save('vm-enabled', id);
    } else throw Error('invalid_action');
    return state();
  }
  async function run({ initial = false } = {}) {
    const now = clock(),
      cutoff = Math.floor(now / H) * H,
      delay = now - cutoff;
    if (!initial && (delay < 60000 || delay > 720000)) return 'outside_window';
    const id = ready();
    if (!id || (!initial && enabled() !== id)) return 'disabled';
    const rows = journal();
    if (rows.some((r) => r.cutoff === cutoff)) {
      publish(rows);
      save('fault', null);
      return 'already_issued';
    }
    if (read('attempt') === cutoff) return 'already_attempted';
    try {
      const candles = await prices();
      if (
        candles.at(-1)?.[0] + H !== cutoff ||
        Math.floor(clock() / H) * H !== cutoff
      )
        throw Error('candle_not_ready');
      const graded = grade(candles, rows);
      if (graded.length) {
        save('journal.json', graded);
        publish(graded);
      }
      if (ready() !== id || (!initial && enabled() !== id)) return 'disabled';
      save('attempt', cutoff);
      const item = await predict(provider, candles, id);
      if (item.model !== model || item.cutoff !== cutoff)
        throw Error('invalid_forecast');
      exportRecords([item]);
      graded.push(item);
      save('journal.json', graded);
      publish(graded);
      save('fault', null);
      return 'issued';
    } catch (error) {
      save('fault', cutoff);
      throw error;
    }
  }
  return { state, control, run };
}
