import { describe, grade, GENERATOR_VERSION } from './math.mjs';

export const DEFAULT_SETTINGS = Object.freeze({
  mode: 'precise', operation: 'multiplication', difficulty: 'medium', duration: '3',
});

const OPTIONS = {
  mode: ['precise', 'estimation'],
  operation: ['addition', 'subtraction', 'multiplication', 'division', 'percents', 'random'],
  difficulty: ['easy', 'medium', 'hard'],
  duration: ['1', '3', '5', 'untimed'],
};
const SCORING_VERSION = 1;
const SETTINGS_KEY = 'ask.mental-math.settings.v1';
const NAME_KEY = 'ask.mental-math.name.v1';

function toleranceFor(settings) {
  return settings.mode === 'estimation' ? 0.2 : 0;
}

function validSettings(settings) {
  return Boolean(settings && Object.entries(OPTIONS).every(([key, choices]) => choices.includes(settings[key])));
}

function copySettings(settings) {
  const { mode, operation, difficulty, duration } = settings;
  return { mode, operation, difficulty, duration };
}

function metrics(correct, incorrect, activeMs) {
  const attempted = correct + incorrect;
  return {
    attempted,
    accuracy: attempted ? 100 * correct / attempted : null,
    questionsPerMinute: activeMs ? attempted * 60000 / activeMs : null,
    correctPerMinute: activeMs ? correct * 60000 / activeMs : null,
  };
}

export function formatAccuracy(summary) {
  if (!summary.attempted) return '—';
  if (summary.correct === summary.attempted) return '100%';
  const rounded = Number((100 * summary.correct / summary.attempted).toFixed(1));
  return rounded === 100 ? '<100%' : rounded + '%';
}

/** A round owns a question stream. Supply a single elapsed-time clock, in ms, to all events. */
export function createRound(settings, nextQuestion, { id = globalThis.crypto.randomUUID(), date, name } = {}) {
  if (!validSettings(settings)) throw new TypeError('Invalid round settings');
  settings = Object.freeze(copySettings(settings));
  name = effectiveName(name);
  let calendar;
  const durationMs = settings.duration === 'untimed' ? null : Number(settings.duration) * 60000;
  const review = [];
  let questionNumber = 0;
  function generate() {
    const generated = nextQuestion(settings);
    questionNumber++;
    return Object.freeze({ ...generated, id: id + '/' + questionNumber });
  }

  let question = generate();
  let state = 'setup';
  let summary = null;
  let startedAt = null;
  let segmentStart = null;
  let deadline = null;
  let lastEvent = null;
  let settledActiveMs = 0;
  let questionStartActiveMs = 0;
  let wasPaused = false;

  function clock(now) {
    if (!Number.isFinite(now)) throw new TypeError('Expected a finite millisecond timestamp');
    return lastEvent === null ? now : Math.max(lastEvent, now);
  }

  function time(now) {
    if (summary) {
      return {
        activeMs: summary.activeMs, wallMs: summary.wallMs,
        remainingMs: durationMs === null ? null : durationMs - summary.activeMs,
      };
    }
    let end = clock(now);
    if (deadline !== null) end = Math.min(end, deadline);
    const activeMs = deadline !== null && end === deadline
      ? durationMs : settledActiveMs + (state === 'running' ? end - segmentStart : 0);
    return {
      activeMs,
      wallMs: startedAt === null ? 0 : Math.max(activeMs, end - startedAt),
      remainingMs: durationMs === null ? null : durationMs - activeMs,
    };
  }

  function record(verdict, answer, description, activeMs) {
    const entry = Object.freeze({
      questionId: question.id, prompt: question.prompt, operation: question.operation,
      answer, expected: description.expected, range: description.range, verdict,
      responseMs: activeMs - questionStartActiveMs,
    });
    review.push(entry);
    return entry;
  }

  function finalize(now, status) {
    const { activeMs, wallMs } = time(now);
    record('unanswered', null, describe(question, settings.mode), activeMs);
    const count = (verdict) => review.filter((entry) => entry.verdict === verdict).length;
    const correct = count('correct');
    const incorrect = count('incorrect');
    summary = Object.freeze({
      id, name, ...calendar, settings, status, paused: wasPaused, activeMs, wallMs,
      correct, incorrect, skipped: count('skipped'), unanswered: 1,
      ...metrics(correct, incorrect, activeMs),
      tolerance: toleranceFor(settings),
      generatorVersion: GENERATOR_VERSION, scoringVersion: SCORING_VERSION,
    });
    state = 'results';
    segmentStart = deadline = null;
    return { kind: 'finished', summary };
  }

  // Every input that can affect a running round settles expiry before looking at the input.
  function guard(now) {
    if (state !== 'running') return { kind: 'ignored' };
    lastEvent = clock(now);
    if (deadline !== null && lastEvent >= deadline) return finalize(deadline, 'completed');
    return null;
  }

  function respond(text, questionId, now, skip) {
    const blocked = guard(now);
    if (blocked) return blocked;
    if (question.id !== questionId) return { kind: 'ignored' };
    const result = skip ? describe(question, settings.mode) : grade(question, text, settings.mode);
    if (!skip && !result.valid) return { kind: 'invalid', error: result.error };
    const { activeMs } = time(now);
    const verdict = skip ? 'skipped' : result.correct ? 'correct' : 'incorrect';
    const entry = record(verdict, skip ? null : text, result, activeMs);
    question = generate();
    questionStartActiveMs = activeMs;
    return { kind: skip ? 'skipped' : 'answered', record: entry };
  }

  return {
    settings, name,
    get state() { return state; },
    get question() { return question; },
    get review() { return review.slice(); },
    get summary() { return summary; },
    time,
    start(now) {
      if (state !== 'setup') return { kind: 'ignored' };
      const instant = date === undefined ? new Date() : new Date(date);
      const utcOffsetMinutes = 0 - instant.getTimezoneOffset();
      const localClock = new Date(instant.getTime() + utcOffsetMinutes * 60000);
      calendar = { date: instant.toISOString(), localDate: localClock.toISOString().slice(0, 10), utcOffsetMinutes };
      startedAt = segmentStart = lastEvent = clock(now);
      deadline = durationMs === null ? null : now + durationMs;
      state = 'running';
      return { kind: 'started' };
    },
    tick(now) {
      return guard(now) ?? { kind: 'tick' };
    },
    answer(text, questionId, now) { return respond(text, questionId, now, false); },
    skip(questionId, now) { return respond(null, questionId, now, true); },
    pause(now) {
      const blocked = guard(now);
      if (blocked) return blocked;
      settledActiveMs = time(now).activeMs;
      segmentStart = deadline = null;
      wasPaused = true;
      state = 'paused';
      return { kind: 'paused' };
    },
    resume(now) {
      if (state !== 'paused') return { kind: 'ignored' };
      segmentStart = lastEvent = clock(now);
      deadline = durationMs === null ? null : segmentStart + (durationMs - settledActiveMs);
      state = 'running';
      return { kind: 'resumed' };
    },
    finish(now) {
      if (state === 'running') {
        const blocked = guard(now);
        if (blocked) return blocked;
      } else if (state !== 'paused') {
        return { kind: 'ignored' };
      }
      return finalize(now, durationMs === null ? 'untimed' : 'early-ended');
    },
  };
}

