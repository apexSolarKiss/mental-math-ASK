export const GENERATOR_VERSION = 1;

const OPERATIONS = ['addition', 'subtraction', 'multiplication', 'division', 'percents'];
const DIFFICULTIES = ['easy', 'medium', 'hard'];
const MODES = ['precise', 'estimation'];
const RETRIES = 16;
const MAX_ANSWER_LENGTH = 256;
const UNITS = { k: 1_000n, m: 1_000_000n, b: 1_000_000_000n };
const DIGITS = /^(?<number>[+-]?(?:(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?|\.\d+))(?<suffix>[kmb])?$/i;
const FORMAT_INTEGER = new Intl.NumberFormat('en-US');

const CURRICULUM = {
  precise: {
    terms: { easy: [1, 99], medium: [100, 999], hard: [1_000, 9_999] },
    multiplication: {
      easy: [[2, 12], [2, 12]],
      medium: [[12, 99], [2, 12]],
      hard: [[12, 99], [12, 99]],
    },
    // These are divisor and quotient ranges; the dividend is constructed.
    division: {
      easy: [[2, 12], [2, 12]],
      medium: [[2, 12], [12, 99]],
      hard: [[12, 99], [12, 99]],
    },
  },
  estimation: {
    terms: { easy: [100, 999], medium: [1_000, 99_999], hard: [100_000, 9_999_999] },
    multiplication: {
      easy: [[12, 99], [12, 99]],
      medium: [[100, 999], [12, 99]],
      hard: [[100, 9_999], [100, 999]],
    },
    division: {
      easy: [[1_000, 9_999], [12, 99]],
      medium: [[10_000, 999_999], [100, 999]],
      hard: [[100_000, 9_999_999], [12, 9_999]],
    },
  },
};

const SYMBOLS = { addition: '+', subtraction: '−', multiplication: '×', division: '÷' };
const PRECISE_EASY_RATES = [10, 20, 25, 50, 75];
const ESTIMATION_EASY_RATES = [12, 18, 23, 27, 35, 42, 65, 78];

function absolute(value) {
  return value < 0n ? -value : value;
}

function rational(numerator, denominator = 1n) {
  let a = absolute(numerator);
  let b = denominator;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return { numerator: numerator / a, denominator: denominator / a };
}

function compare(left, right) {
  return left.numerator * right.denominator - right.numerator * left.denominator;
}

function group(integer) {
  return FORMAT_INTEGER.format(integer);
}

function formatDecimal(coefficient, places) {
  if (places === 0) return group(coefficient);
  const digits = absolute(coefficient).toString().padStart(places + 1, '0');
  const prefix = coefficient < 0n ? '−' : '';
  const whole = group(BigInt(digits.slice(0, -places)));
  const fraction = digits.slice(-places).replace(/0+$/, '');
  return `${prefix}${whole}${fraction ? `.${fraction}` : ''}`;
}

function formatValue(value) {
  const { numerator, denominator } = value;
  let rest = denominator;
  let twos = 0;
  let fives = 0;
  while (rest % 2n === 0n) { rest /= 2n; twos += 1; }
  while (rest % 5n === 0n) { rest /= 5n; fives += 1; }
  if (rest === 1n) {
    const places = Math.max(twos, fives);
    return formatDecimal(numerator * 10n ** BigInt(places) / denominator, places);
  }

  const magnitude = (absolute(numerator) * 10_000n + denominator / 2n) / denominator;
  const approximation = formatDecimal(numerator < 0n ? -magnitude : magnitude, 4);
  return `${group(numerator)}/${group(denominator)} (≈ ${approximation})`;
}

function matchedAnswer(text) {
  if (typeof text !== 'string' || text.length > MAX_ANSWER_LENGTH) return null;
  return DIGITS.exec(text.trim())?.groups ?? null;
}

function parseAnswer(text) {
  const match = matchedAnswer(text);
  if (!match) return null;

  const [whole, fraction = ''] = match.number.replaceAll(',', '').split('.');
  const unit = match.suffix ? UNITS[match.suffix.toLowerCase()] : 1n;
  return rational(BigInt(whole + fraction) * unit, 10n ** BigInt(fraction.length));
}

export function withSuffix(text, suffix) {
  const match = matchedAnswer(text);
  const unit = typeof suffix === 'string' ? suffix.toLowerCase() : '';
  if (!match || !Object.hasOwn(UNITS, unit)) return null;
  const result = match.number + unit;
  return result.length <= MAX_ANSWER_LENGTH ? result : null;
}

function estimationBounds(answer) {
  const { numerator, denominator } = answer;
  return [rational(numerator * 4n, denominator * 5n), rational(numerator * 6n, denominator * 5n)];
}

export function describe(question, mode = question.mode) {
  const expected = formatValue(question.answer);
  const range = mode === 'estimation' ? estimationBounds(question.answer).map(formatValue).join('–') : '';
  return { expected, range };
}

export function grade(question, text, mode = question.mode) {
  const input = parseAnswer(text);
  if (!input) return { valid: false, error: 'Enter a number such as 1250, 1,250, or 1.25k.' };

  let correct;
  if (mode === 'estimation') {
    const [low, high] = estimationBounds(question.answer);
    correct = compare(input, low) >= 0n && compare(input, high) <= 0n;
  } else {
    correct = compare(input, question.answer) === 0n;
  }
  return { valid: true, correct, ...describe(question, mode) };
}

function numericQuestion(mode, operation, difficulty, left, right) {
  const a = BigInt(left);
  const b = BigInt(right);
  let answer;
  switch (operation) {
    case 'addition': answer = rational(a + b); break;
    case 'subtraction': answer = rational(a - b); break;
    case 'multiplication': answer = rational(a * b); break;
    case 'division': answer = rational(a, b); break;
  }
  const prompt = `${group(left)} ${SYMBOLS[operation]} ${group(right)}`;
  return { prompt, operation, operands: [left, right], answer, mode, difficulty };
}

function percentQuestion(mode, difficulty, rateUnits, places, amount) {
  const denominator = 10n ** BigInt(places);
  const rate = BigInt(rateUnits);
  const answer = rational(rate * BigInt(amount), 100n * denominator);
  const prompt = `${formatDecimal(rate, places)}% of ${group(amount)}`;
  return { prompt, operation: 'percents', operands: [rateUnits / Number(denominator), amount], answer, mode, difficulty };
}

function subtractTerms([minimum, maximum], mode, pick) {
  for (let attempt = 0; attempt < RETRIES; attempt += 1) {
    const first = pick(minimum, maximum);
    const second = pick(minimum, maximum);
    const large = Math.max(first, second);
    const small = Math.min(first, second);
    if (mode === 'precise' || 4 * (large - small) >= large) return [large, small];
  }

  // A conditioned draw still meets both range and cancellation constraints
  // when bounded rejection sampling has not yielded a suitable pair.
  const large = pick(Math.ceil(4 * minimum / 3), maximum);
  const small = pick(minimum, Math.floor(3 * large / 4));
  return [large, small];
}

function generatePercent(mode, difficulty, pick) {
  if (mode === 'precise') {
    if (difficulty === 'easy') {
      const rate = PRECISE_EASY_RATES[pick(0, PRECISE_EASY_RATES.length - 1)];
      return percentQuestion(mode, difficulty, rate, 0, 20 * pick(1, 20));
    }
    if (difficulty === 'medium') {
      return percentQuestion(mode, difficulty, 5 * pick(1, 19), 0, 20 * pick(5, 100));
    }
    const halfPoints = pick(2, 198);
    const amount = halfPoints % 2 === 0 ? pick(100, 9_999) : 2 * pick(50, 4_999);
    return percentQuestion(mode, difficulty, 5 * halfPoints, 1, amount);
  }

  if (difficulty === 'easy') {
    const rate = ESTIMATION_EASY_RATES[pick(0, ESTIMATION_EASY_RATES.length - 1)];
    return percentQuestion(mode, difficulty, rate, 0, pick(100, 9_999));
  }
  if (difficulty === 'medium') {
    return percentQuestion(mode, difficulty, pick(1, 99), 0, pick(10_000, 999_999));
  }
  return percentQuestion(mode, difficulty, pick(11, 999), 1, pick(100_000, 9_999_999));
}

function generateQuestion(mode, operation, difficulty, pick) {
  if (operation === 'percents') return generatePercent(mode, difficulty, pick);

  const curriculum = CURRICULUM[mode];
  let operands;
  if (operation === 'addition') {
    const range = curriculum.terms[difficulty];
    operands = [pick(...range), pick(...range)];
  } else if (operation === 'subtraction') {
    operands = subtractTerms(curriculum.terms[difficulty], mode, pick);
  } else {
    const [left, right] = curriculum[operation][difficulty].map(range => pick(...range));
    operands = operation === 'division' && mode === 'precise' ? [left * right, left] : [left, right];
  }
  return numericQuestion(mode, operation, difficulty, ...operands);
}

function fixtureQuestion(mode, operation, difficulty, fixture) {
  if (fixture === 'multiply' && mode === 'precise' && operation === 'multiplication' && difficulty === 'hard') {
    return numericQuestion(mode, operation, difficulty, 37, 48);
  }
  if (fixture === 'estimate' && mode === 'estimation' && operation === 'percents' && difficulty === 'medium') {
    return percentQuestion(mode, difficulty, 19, 0, 480_000);
  }
  return null;
}

function shuffleOperations(pick) {
  const bag = [...OPERATIONS];
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = pick(0, i);
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  return bag;
}

export function makeGenerator({ mode, operation, difficulty }, { rng = Math.random, fixture = null } = {}) {
  if (!MODES.includes(mode) || !DIFFICULTIES.includes(difficulty) ||
      (!OPERATIONS.includes(operation) && operation !== 'random')) {
    throw new RangeError('Choose a valid accuracy mode, problem type, and difficulty.');
  }

  const pick = (minimum, maximum) => minimum + Math.floor(rng() * (maximum - minimum + 1));
  let first = fixtureQuestion(mode, operation, difficulty, fixture);
  let bag = [];
  let previous = '';

  return function next() {
    if (first) {
      const question = first;
      first = null;
      previous = question.prompt;
      return question;
    }

    let kind = operation;
    if (operation === 'random') {
      if (bag.length === 0) bag = shuffleOperations(pick);
      kind = bag.pop();
    }

    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const question = generateQuestion(mode, kind, difficulty, pick);
      if (question.prompt !== previous) {
        previous = question.prompt;
        return question;
      }
    }

    // Constant or adversarial test RNGs can repeat forever. Every cell has
    // distinct valid low- and high-end specimens, without drawing a new bag slot.
    const low = generateQuestion(mode, kind, difficulty, minimum => minimum);
    const question = low.prompt !== previous ? low : generateQuestion(mode, kind, difficulty, (_, maximum) => maximum);
    previous = question.prompt;
    return question;
  };
}
