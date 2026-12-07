import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS, createRound, formatAccuracy, comparableHistory, comparableForSettings,
  loadSettings, saveSettings, loadHistory, saveSummary, clearHistory, saveSummarySafely, clearHistorySafely,
} from '../public/session.mjs';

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

test('separate validated settings and idempotent bounded history contain only summaries', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);
  const settings = { ...DEFAULT_SETTINGS, mode: 'estimation' };
  assert.ok(saveSettings(settings, storage));
  assert.deepEqual(loadSettings(storage), settings);
  assert.equal(saveSettings({ ...settings, duration: '99' }, storage), false);
  for (let i = 0; i < 12; i++) {
    const r = round({ duration: '1' }, 'r' + i);
    r.start(100);
    const events = [r.tick(60100), r.finish(60101), r.pause(60102)];
    assert.equal(events.filter((e) => e.kind === 'finished').length, 1);
    assert.ok(saveSummary({ ...r.summary, review: [{ answer: 'private draft' }] }, storage));
    assert.ok(saveSummary(r.summary, storage));
  }
  const history = loadHistory(storage);
  assert.equal(history.length, 10);
  assert.deepEqual(history.map((r) => r.id), Array.from({ length: 10 }, (_, i) => 'r' + (11 - i)));
  assert.equal([...storage.data.values()].some((s) => s.includes('private draft') || s.includes('questionId')), false);
  assert.ok(clearHistory(storage));
  assert.equal(loadHistory(storage).length, 0);
  assert.deepEqual(loadSettings(storage), settings);
});

test('storage denials, quota errors and incompatible/corrupt settings leave practice usable', () => {
  const unavailable = {
    getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); },
  };
  const r = round();
  r.start(100);
  r.finish(200);
  assert.deepEqual(loadSettings(unavailable), DEFAULT_SETTINGS);
  assert.deepEqual(loadHistory(unavailable), []);
  assert.equal(saveSettings(DEFAULT_SETTINGS, unavailable), false);
  assert.equal(saveSummary(r.summary, unavailable), false);
  assert.equal(clearHistory(unavailable), false);
  const storage = memoryStorage();
  storage.setItem = () => { throw Error('quota exceeded'); };
  assert.equal(saveSummary(r.summary, storage), false);
  for (const bad of ['{', '{"duration":"3","mode":"absent"}']) {
    assert.deepEqual(loadSettings({ getItem: () => bad }), DEFAULT_SETTINGS);
  }
  assert.deepEqual(loadHistory({ getItem: () => '[null,{},12]' }), []);
  assert.equal(r.state, 'results');
  assert.equal(r.review.length, 1);
});

test('separate tabs save and reset under the same origin lock', async () => {
  const storage = memoryStorage();
  const pending = [];
  const locks = {
    request(name, fn) {
      return new Promise((resolve) => pending.push({ name, release: () => resolve(fn()) }));
    },
  };
  const finalized = (id) => {
    const r = round({}, id);
    r.start(0);
    return r.finish(5000).summary;
  };
  const a = saveSummarySafely(finalized('tab-a'), storage, locks);
  const b = saveSummarySafely(finalized('tab-b'), storage, locks);
  const clear = clearHistorySafely(storage, locks);
  assert.equal(new Set(pending.map((operation) => operation.name)).size, 1);
  assert.equal(loadHistory(storage).length, 0);
  pending[0].release();
  assert.equal(await a, true);
  pending[1].release();
  assert.equal(await b, true);
  assert.deepEqual(loadHistory(storage).map((row) => row.id), ['tab-b', 'tab-a']);
  pending[2].release();
  assert.equal(await clear, true);
  assert.equal(loadHistory(storage).length, 0);
  const blocked = { request: async () => { throw Error('Lock denied'); } };
  assert.equal(await saveSummarySafely(finalized('tab-c'), storage, blocked), false);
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
