import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS, createRound, formatAccuracy, comparableHistory, comparableForSettings,
  loadSettings, saveSettings, loadName, saveName, effectiveName, bestComparable,
} from '../public/session.mjs';
import { createRoundLog, scopedStorage } from '../public/round-log.mjs';

const recordedDate = '2026-12-07T12:00:00.000Z';
function fixture(settings) {
  return {
    mode: settings.mode, difficulty: settings.difficulty, operation: 'multiplication',
    prompt: '25 × 40', operands: [25, 40], answer: { numerator: 1000n, denominator: 1n },
  };
}
function round(settings = {}, id = 'round-1') {
  return createRound({ ...DEFAULT_SETTINGS, ...settings }, fixture, { id, date: recordedDate });
}
function submit(r, text, now) { return r.answer(text, r.question.id, now); }
function memoryStorage() {
  const data = new Map();
  return {
    data,
    get length() { return data.size; },
    key(index) { return [...data.keys()][index] ?? null; },
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, value); },
    removeItem(key) { data.delete(key); },
  };
}

test('all settings combinations allow an independently chosen duration', () => {
  for (const mode of ['precise', 'estimation']) {
    for (const operation of ['addition', 'subtraction', 'multiplication', 'division', 'percents', 'random']) {
      for (const difficulty of ['easy', 'medium', 'hard']) {
        for (const duration of ['1', '3', '5', 'untimed']) {
          const r = round({ mode, operation, difficulty, duration });
          assert.equal(r.state, 'setup');
          assert.equal(r.time(99).remainingMs, duration === 'untimed' ? null : Number(duration) * 60000);
        }
      }
    }
  }
  for (const key of Object.keys(DEFAULT_SETTINGS)) assert.throws(() => round({ [key]: 'bad' }), TypeError);
});

test('question generation precedes presentation, settings freeze, answer and skip bind to one ID', () => {
  const chosen = { ...DEFAULT_SETTINGS };
  const r = createRound(chosen, fixture);
  chosen.duration = '5';
  assert.equal(r.settings.duration, '3');
  assert.equal(r.state, 'setup');
  assert.equal(r.time(90000).activeMs, 0);
  const firstId = r.question.id;
  assert.equal(submit(r, '1000', 9).kind, 'ignored');
  assert.equal(r.start(10000).kind, 'started');
  assert.equal(r.start(69000).kind, 'ignored');
  assert.equal(submit(r, '12x', 10800).kind, 'invalid');
  assert.equal(r.question.id, firstId);
  assert.equal(r.review.length, 0);
  const good = submit(r, '1k', 12000);
  assert.equal(good.kind, 'answered');
  assert.equal(good.record.verdict, 'correct');
  assert.equal(good.record.questionId, firstId);
  assert.equal(good.record.responseMs, 2000);
  assert.notEqual(r.question.id, firstId);
  assert.equal(r.answer('1000', firstId, 12000).kind, 'ignored');
  assert.equal(r.skip(firstId, 12000).kind, 'ignored');
  const secondId = r.question.id;
  const skipped = r.skip(secondId, 13500);
  assert.equal(skipped.record.verdict, 'skipped');
  assert.ok(skipped.record.expected);
  assert.equal(skipped.record.responseMs, 1500);
  assert.equal(r.skip(secondId, 13500).kind, 'ignored');
  r.finish(14000);
  assert.equal(r.review.at(-1).verdict, 'unanswered');
  assert.equal(r.review.at(-1).responseMs, 500);
  assert.equal(r.summary.attempted, 1);
  assert.equal(r.summary.incorrect, 0);
  assert.equal(r.summary.skipped, 1);
  assert.equal(r.summary.unanswered, 1);
  assert.equal(r.summary.wallMs, 4000);
  assert.equal(new Set(r.review.map((entry) => entry.questionId)).size, 3);
});

test('inclusive unrounded estimation, feedback, and nonempty review range survive transitions', () => {
  const r = round({ mode: 'estimation', duration: 'untimed' });
  r.start(0);
  for (const [answer, correct] of [['800', true], ['1200', true], ['799.99', false], ['1204', false]]) {
    const { record } = submit(r, answer, 1000);
    assert.equal(record.verdict, correct ? 'correct' : 'incorrect');
    assert.equal(record.answer, answer);
    assert.ok(record.range);
  }
  r.finish(2000);
  assert.equal(r.summary.accuracy, 50);
  assert.equal(r.summary.tolerance, 0.2);
  assert.ok(r.review.at(-1).range);
});

