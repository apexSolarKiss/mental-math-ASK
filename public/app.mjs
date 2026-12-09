import { makeGenerator, withSuffix } from "./math.mjs";
import {
  createRound, DEFAULT_SETTINGS, loadSettings, saveSettings,
  loadName, saveName, effectiveName, bestComparable, formatAccuracy,
} from "./session.mjs";
import { createRoundLog, scopedStorage } from "./round-log.mjs";
import { makeExport } from "./exports.mjs";

const byId = (id) => document.getElementById(id);
const setup = byId("setup");
const settingsForm = byId("settings");
const roundPanel = byId("round");
const running = byId("running");
const paused = byId("paused");
const results = byId("results");
const answerForm = byId("answer-form");
const answer = byId("answer");
const answerError = byId("answer-error");
const feedback = byId("feedback");
const skip = byId("skip");
const submit = byId("submit");
const pause = byId("pause");
const resume = byId("resume");
const finish = byId("finish");
const historySection = byId("history");
const clearPrompt = byId("clear-prompt");

const fixtures = {
  multiply: { mode: "precise", operation: "multiplication", difficulty: "hard" },
  estimate: { mode: "estimation", operation: "percents", difficulty: "medium" },
};
const requestedFixture = new URLSearchParams(location.search).get("fixture");
const fixture = Object.hasOwn(fixtures, requestedFixture) ? requestedFixture : null;
// A seeded review round does not enter the same history or settings as ordinary practice.
const storage = fixture ? scopedStorage("review:") : undefined;
const settings = fixture ?
  { ...DEFAULT_SETTINGS, ...loadSettings(storage), ...fixtures[fixture] } :
  loadSettings();
const log = createRoundLog(storage);
const playerName = byId("player-name");
const exportButton = byId("export-history");
const resetHistory = byId("reset-history");
playerName.value = loadName(storage);
let history;
let historyNotice = "";
let unsavedResultId;
let confirmedCount;
let round;
let fixturePending = Boolean(fixture);
let advancing = false;
let hiddenPause = false;
let clockInterval;
const pressQuestionIds = new WeakMap();

const wallOrigin = Date.now();
const monotonicOrigin = performance.now();
let lastNow = 0;
function now() {
  // Some platforms stop the performance clock during system sleep.
  // The wall origin still lets an expired running round settle on wake.
  lastNow = Math.max(lastNow, performance.now() - monotonicOrigin, Date.now() - wallOrigin);
  return lastNow;
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC",
});

function historyDate(item) {
  const instant = Date.parse(item.date);
  if (item.utcOffsetMinutes === null) return dateTime.format(instant) + " UTC";
  // Format the clock recorded at Start, even on a later visit from another time zone.
  return dateTime.format(instant + item.utcOffsetMinutes * 60_000);
}

function announce(message) {
  byId("announcements").textContent = message;
}

function showOnly(state) {
  setup.hidden = state !== "setup";
  roundPanel.hidden = state !== "running" && state !== "paused";
  results.hidden = state !== "results";
  historySection.hidden = state === "running" || state === "paused";
}

function readSettings() {
  return Object.fromEntries(new FormData(settingsForm));
}

function showSettings(values) {
  for (const [name, value] of Object.entries(values)) {
    settingsForm.elements.namedItem(name).value = value;
  }
}

function settingsLabel(values, includeDuration = true) {
  const parts = [values.mode, values.operation, values.difficulty];
  if (includeDuration) {
    const duration = values.duration;
    if (duration === "untimed") parts.push(duration);
    else parts.push(duration + " min");
  }
  return parts.map((part) => part[0].toUpperCase() + part.slice(1)).join(" · ");
}

function roundStatus(summary) {
  const statuses = { completed: "Completed", "early-ended": "Early ended", untimed: "Untimed" };
  return statuses[summary.status] + (summary.paused ? " · Paused" : "");
}

