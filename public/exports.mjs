const SCHEMA_VERSION = 1;

const fields = {
  round_id: (r) => r.id,
  name: (r) => r.name ?? null,
  started_at_utc: (r) => r.date,
  local_date: (r) => r.localDate ?? null,
  utc_offset_minutes: (r) => r.utcOffsetMinutes ?? null,
  mode: (r) => r.settings.mode,
  problem_type: (r) => r.settings.operation,
  difficulty: (r) => r.settings.difficulty,
  duration: (r) => r.settings.duration,
  active_ms: (r) => r.activeMs,
  wall_ms: (r) => r.wallMs,
  status: (r) => r.status,
  paused: (r) => r.paused,
  correct: (r) => r.correct,
  incorrect: (r) => r.incorrect,
  attempted: (r) => r.attempted,
  skipped: (r) => r.skipped,
  unanswered: (r) => r.unanswered,
  accuracy_percent: (r) => r.accuracy,
  questions_per_minute: (r) => r.questionsPerMinute,
  correct_per_minute: (r) => r.correctPerMinute,
  tolerance: (r) => r.tolerance,
  generator_version: (r) => r.generatorVersion,
  scoring_version: (r) => r.scoringVersion,
};

function orderedRounds(rows) {
  const unique = new Map();
  for (const row of rows) {
    if (!unique.has(row.id)) unique.set(row.id, row);
  }
  const sorted = [...unique.values()].sort((a, b) => {
    const time = Date.parse(a.date) - Date.parse(b.date);
    if (time) return time;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return sorted.map((row) => Object.fromEntries(
    Object.entries(fields).map(([key, read]) => [key, read(row)]),
  ));
}

// Protect free text before conventional CSV escaping. A leading apostrophe in
// the source is itself prefixed, so a reader can remove one leading apostrophe.
const needsTextPrefix = /^[\p{White_Space}\p{Cc}\uFEFF]*[=+@'＝＋－＠-]|^\p{Cc}/u;
function csvCell(value) {
  if (value === null) return '';
  if (typeof value !== 'string') return String(value);
  const literal = needsTextPrefix.test(value) ? "'" + value : value;
  return /[,"\r\n]/.test(literal) ? '"' + literal.replaceAll('"', '""') + '"' : literal;
}

function asCsv({ schema_version, dataset, rounds }) {
  const lines = [['schema_version', 'dataset', ...Object.keys(fields)].join(',')];
  for (const round of rounds) {
    lines.push([schema_version, dataset, ...Object.values(round)].map(csvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function readableText(value) {
  // Show unusual names on one physical line while preserving the original JSON string.
  return JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

function readableRate(value, suffix = '') {
  return value === null ? '—' : Number(value.toFixed(2)) + suffix;
}

function asTxt({ schema_version, dataset, exported_at_utc, rounds }) {
  const range = rounds.length
    ? rounds[0].started_at_utc + ' to ' + rounds[rounds.length - 1].started_at_utc : '—';
  const lines = [
    'Mental Math · round log', 'Dataset: ' + dataset, 'Schema version: ' + schema_version,
    'Exported (UTC): ' + exported_at_utc, 'Rounds: ' + rounds.length, 'Start range (UTC): ' + range,
  ];
  for (const r of rounds) {
    const name = r.name === null ? 'Unlabeled (legacy)' : readableText(r.name);
    const duration = r.duration === 'untimed' ? 'untimed' : r.duration + ' min';
    lines.push('', name + ' · ' + r.started_at_utc,
      '  ID: ' + readableText(r.round_id),
      '  Start: ' + (r.local_date ?? 'unknown') + ' local · UTC offset (minutes): ' + (r.utc_offset_minutes ?? 'unknown'),
      '  Settings: ' + [r.mode, r.problem_type, r.difficulty, duration].join(' · '),
      '  Status: ' + r.status + ' · paused: ' + (r.paused ? 'yes' : 'no'),
      '  Timing: ' + r.active_ms + ' ms active · ' + r.wall_ms + ' ms wall',
      '  Result: ' + r.correct + ' correct · ' + r.incorrect + ' incorrect · ' + r.attempted + ' attempted · ' +
        r.skipped + ' skipped · ' + r.unanswered + ' unanswered',
      '  Rates: ' + readableRate(r.accuracy_percent, '%') + ' accuracy · ' +
        readableRate(r.questions_per_minute) + ' questions/min · ' + readableRate(r.correct_per_minute) + ' correct/min',
      '  Tolerance: ' + r.tolerance + ' · generator v' + r.generator_version + ' · scoring v' + r.scoring_version,
    );
  }
  return lines.join('\n') + '\n';
}

const formats = {
  csv: { mime: 'text/csv;charset=utf-8', serialize: asCsv },
  txt: { mime: 'text/plain;charset=utf-8', serialize: asTxt },
  json: { mime: 'application/json;charset=utf-8', serialize: (data) => JSON.stringify(data, null, 2) + '\n' },
};

export function makeExport(rows, format, { review = false, now = new Date() } = {}) {
  if (!Object.hasOwn(formats, format)) throw new RangeError('Unknown round export format');
  const { mime, serialize } = formats[format];
  const timestamp = now.toISOString();
  const data = {
    schema_version: SCHEMA_VERSION,
    exported_at_utc: timestamp,
    dataset: review ? 'review' : 'practice',
    rounds: orderedRounds(rows),
  };
  const stamp = timestamp.replace(/\.\d{3}Z$/, 'Z').replaceAll(':', '-');
  const filename = (review ? 'mental-math_review_' : 'mental-math_') + stamp + '.' + format;
  return { text: serialize(data), mime, filename };
}