test('each action checks expiry at the exact boundary and when delivered late', () => {
  const actions = [
    (r, t) => submit(r, '1000', t), (r, t) => r.skip(r.question.id, t),
    (r, t) => r.pause(t), (r, t) => r.tick(t), (r, t) => r.finish(t),
  ];
  for (const action of actions) {
    for (const arrival of [60001, 90001]) {
      const r = round({ duration: '1' });
      r.start(1);
      assert.equal(action(r, arrival).kind, 'finished');
      assert.equal(r.state, 'results');
      assert.equal(r.summary.status, 'completed');
      assert.equal(r.summary.activeMs, 60000);
      assert.equal(r.summary.wallMs, 60000);
      assert.equal(r.summary.attempted, 0);
      assert.equal(r.summary.skipped, 0);
      assert.equal(r.summary.unanswered, 1);
      assert.equal(r.review[0].responseMs, 60000);
      assert.equal(r.resume(arrival + 1).kind, 'ignored');
      assert.equal(r.finish(arrival + 2).kind, 'ignored');
      assert.equal(r.review.length, 1);
    }
  }
});

test('a timely answer counts even when the next tick arrives after expiry', () => {
  const r = round({ duration: '1' });
  r.start(5);
  assert.equal(submit(r, '1000', 60004).kind, 'answered');
  assert.equal(r.tick(80000).kind, 'finished');
  assert.equal(r.summary.correct, 1);
  assert.equal(r.review[1].responseMs, 1);
});

test('pause at one active minute followed by finish at five wall minutes is early-ended', () => {
  const r = round();
  r.start(0);
  const id = r.question.id;
  assert.equal(r.pause(60000).kind, 'paused');
  assert.equal(r.time(300000).remainingMs, 120000);
  assert.equal(r.time(300000).activeMs, 60000);
  for (const action of [() => r.answer('1000', id, 250000), () => r.skip(id, 250000), () => r.tick(250000)]) {
    assert.equal(action().kind, 'ignored');
  }
  assert.equal(r.question.id, id);
  r.finish(300000);
  assert.equal(r.summary.paused, true);
  assert.equal(r.summary.status, 'early-ended');
  assert.equal(r.summary.activeMs, 60000);
  assert.equal(r.summary.wallMs, 300000);
  assert.equal(r.review[0].responseMs, 60000);
});

test('resuming establishes a new deadline and retains the prompt’s active response interval', () => {
  const r = round({ duration: '1' });
  r.start(0);
  r.pause(10000);
  r.resume(70000);
  assert.equal(r.time(70000).remainingMs, 50000);
  const { record } = submit(r, '1000', 72000);
  assert.equal(record.responseMs, 12000);
  r.pause(73000);
  r.resume(80000);
  assert.equal(r.tick(126999).kind, 'tick');
  assert.equal(r.tick(140000).kind, 'finished');
  assert.equal(r.summary.activeMs, 60000);
  assert.equal(r.summary.wallMs, 127000);
  assert.equal(r.summary.status, 'completed');
  assert.equal(r.review.at(-1).responseMs, 48000);
});

test('untimed practice measures active time, and a hidden untimed round can finish paused', () => {
  const r = round({ duration: 'untimed' });
  r.start(10);
  r.pause(1010);
  r.finish(200010);
  assert.equal(r.summary.status, 'untimed');
  assert.equal(r.summary.activeMs, 1000);
  assert.equal(r.summary.wallMs, 200000);
  assert.equal(r.time(300000).remainingMs, null);
});