function safeRead(storage, key) {
  const text = storage.getItem(key);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export function loadSettings(storage) {
  try {
    const saved = safeRead(storage ?? globalThis.localStorage, SETTINGS_KEY);
    if (validSettings(saved)) return copySettings(saved);
  } catch { /* Storage access can be denied by the browser. */ }
  return copySettings(DEFAULT_SETTINGS);
}

export function saveSettings(settings, storage) {
  if (!validSettings(settings)) return false;
  try {
    (storage ?? globalThis.localStorage).setItem(SETTINGS_KEY, JSON.stringify(copySettings(settings)));
    return true;
  } catch { return false; }
}

export function effectiveName(input) {
  return (typeof input === 'string' ? input.trim() : '') || 'NoName';
}

export function loadName(storage) {
  try { return (storage ?? globalThis.localStorage).getItem(NAME_KEY) ?? ''; }
  catch { return ''; }
}

export function saveName(input, storage) {
  try {
    (storage ?? globalThis.localStorage).setItem(NAME_KEY, String(input ?? '').trim());
    return true;
  } catch { return false; }
}

// Whitelist summary fields. Neither the current prompt nor review detail enters storage.
export function readSummary(value) {
  if (!value || !validSettings(value.settings) || typeof value.id !== 'string' || !value.id ||
      typeof value.date !== 'string' || !Number.isFinite(Date.parse(value.date)) ||
      !['completed', 'early-ended', 'untimed'].includes(value.status) || typeof value.paused !== 'boolean' ||
      ![value.activeMs, value.wallMs].every((n) => Number.isFinite(n) && n >= 0) || value.wallMs < value.activeMs ||
      ![value.correct, value.incorrect, value.skipped, value.unanswered].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      value.unanswered !== 1 || !Number.isFinite(value.tolerance) ||
      !Number.isSafeInteger(value.generatorVersion) || !Number.isSafeInteger(value.scoringVersion)) return null;
  const { id, date, status, paused, activeMs, wallMs, correct, incorrect, skipped, unanswered,
    tolerance, generatorVersion, scoringVersion } = value;
  return {
    id, date,
    name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : null,
    localDate: typeof value.localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.localDate) ? value.localDate : null,
    utcOffsetMinutes: Number.isInteger(value.utcOffsetMinutes) && Math.abs(value.utcOffsetMinutes) < 1440 ? value.utcOffsetMinutes : null,
    settings: copySettings(value.settings), status, paused, activeMs, wallMs,
    correct, incorrect, skipped, unanswered, ...metrics(correct, incorrect, activeMs),
    tolerance, generatorVersion, scoringVersion,
  };
}

function eligible(row) {
  return row?.status === 'completed' && row.settings.duration !== 'untimed' && !row.paused;
}

function matching(profile, history) {
  return history.filter((row) => eligible(row) && profile.name != null && row.name === profile.name &&
    Object.keys(OPTIONS).every((key) => row.settings[key] === profile.settings[key]) &&
    row.tolerance === profile.tolerance && row.generatorVersion === profile.generatorVersion &&
    row.scoringVersion === profile.scoringVersion);
}

export function comparableHistory(summary, history) {
  return eligible(summary) ? matching(summary, history) : [];
}

export function comparableForSettings(settings, history, name) {
  if (!validSettings(settings) || settings.duration === 'untimed') return [];
  return matching({
    settings, name: effectiveName(name), tolerance: toleranceFor(settings),
    generatorVersion: GENERATOR_VERSION, scoringVersion: SCORING_VERSION,
  }, history);
}

export function bestComparable(settings, history, name) {
  return comparableForSettings(settings, history, name).reduce((best, row) => {
    if (!best || row.correctPerMinute > best.correctPerMinute ||
        (row.correctPerMinute === best.correctPerMinute && (row.accuracy ?? -1) > (best.accuracy ?? -1))) {
      return row;
    }
    return best;
  }, null);
}