function clockText(milliseconds, roundUp = false) {
  const total = roundUp ? Math.ceil(milliseconds / 1000) : Math.floor(milliseconds / 1000);
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

function durationText(milliseconds) {
  if (milliseconds >= 10_000) return clockText(milliseconds);
  if (milliseconds > 0 && milliseconds < 50) return "<0.1 s";
  return number.format(milliseconds / 1000) + " s";
}

function rate(value) {
  return value === null ? "—" : number.format(value);
}

function refreshClock() {
  const { remainingMs, activeMs } = round.time(now());
  byId("clock-label").textContent = remainingMs === null ? "Elapsed" : "Time left";
  const next = clockText(remainingMs ?? activeMs, remainingMs !== null);
  const view = byId("clock");
  if (view.textContent !== next) view.textContent = next;
}

function updateClock() {
  if (round?.state !== "running") return;
  handle(round.tick(now()));
  if (round.state === "running") refreshClock();
}

function switchRoundView(isPaused) {
  showOnly(isPaused ? "paused" : "running");
  byId("round-heading").textContent = isPaused ? "Paused" : "Practice";
  running.hidden = isPaused;
  paused.hidden = !isPaused;
  skip.hidden = isPaused;
  pause.hidden = isPaused;
  resume.hidden = !isPaused;
  refreshClock();
}

function showQuestion() {
  byId("question-number").textContent = "Question " + (round.review.length + 1);
  byId("question").textContent = round.question.prompt;
}

function setError(message) {
  answerError.textContent = message;
  answerError.hidden = !message;
  if (message) answer.setAttribute("aria-invalid", "true");
  else answer.removeAttribute("aria-invalid");
}

function paragraph(content) {
  const element = document.createElement("p");
  element.textContent = content;
  return element;
}

function verdictLabel(record, mode) {
  const estimation = mode === "estimation";
  const labels = {
    correct: estimation ? "Within range" : "Correct",
    incorrect: estimation ? "Outside range" : "Incorrect",
    skipped: "Skipped",
    unanswered: "Unanswered",
  };
  return labels[record.verdict];
}

function expectedLabel(record) {
  return "Expected " + record.expected + (record.range ? " · Accepted range " + record.range : "");
}

function revealPrevious(record) {
  const label = verdictLabel(record, round.settings.mode);
  const headline = paragraph("");
  const strong = document.createElement("strong");
  strong.textContent = label;
  headline.append(strong, " · " + record.prompt);
  if (record.answer !== null) headline.append(" · Your answer " + record.answer);
  feedback.replaceChildren(headline, paragraph(expectedLabel(record)));
  feedback.hidden = false;
  announce(label + ". " + expectedLabel(record) + ". Next question: " + round.question.prompt);
}

function focusAnswer() {
  answer.focus({ preventScroll: true });
}

function revealRoundAnswer() {
  // Keep focus in the trusted tap for the phone keyboard. On very short
  // screens the prompt and answer need the space above the seated menu.
  answer.focus();
  if (window.matchMedia("(max-width: 700px)").matches) {
    const anchor = window.innerHeight <= 420 ? byId("question") : roundPanel;
    anchor.scrollIntoView({ block: "start", behavior: "instant" });
  }
}

function showCounts(summary) {
  const entries = [
    [summary.settings.mode === "estimation" ? "Within range" : "Correct", summary.correct],
    [summary.settings.mode === "estimation" ? "Outside range" : "Incorrect", summary.incorrect],
    ["Attempted", summary.attempted], ["Skipped", summary.skipped], ["Unanswered", summary.unanswered],
  ];
  byId("results-counts").replaceChildren(...entries.map(([label, value]) => {
    const item = document.createElement("div");
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    item.append(term, detail);
    return item;
  }));
}

function renderReview(summary) {
  const list = byId("question-review");
  list.closest("details").open = false;
  list.replaceChildren(...round.review.map((record) => {
    const item = document.createElement("li");
    item.textContent = record.prompt + " · " + verdictLabel(record, summary.settings.mode);
    if (record.answer !== null) item.append(paragraph("Your answer " + record.answer));
    item.append(paragraph(expectedLabel(record)));
    if (record.responseMs !== null) {
      item.append(paragraph("Active response time " + number.format(record.responseMs / 1000) + " s"));
    }
    return item;
  }));
}

function renderBest() {
  const isResult = !results.hidden;
  const name = isResult ? round.name : effectiveName(playerName.value);
  const values = isResult ? round.settings : readSettings();
  const best = bestComparable(values, history.rows, name);
  const bestView = byId("history-best");
  bestView.hidden = !best;
  if (best) {
    const heading = document.createElement("strong");
    heading.textContent = "Best with these settings";
    bestView.replaceChildren(heading, " · " + name + " · " + rate(best.correctPerMinute) +
      " correct/min · " + formatAccuracy(best) + " accuracy");
  }
}

function roundCount(count) {
  return count + (count === 1 ? " round" : " rounds");
}

function renderHistory() {
  history = log.snapshot();
  const { rows, unsavedCount, readable } = history;
  const count = rows.length;
  const saved = count - unsavedCount;
  const latest = rows.slice(0, 10);
  const storageMessage = byId("storage-message");
  storageMessage.hidden = !unsavedResultId || results.hidden;
  if (!storageMessage.hidden) {
    storageMessage.textContent = rows.some(row => row.id === unsavedResultId)
      ? "This round is only in this tab. Export it before reloading."
      : "This round was cleared from the log.";
  }
  const scope = [roundCount(saved) + (readable ? " saved" : " previously read from storage")];
  if (unsavedCount) scope.push(roundCount(unsavedCount) + " only in this tab");
  if (count) scope.push("showing latest " + latest.length);
  byId("history-intro").textContent = scope.join(" · ");
  const warnings = [];
  if (!readable) warnings.push("Browser storage cannot be read. Export includes the rounds available in this tab.");
  if (unsavedCount) warnings.push("Export before reloading to keep the rounds held only in this tab.");
  if (history.cleanupPending) warnings.push("The log was cleared. This browser will retry removing the old storage entries.");
  if (historyNotice) warnings.push(historyNotice);
  const message = byId("history-message");
  message.textContent = warnings.join(" ");
  message.hidden = !warnings.length;
  byId("history-empty").hidden = count > 0;
  exportButton.disabled = count === 0;
  resetHistory.hidden = count === 0;
  if (count === 0) clearPrompt.hidden = true;
  if (!clearPrompt.hidden) {
    confirmedCount = count;
    byId("clear-history-prompt").textContent = "Clear all " + roundCount(count) +
      " and their personal bests? Your name and settings will be kept.";
  }
  byId("history-list").replaceChildren(...latest.map((item) => {
    const row = document.createElement("li");
    const date = historyDate(item);
    row.append(
      paragraph((item.name ?? "Unlabeled (legacy)") + " · " + settingsLabel(item.settings)),
      paragraph(date + " · " + roundStatus(item) + " · " +
        formatAccuracy(item) + " accuracy · " + rate(item.questionsPerMinute) + " questions/min"),
      paragraph(durationText(item.activeMs) + " active · " + durationText(item.wallMs) + " wall · " +
        item.correct + " correct · " + item.incorrect + " incorrect · " + item.skipped + " skipped · " +
        item.unanswered + " unanswered"),
    );
    return row;
  }));
  renderBest();
}

function showResults() {
  clearInterval(clockInterval);
  advancing = false;
  const summary = round.summary;
  const message = byId("storage-message");
  message.hidden = true;
  byId("results-label").textContent = summary.name + " · " + roundStatus(summary) + " · " + settingsLabel(summary.settings);
  byId("score-accuracy").textContent = formatAccuracy(summary);
  byId("score-speed").textContent = rate(summary.questionsPerMinute);
  byId("score-correct-speed").textContent = rate(summary.correctPerMinute);
  byId("results-timing").textContent = durationText(summary.activeMs) + " active · " + durationText(summary.wallMs) + " wall";
  showCounts(summary);
  renderReview(summary);
  showOnly("results");
  byId("results-heading").focus();
  announce("Round ended. " + formatAccuracy(summary) + " accuracy. " +
    rate(summary.questionsPerMinute) + " questions per minute.");
  historyNotice = "";
  unsavedResultId = log.save(summary) ? undefined : summary.id;
  renderHistory();
  if (unsavedResultId) announce(message.textContent);
}

function handle(outcome) {
  switch (outcome.kind) {
    case "finished":
      showResults();
      break;
    case "paused":
      switchRoundView(true);
      if (!document.hidden) resume.focus({ preventScroll: true });
      announce(hiddenPause ? "Practice paused while the page was hidden." : "Practice paused.");
      break;
    case "resumed":
      switchRoundView(false);
      revealRoundAnswer();
      announce("Practice resumed. " + round.question.prompt);
      break;
    case "invalid":
      setError(outcome.error);
      focusAnswer();
      announce(outcome.error);
      break;
    case "answered":
    case "skipped":
      answer.value = "";
      setError("");
      showQuestion();
      revealPrevious(outcome.record);
      focusAnswer();
      break;
  }
}

function fixtureMatches(values) {
  return fixturePending && Object.entries(fixtures[fixture]).every(([key, value]) => values[key] === value);
}

function startRound(values, replay = false) {
  const selectedFixture = !replay && fixtureMatches(values) ? fixture : undefined;
  if (selectedFixture) fixturePending = false;
  saveSettings(values, storage);
  const name = replay ? round.name : effectiveName(playerName.value);
  if (!replay) saveName(playerName.value, storage);
  clearPrompt.hidden = true;
  round = createRound(values, makeGenerator(values, { fixture: selectedFixture }), { name });
  hiddenPause = false;
  answer.value = "";
  setError("");
  feedback.hidden = true;
  feedback.replaceChildren();
  byId("round-settings").textContent = settingsLabel(values, false);
  showQuestion();
  switchRoundView(false);
  revealRoundAnswer();
  round.start(now());
  refreshClock();
  if (document.hidden) autoPause();
  else announce("Round started. " + round.question.prompt);
  clearInterval(clockInterval);
  clockInterval = setInterval(updateClock, 150);
}

function autoPause() {
  if (round?.state !== "running") return;
  hiddenPause = true;
  handle(round.pause(now()));
}

function applyCurrentAction(perform, opener) {
  const stored = pressQuestionIds.get(opener);
  pressQuestionIds.delete(opener);
  if (round?.state !== "running" || advancing) return;
  advancing = true;
  try {
    handle(perform(stored ?? round.question.id));
  } finally {
    queueMicrotask(() => { advancing = false; });
  }
}

// Pointer actions carry the ID captured before the click. Native Enter/Space
// events still reach their usual controls. Ignore held keys and duplicate clicks.
for (const control of [submit, skip]) {
  control.addEventListener("pointerdown", () => {
    if (round?.state === "running") pressQuestionIds.set(control, round.question.id);
  });
  control.addEventListener("pointercancel", () => pressQuestionIds.delete(control));
  control.addEventListener("keydown", () => pressQuestionIds.delete(control));
  control.addEventListener("click", (event) => {
    if (event.detail > 1) {
      event.preventDefault();
      pressQuestionIds.delete(control);
    }
  }, true);
}
byId("practice").addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.target === answer && event.key === "Enter") pressQuestionIds.delete(submit);
  if (event.repeat && (event.key === "Enter" || (event.key === " " && event.target instanceof HTMLButtonElement))) {
    event.preventDefault();
  }
});