test('score denominators exclude invalid and skipped answers and respect the true time spent', () => {
  const r = round({ duration: 'untimed' });
  r.start(0);
  for (let i = 0; i < 10; i++) submit(r, i < 8 ? '1000' : '999', (i + 1) * 5000);
  submit(r, '', 90000);
  r.skip(r.question.id, 110000);
  r.finish(120000);
  assert.equal(r.summary.accuracy, 80);
  assert.equal(r.summary.questionsPerMinute, 5);
  assert.equal(r.summary.correctPerMinute, 4);
  assert.equal(formatAccuracy(r.summary), '80%');
  const zero = round();
  zero.start(17);
  zero.finish(17);
  for (const key of ['accuracy', 'questionsPerMinute', 'correctPerMinute']) assert.equal(zero.summary[key], null);
  assert.equal(formatAccuracy(zero.summary), '—');
  assert.equal(formatAccuracy({ correct: 9999, attempted: 10000 }), '<100%');
  assert.equal(formatAccuracy({ correct: 1, attempted: 1 }), '100%');
});

function finalized(id, name = 'NoName', date = recordedDate) {
  const r = createRound({ ...DEFAULT_SETTINGS, duration: '1' }, fixture, { id, name, date });
  r.start(0);
  return r.tick(60000).summary;
}

test('retains all summaries through reload, deduplicates IDs and stores no question detail', () => {
  const storage = memoryStorage();
  const log = createRoundLog(storage);
  const rows = Array.from({ length: 13 }, (_, i) => finalized('r' + i, 'Practice', new Date(Date.UTC(2026, 11, 1 + i)).toISOString()));
  for (const row of rows) {
    assert.ok(log.save({ ...row, review: [{ answer: 'private draft' }] }));
    assert.ok(log.save(row));
  }
  assert.deepEqual(createRoundLog(storage).snapshot(), { rows: rows.reverse(), readable: true, unsavedCount: 0 });
  assert.equal([...storage.data.values()].some(s => s.includes('private draft') || s.includes('questionId')), false);
});

test('trims ordinary Unicode names, keeps case and captures local calendar at start', () => {
  const storage = memoryStorage();
  assert.equal(loadName(storage), '');
  assert.ok(saveName('   Å, 真！   ', storage));
  assert.equal(loadName(storage), 'Å, 真！');
  assert.equal(effectiveName('  '), 'NoName');
  const instant = new Date(2026, 11, 7, 23, 59, 59);
  const row = finalized('overnight', '   Å, 真！   ', instant.toISOString());
  assert.equal(row.localDate, '2026-12-07');
  assert.equal(row.utcOffsetMinutes, 0 - instant.getTimezoneOffset());
  assert.equal(row.name, 'Å, 真！');
  assert.equal(finalized('blank', '   ').name, 'NoName');
  assert.equal(row.date, instant.toISOString());
  saveName('', storage);
  assert.equal(loadName(storage), '');
  assert.equal(row.name, 'Å, 真！');
});

test('migrates original summaries once, retaining source on quota failure and unknown attribution', () => {
  const storage = memoryStorage();
  const legacyKey = 'ask.mental-math.history.v1';
  const legacy = ['first', 'second'].map(id => {
    const { name, localDate, utcOffsetMinutes, ...old } = finalized(id);
    return old;
  });
  const bytes = JSON.stringify(legacy);
  storage.setItem(legacyKey, bytes);
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (key.endsWith('second')) throw Error('quota');
    write(key, value);
  };
  const log = createRoundLog(storage);
  assert.equal(log.snapshot().rows.length, 2);
  assert.equal(storage.getItem(legacyKey), bytes);
  storage.setItem = write;
  for (const [i, row] of log.snapshot().rows.entries()) {
    assert.deepEqual(row, { ...legacy[i], name: null, localDate: null, utcOffsetMinutes: null });
  }
  assert.equal(storage.getItem(legacyKey), null);
  assert.equal(log.clear(), true);
  storage.setItem(legacyKey, bytes); // A still-open pre-upgrade tab.
  assert.deepEqual(createRoundLog(storage).snapshot().rows, []);
});

