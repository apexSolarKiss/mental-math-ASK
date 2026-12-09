import test from 'node:test';
import assert from 'node:assert/strict';
import { makeExport } from '../public/exports.mjs';

const now = new Date('2026-12-08T19:42:10.123Z');
const settings = { mode: 'estimation', difficulty: 'hard', operation: 'random', duration: 'untimed' };

function round(id, extra = {}) {
  return {
    id, name: 'NoName', date: '2026-12-07T21:04:00.000Z', localDate: '2026-12-07',
    utcOffsetMinutes: -480, settings, activeMs: 12345, wallMs: 14000, status: 'untimed', paused: true,
    correct: 2, incorrect: 1, attempted: 3, skipped: 4, unanswered: 1, accuracy: 200 / 3,
    questionsPerMinute: 180000 / 12345, correctPerMinute: 120000 / 12345, tolerance: 0.2,
    generatorVersion: 1, scoringVersion: 1, ...extra,
  };
}

// Independent reader for the quoted fields and CRLF records emitted by the app.
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && ch === ',') {
      row.push(cell);
      cell = '';
    } else if (!quoted && ch === '\r') {
      assert.equal(text[++i], '\n');
      rows.push([...row, cell]);
      row = []; cell = '';
    } else cell += ch;
  }
  assert.equal(quoted, false);
  assert.deepEqual(row, []);
  assert.equal(cell, '');
  const [keys, ...records] = rows;
  return records.map((record) => {
    assert.equal(record.length, keys.length);
    return Object.fromEntries(keys.map((key, i) => [key, record[i]]));
  });
}

test('all formats order the same immutable snapshot chronologically, breaking ties by ID', () => {
  const older = round('z-1', { date: '2026-12-07T10:00:00.000+09:00' });
  const a = round('a-3'), z = round('z-2');
  const input = Object.freeze([z, older, a, older]);
  const expected = ['z-1', 'a-3', 'z-2'];
  const json = JSON.parse(makeExport(input, 'json', { now }).text);
  assert.deepEqual(json.rounds.map((r) => r.round_id), expected);
  const csv = parseCsv(makeExport(input, 'csv', { now }).text);
  assert.deepEqual(csv.map((r) => r.round_id), expected);
  assert.deepEqual(Object.keys(csv[0]), ['schema_version', 'dataset', ...Object.keys(json.rounds[0])]);
  const txt = makeExport(input, 'txt', { now }).text;
  assert.deepEqual([...txt.matchAll(/^  ID: (.+)$/gm)].map(([, s]) => JSON.parse(s)), expected);
  assert.match(txt, /^Rounds: 3$/m);
  assert.match(txt, /12345 ms active · 14000 ms wall/);
  assert.match(txt, /2 correct · 1 incorrect · 3 attempted · 4 skipped · 1 unanswered/);
  assert.match(txt, /Tolerance: 0.2 · generator v1 · scoring v1/);
  assert.deepEqual(input.map((r) => r.id), ['z-2', 'z-1', 'a-3', 'z-1']);
});

test('JSON keeps original types, names, zeroes, null metrics and legacy date context', () => {
  const legacy = round('a', {
    name: undefined, localDate: undefined, utcOffsetMinutes: undefined, activeMs: 0,
    accuracy: null, questionsPerMinute: null, correctPerMinute: null,
  });
  const name = '= Niño "Λ",\r\n研究';
  const ordinary = round('b', { name, utcOffsetMinutes: 0 });
  const json = JSON.parse(makeExport([legacy, ordinary], 'json', { now }).text);
  assert.equal(json.schema_version, 1);
  assert.equal(json.dataset, 'practice');
  assert.equal(json.exported_at_utc, now.toISOString());
  const [old, current] = json.rounds;
  for (const key of ['name', 'local_date', 'utc_offset_minutes', 'accuracy_percent', 'questions_per_minute', 'correct_per_minute']) {
    assert.equal(old[key], null);
  }
  assert.equal(current.name, name);
  assert.equal(current.utc_offset_minutes, 0);
  assert.equal(current.accuracy_percent, 200 / 3);
  assert.equal(current.correct_per_minute, ordinary.correctPerMinute);
  assert.equal(current.questions_per_minute, ordinary.questionsPerMinute);
  assert.equal(current.paused, true);
  assert.equal(current.duration, 'untimed');
  assert.equal(old.active_ms, 0);
  const [fromCsv] = parseCsv(makeExport([legacy], 'csv', { now }).text);
  assert.equal(fromCsv.active_ms, '0');
  for (const key of ['name', 'local_date', 'utc_offset_minutes', 'accuracy_percent']) assert.equal(fromCsv[key], '');
  const txt = makeExport([legacy, ordinary], 'txt', { now }).text;
  assert.match(txt, /Unlabeled \(legacy\)/);
  assert.ok(txt.includes(JSON.stringify(name)));
  assert.match(txt, /unknown local · UTC offset \(minutes\): unknown/);
});

test('CSV preserves ordinary text and makes dangerous names reversible text cells', () => {
  const verbatim = ['ASK', 'Hélène, Λ', '“研究”', 'a"b\r\nc'];
  const protectedNames = ['=1+1', ' +1', '-1', '@Leo', '\t0', '\rline', '\nline', "'already", '  =1', '＋Study'];
  for (const name of [...verbatim, ...protectedNames]) {
    const [saved] = parseCsv(makeExport([round('one', { name })], 'csv', { now }).text);
    assert.equal(saved.name, protectedNames.includes(name) ? "'" + name : name);
    assert.equal(saved.name.replace(/^'/, ''), name);
    assert.equal(saved.utc_offset_minutes, '-480');
    assert.equal(saved.accuracy_percent, String(200 / 3));
  }
});

test('review downloads mark dataset and filename, and repeat exactly for the same snapshot and time', () => {
  for (const [format, mime] of [['txt', 'text/plain'], ['csv', 'text/csv'], ['json', 'application/json']]) {
    const source = [round('review-1')];
    const result = makeExport(source, format, { review: true, now });
    assert.equal(result.filename, 'mental-math_review_2026-12-08T19-42-10Z.' + format);
    assert.equal(result.mime, mime + ';charset=utf-8');
    const dataset = format === 'json' ? JSON.parse(result.text).dataset
      : format === 'csv' ? parseCsv(result.text)[0].dataset : result.text.match(/^Dataset: (.+)$/m)[1];
    assert.equal(dataset, 'review');
    assert.deepEqual(makeExport(source, format, { review: true, now }), result);
    assert.equal(makeExport(source, format, { now }).filename, 'mental-math_2026-12-08T19-42-10Z.' + format);
  }
});

test('empty datasets still have schema metadata and valid formats', () => {
  assert.deepEqual(parseCsv(makeExport([], 'csv', { now }).text), []);
  assert.deepEqual(JSON.parse(makeExport([], 'json', { now }).text).rounds, []);
  assert.match(makeExport([], 'txt', { now }).text, /^Rounds: 0$/m);
  assert.throws(() => makeExport([], 'other'), RangeError);
});