playerName.addEventListener("input", renderBest);
playerName.addEventListener("change", () => saveName(playerName.value, storage));
settingsForm.addEventListener("change", () => {
  const values = readSettings();
  saveSettings(values, storage);
  renderBest();
});
settingsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (setup.hidden) return;
  startRound(readSettings());
});
answerForm.addEventListener("submit", (event) => {
  event.preventDefault();
  applyCurrentAction((questionId) => round.answer(answer.value, questionId, now()), submit);
});
answer.addEventListener("input", () => setError(""));
for (const button of document.querySelectorAll("[data-suffix]")) {
  button.addEventListener("click", () => {
    if (round?.state !== "running") return;
    const value = withSuffix(answer.value, button.dataset.suffix);
    if (value === null) {
      const message = "Enter a number first.";
      setError(message);
      announce(message);
    } else {
      answer.value = value;
      setError("");
    }
    focusAnswer();
    answer.setSelectionRange(answer.value.length, answer.value.length);
  });
}
skip.addEventListener("click", (event) => {
  if (event.defaultPrevented) return;
  applyCurrentAction((questionId) => round.skip(questionId, now()), skip);
});
pause.addEventListener("click", () => {
  hiddenPause = false;
  if (round) handle(round.pause(now()));
});
resume.addEventListener("click", () => {
  hiddenPause = false;
  if (round) handle(round.resume(now()));
});
finish.addEventListener("click", () => {
  if (round) handle(round.finish(now()));
});
byId("replay").addEventListener("click", () => {
  if (!results.hidden) startRound(round.settings, true);
});
byId("change-settings").addEventListener("click", () => {
  showSettings(round.settings);
  showOnly("setup");
  renderHistory();
  byId("setup-heading").focus();
});