test('settings and name survive a targeted clear; fixture label, log and preferences stay separate', () => {
  const storage = memoryStorage();
  const scoped = scopedStorage('review:', storage);
  const practice = createRoundLog(storage);
  const review = createRoundLog(scoped);
  const settings = { ...DEFAULT_SETTINGS, mode: 'estimation' };
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  assert.ok(saveSettings(settings, storage));
  assert.equal(saveSettings({ ...settings, duration: '99' }, storage), false);
  saveName('A', storage);
  saveName('B', scoped);
  practice.save(finalized('practice'));
  review.save(finalized('review'));
  assert.deepEqual(practice.snapshot().rows.map(row => row.id), ['practice']);
  assert.deepEqual(review.snapshot().rows.map(row => row.id), ['review']);
  assert.ok(practice.clear());
  assert.deepEqual(practice.snapshot().rows, []);
  assert.equal(review.snapshot().rows.length, 1);
  assert.deepEqual(loadSettings(storage), settings);
  assert.deepEqual(loadSettings(scoped), DEFAULT_SETTINGS);
  assert.equal(loadName(storage), 'A');
  assert.equal(loadName(scoped), 'B');
});

test('denied reads retain last known saved rounds; quota failures remain exportable in this tab', () => {
  const storage = memoryStorage();
  const log = createRoundLog(storage);
  const first = finalized('first'), second = finalized('second');
  assert.ok(log.save(first));
  const write = storage.setItem, read = storage.getItem;
  storage.setItem = () => { throw Error('denied'); };
  assert.equal(log.save(second), false);
  assert.equal(log.save(second), false);
  assert.deepEqual(log.snapshot(), { rows: [first, second], unsavedCount: 1, readable: true });
  storage.getItem = () => { throw Error('denied'); };
  assert.deepEqual(log.snapshot(), { rows: [first, second], unsavedCount: 1, readable: false });
  assert.equal(log.clear(), false);
  assert.equal(log.snapshot().rows.length, 2);
  assert.equal(saveSettings(DEFAULT_SETTINGS, storage), false);
  assert.equal(saveName('X', storage), false);
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  assert.equal(loadName(storage), '');
  const blocked = createRoundLog(storage);
  assert.equal(blocked.save(second), false);
  assert.equal(blocked.snapshot().unsavedCount, 1);
  assert.equal(blocked.clear(), true);
  assert.deepEqual(blocked.snapshot().rows, []);
  storage.getItem = read;
  storage.setItem = write;
  assert.equal(createRoundLog(storage).snapshot().rows.length, 1);
  assert.ok(log.save(second));
  assert.equal(log.snapshot().unsavedCount, 0);
  assert.ok(log.clear());
});

test('different tab IDs cannot overwrite each other without Web Locks and clear rotates unsaved rows', () => {
  const storage = memoryStorage();
  const tabA = createRoundLog(storage), tabB = createRoundLog(storage);
  const write = storage.setItem;
  let interleave = true;
  storage.setItem = (key, value) => {
    if (interleave) {
      interleave = false;
      tabB.save(finalized('b'));
    }
    write(key, value);
  };
  tabA.save(finalized('a'));
  assert.deepEqual(tabB.snapshot().rows.map(row => row.id), ['a', 'b']);
  storage.setItem = () => { throw Error('denied'); };
  tabB.save(finalized('temporary'));
  storage.setItem = write;
  assert.ok(tabA.clear());
  assert.deepEqual(tabB.snapshot(), { rows: [], unsavedCount: 0, readable: true });
  assert.ok(tabB.save(finalized('after-clear')));
  assert.deepEqual(tabA.snapshot().rows.map(row => row.id), ['after-clear']);
});

test('clear overtaking a save prevents resurrection even after reload', () => {
  const storage = memoryStorage();
  const a = createRoundLog(storage), b = createRoundLog(storage);
  a.save(finalized('previous'));
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (key.endsWith('.racing')) {
      storage.setItem = write;
      assert.ok(b.clear());
    }
    write(key, value);
  };
  assert.equal(a.save(finalized('racing')), false);
  assert.deepEqual(a.snapshot().rows, []);
  assert.deepEqual(createRoundLog(storage).snapshot().rows, []);
});

test('full storage allows clearing existing records when the generation marker first needs space', () => {
  const storage = memoryStorage();
  const log = createRoundLog(storage);
  log.save(finalized('existing'));
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (storage.length && !storage.data.has(key)) throw new DOMException('full', 'QuotaExceededError');
    write(key, value);
  };
  assert.ok(log.clear());
  assert.deepEqual(log.snapshot().rows, []);
});