exportButton.addEventListener("click", () => {
  const { rows } = log.snapshot();
  if (!rows.length) {
    renderHistory();
    return;
  }
  const file = makeExport(rows, byId("export-format").value, { review: Boolean(fixture) });
  const url = URL.createObjectURL(new Blob([file.text], { type: file.mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.filename;
  document.body.append(link);
  link.click();
  link.remove();
  // Allow the browser's download handoff to finish before releasing the snapshot.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  announce("Export requested for " + roundCount(rows.length) + ".");
});

resetHistory.addEventListener("click", () => {
  clearPrompt.hidden = false;
  renderHistory();
  if (!clearPrompt.hidden) byId("confirm-clear").focus();
});
byId("cancel-clear").addEventListener("click", () => {
  clearPrompt.hidden = true;
  resetHistory.focus();
});
byId("confirm-clear").addEventListener("click", () => {
  if (clearPrompt.hidden) return;
  if (log.snapshot().rows.length !== confirmedCount) {
    renderHistory();
    announce("The round count changed. Review the updated count.");
    return;
  }
  const cleared = log.clear();
  historyNotice = cleared ? "" : "Could not clear the saved rounds. Try again when browser storage is available.";
  clearPrompt.hidden = true;
  if (cleared) unsavedResultId = undefined;
  renderHistory();
  if (cleared) {
    byId("history-heading").focus();
  } else {
    resetHistory.focus();
  }
  announce(cleared ? (history.readable ? "Round log cleared." : "Cleared the rounds available in this tab.") : historyNotice);
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) autoPause();
  else if (round?.state === "paused" && hiddenPause && document.activeElement === document.body) resume.focus();
  else updateClock();
});
document.addEventListener("freeze", autoPause);
window.addEventListener("pagehide", autoPause);
window.addEventListener("pageshow", updateClock);
window.addEventListener("focus", updateClock);
window.addEventListener("storage", renderHistory);
window.addEventListener("pageshow", renderHistory);

if (fixture) {
  const fixtureNote = byId("fixture-note");
  fixtureNote.textContent = "Review mode. The first matching round opens with a fixed question. Review rounds and exports are separate from ordinary practice.";
  fixtureNote.hidden = false;
}
showSettings(settings);
renderHistory();
byId("start").disabled = false;