test('malformed preferences and summaries do not prevent practice', () => {
  const storage = memoryStorage();
  storage.setItem('ask.mental-math.settings.v1', '{');
  storage.setItem('ask.mental-math.history.v1', '[null,{},12]');
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  assert.deepEqual(createRoundLog(storage).snapshot().rows, []);
});

test('comparable history requires matched settings, tolerance, versions, completion, and no pause', () => {
  const r = round();
  r.start(0);
  r.tick(180000);
  const s = r.summary;
  const different = [
    ...Object.entries({ mode: 'estimation', operation: 'random', difficulty: 'easy', duration: '1' })
      .map(([key, value]) => ({ ...s, settings: { ...s.settings, [key]: value } })),
    { ...s, paused: true }, { ...s, status: 'early-ended' }, { ...s, status: 'untimed' },
    { ...s, tolerance: 0.3 }, { ...s, generatorVersion: 2 }, { ...s, scoringVersion: 2 },
  ];
  assert.deepEqual(comparableHistory(s, [...different, s]), [s]);
  assert.deepEqual(comparableForSettings(DEFAULT_SETTINGS, [...different, s]), [s]);
  assert.deepEqual(comparableForSettings({ ...DEFAULT_SETTINGS, duration: 'untimed' }, [s]), []);
  for (const invalid of [{ ...s, paused: true }, { ...s, status: 'early-ended' }, { ...s, status: 'untimed' }]) {
    assert.deepEqual(comparableHistory(invalid, [s]), []);
  }
});

test('best ranks by correct per active minute, then accuracy, across all rounds of the same name', () => {
  const base = finalized('base', 'A');
  const row = (id, name, correct, incorrect) => ({ ...base, id, name, correct, incorrect,
    attempted: correct + incorrect, accuracy: correct + incorrect ? 100 * correct / (correct + incorrect) : null,
    correctPerMinute: correct, questionsPerMinute: correct + incorrect });
  const best = row('best', 'A', 12, 0);
  const history = [row('quick', 'A', 11, 20), row('tie', 'A', 12, 1),
    row('legacy', null, 95, 0), row('case', 'a', 98, 0), row('other', 'B', 99, 0),
    ...Array.from({ length: 10 }, (_, i) => row('more' + i, 'A', 4, 0)), best];
  assert.equal(bestComparable(base.settings, history, '  A  '), best);
  assert.equal(bestComparable(base.settings, history, ''), null);
  assert.equal(bestComparable(base.settings, history, 'Nonexistent'), null);
});

test('physical deletion denial after clear never makes a retired row exportable', () => {
  const storage = memoryStorage();
  const log = createRoundLog(storage);
  log.save(finalized('old'));
  const remove = storage.removeItem;
  storage.removeItem = () => { throw Error('denied'); };
  assert.equal(log.clear(), true);
  assert.deepEqual(log.snapshot(), { rows: [], unsavedCount: 0, readable: true, cleanupPending: true });
  storage.removeItem = remove;
  assert.deepEqual(log.snapshot(), { rows: [], unsavedCount: 0, readable: true });
  assert.equal([...storage.data.keys()].some(key => key.endsWith('.old')), false);
});

test('save overtaken by clear never reintroduces its row as unsaved if deletion is denied', () => {
  const storage = memoryStorage();
  const a = createRoundLog(storage), b = createRoundLog(storage);
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (key.endsWith('.racing')) {
      storage.setItem = write;
      assert.ok(b.clear());
      storage.removeItem = () => { throw Error('denied'); };
    }
    write(key, value);
  };
  assert.equal(a.save(finalized('racing')), false);
  assert.deepEqual(a.snapshot(), { rows: [], unsavedCount: 0, readable: true, cleanupPending: true });
});

test('a reader yields on repeated generation changes and recovers on the next stable snapshot', () => {
  const storage = memoryStorage();
  const log = createRoundLog(storage);
  log.save(finalized('before'));
  const read = storage.getItem;
  let versions = 0;
  storage.getItem = key => key.endsWith('.generation') ? 'epoch-' + (versions++) : read(key);
  const snapshot = log.snapshot();
  assert.equal(snapshot.readable, false);
  assert.deepEqual(snapshot.rows, []);
  assert.ok(versions < 10);
  storage.getItem = read;
  assert.deepEqual(log.snapshot().rows.map(row => row.id), ['before']);
});
