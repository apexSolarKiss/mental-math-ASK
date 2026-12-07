import test from 'node:test';
import assert from 'node:assert/strict';
import { GENERATOR_VERSION, describe, grade, makeGenerator, withSuffix } from '../public/math.mjs';

const OPERATIONS = ['addition', 'subtraction', 'multiplication', 'division', 'percents'];
const MODES = ['precise', 'estimation'];
const DIFFICULTIES = ['easy', 'medium', 'hard'];
const SYMBOLS = { '+': 'addition', '−': 'subtraction', '×': 'multiplication', '÷': 'division' };

function seeded(initial) {
  let state = initial;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function drawPosition(value, lower, upper) {
  return (value - lower + 0.25) / (upper - lower + 1);
}

function generatorWithDraws(settings, draws) {
  let index = 0;
  return makeGenerator(settings, { rng: () => draws[index++] ?? 0 });
}

function assertInRange(value, low, high) {
  assert.ok(Number.isInteger(value) && low <= value && value <= high, `${value} not in [${low}, ${high}]`);
}

function assertOperableCell(question, settings) {
  const { mode, operation, difficulty } = settings;
  assert.equal(question.mode, mode);
  assert.equal(question.operation, operation);
  assert.equal(question.difficulty, difficulty);
  const [left, right] = question.operands;
  const index = DIFFICULTIES.indexOf(difficulty);

  if (operation === 'addition' || operation === 'subtraction') {
    const bounds = mode === 'precise' ? [[1, 99], [100, 999], [1_000, 9_999]] :
      [[100, 999], [1_000, 99_999], [100_000, 9_999_999]];
    for (const value of question.operands) assertInRange(value, ...bounds[index]);
    if (operation === 'subtraction') {
      assert.ok(left >= right);
      if (mode === 'estimation') assert.ok((left - right) * 4 >= left);
    }
  }

  if (operation === 'multiplication') {
    const bounds = mode === 'precise' ?
      [[2, 12, 2, 12], [12, 99, 2, 12], [12, 99, 12, 99]] :
      [[12, 99, 12, 99], [100, 999, 12, 99], [100, 9_999, 100, 999]];
    const [minLeft, maxLeft, minRight, maxRight] = bounds[index];
    assertInRange(left, minLeft, maxLeft);
    assertInRange(right, minRight, maxRight);
  }

  if (operation === 'division') {
    const bounds = mode === 'precise' ?
      [[2, 12, 2, 12], [12, 99, 2, 12], [12, 99, 12, 99]] :
      [[1_000, 9_999, 12, 99], [10_000, 999_999, 100, 999], [100_000, 9_999_999, 12, 9_999]];
    const [minDividendOrQuotient, maxDividendOrQuotient, minDivisor, maxDivisor] = bounds[index];
    assertInRange(mode === 'precise' ? left / right : left, minDividendOrQuotient, maxDividendOrQuotient);
    assertInRange(right, minDivisor, maxDivisor);
  }

  if (operation === 'percents') {
    if (mode === 'precise') {
      if (difficulty === 'easy') {
        assert.ok([10, 20, 25, 50, 75].includes(left));
        assertInRange(right / 20, 1, 20);
      } else if (difficulty === 'medium') {
        assertInRange(left / 5, 1, 19);
        assertInRange(right / 20, 5, 100);
      } else {
        assertInRange(left * 2, 2, 198);
        assertInRange(right, 100, 9_999);
        if (!Number.isInteger(left)) assert.equal(right % 2, 0);
      }
      assert.equal(100n % question.answer.denominator, 0n);
    } else if (difficulty === 'easy') {
      assert.ok([12, 18, 23, 27, 35, 42, 65, 78].includes(left));
      assertInRange(right, 100, 9_999);
    } else if (difficulty === 'medium') {
      assertInRange(left, 1, 99);
      assertInRange(right, 10_000, 999_999);
    } else {
      const tenths = Math.round(left * 10);
      assert.ok(Math.abs(tenths / 10 - left) < 0.00001);
      assertInRange(tenths, 11, 999);
      assertInRange(right, 100_000, 9_999_999);
    }
  }
  if (mode === 'estimation') assert.ok(question.answer.numerator > 0n);
}

// Start from the visible prompt, independently of the generator's exact answer.
function readPrompt(prompt) {
  const [lhs, operation, rhs] = prompt.replaceAll(',', '').split(' ');
  const right = BigInt(rhs);
  if (operation === 'of') {
    const [integral, fraction = ''] = lhs.slice(0, -1).split('.');
    return [BigInt(integral + fraction) * right, 100n * 10n ** BigInt(fraction.length)];
  }
  const left = BigInt(lhs);
  if (operation === '+') return [left + right, 1n];
  if (operation === '−') return [left - right, 1n];
  if (operation === '×') return [left * right, 1n];
  assert.equal(operation, '÷');
  return [left, right];
}

function assertIndependentAnswer(question) {
  const [numerator, denominator] = readPrompt(question.prompt);
  assert.equal(question.answer.numerator * denominator, numerator * question.answer.denominator);
  if (question.mode === 'precise') {
    // All precise answers fit to two decimal places. Build that spelling from
    // the independent arithmetic, instead of grading the engine's own display.
    assert.equal(100n * numerator % denominator, 0n, question.prompt);
    const cents = 100n * numerator / denominator;
    const text = `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
    assert.equal(grade(question, text, 'precise').correct, true);
  } else {
    // The truncated answer at 0.001 precision is well inside the exact 20% window.
    const thousandths = 1_000n * numerator / denominator;
    const text = `${thousandths / 1_000n}.${String(thousandths % 1_000n).padStart(3, '0')}`;
    assert.equal(grade(question, text, 'estimation').correct, true);
  }
}

for (const mode of MODES) {
  for (const difficulty of DIFFICULTIES) {
    for (const operation of OPERATIONS) {
      test(`${mode} ${operation} ${difficulty} obeys curriculum and independent mathematics`, () => {
        const settings = { mode, operation, difficulty };
        const next = makeGenerator(settings, { rng: seeded(7_303) });
        let previous = '';
        for (let i = 0; i < 96; i += 1) {
          const question = next();
          assert.notEqual(question.prompt, previous);
          const glyph = question.prompt.split(' ')[1];
          assert.equal(glyph === 'of' ? 'percents' : SYMBOLS[glyph], operation);
          assertOperableCell(question, settings);
          assertIndependentAnswer(question);
          previous = question.prompt;
        }
      });
    }
    test(`${mode} random ${difficulty} includes each operation once per offered bag`, () => {
      const next = makeGenerator({ mode, operation: 'random', difficulty }, { rng: seeded(616) });
      let previous = '';
      const bagOrders = new Set();
      for (let cycle = 0; cycle < 12; cycle += 1) {
        const presented = [];
        for (let slot = 0; slot < 5; slot += 1) {
          // The call is the presentation. No grade call is necessary to consume the slot.
          const question = next();
          assert.notEqual(question.prompt, previous);
          const { operation } = question;
          presented.push(operation);
          assertOperableCell(question, { mode, operation, difficulty });
          assertIndependentAnswer(question);
          previous = question.prompt;
        }
        assert.deepEqual([...presented].sort(), [...OPERATIONS].sort());
        bagOrders.add(presented.join(','));
      }
      assert.ok(bagOrders.size > 1, 'each new bag should be shuffled');
    });
  }
}

test('bounded retries handle constant RNG draws and keep valid, distinct prompts', () => {
  for (const mode of MODES) {
    for (const difficulty of DIFFICULTIES) {
      for (const operation of OPERATIONS) {
        const settings = { mode, operation, difficulty };
        const next = makeGenerator(settings, { rng: () => 0 });
        let previous = '';
        for (let i = 0; i < 5; i += 1) {
          const question = next();
          assert.notEqual(question.prompt, previous);
          assertOperableCell(question, settings);
          previous = question.prompt;
        }
      }
    }
  }
});

test('review fixtures match their settings once, followed by ordinary generation', () => {
  const cases = [
    ['multiply', { mode: 'precise', operation: 'multiplication', difficulty: 'hard' }, '37 × 48', '1776', '1,776', ''],
    ['estimate', { mode: 'estimation', operation: 'percents', difficulty: 'medium' }, '19% of 480,000', '96k', '91,200', '72,960–109,440'],
  ];
  for (const [fixture, settings, prompt, input, expected, range] of cases) {
    const scripted = makeGenerator(settings, { rng: seeded(29), fixture });
    const ordinary = makeGenerator(settings, { rng: seeded(29) });
    const first = scripted();
    assert.equal(first.prompt, prompt);
    assert.deepEqual(grade(first, input, settings.mode), { valid: true, correct: true, expected, range });
    assert.deepEqual(scripted(), ordinary());
    assert.deepEqual(scripted(), ordinary());

    const other = { ...settings, difficulty: 'easy' };
    const mismatched = makeGenerator(other, { rng: seeded(29), fixture });
    assert.deepEqual(mismatched(), makeGenerator(other, { rng: seeded(29) })());
  }
  assert.equal(GENERATOR_VERSION, 1);
});

test('hard percentages preserve half-point rates and exact two-place answers', () => {
  const settings = { mode: 'precise', operation: 'percents', difficulty: 'hard' };
  const half = generatorWithDraws(settings, [drawPosition(25, 2, 198), drawPosition(124, 50, 4_999)])();
  assert.equal(half.prompt, '12.5% of 248');
  assert.deepEqual(describe(half, 'precise'), { expected: '31', range: '' });
  assert.equal(grade(half, '31', 'precise').correct, true);

  const integer = generatorWithDraws(settings, [drawPosition(34, 2, 198), drawPosition(265, 100, 9_999)])();
  assert.equal(integer.prompt, '17% of 265');
  assert.equal(describe(integer, 'precise').expected, '45.05');
  assert.equal(grade(integer, '45.050', 'precise').correct, true);
  assert.equal(grade(integer, '45.05001', 'precise').correct, false);
});

test('estimation bounds are inclusive and do not round error or cutoff', () => {
  const settings = { mode: 'estimation', operation: 'addition', difficulty: 'easy' };
  const q = makeGenerator(settings, { rng: () => drawPosition(500, 100, 999) })();
  assert.deepEqual(describe(q, 'estimation'), { expected: '1,000', range: '800–1,200' });
  for (const value of ['800', '1200', '1.2K']) assert.equal(grade(q, value, 'estimation').correct, true);
  for (const value of ['799.99', '1200.01', '1204', '1.204k']) assert.equal(grade(q, value, 'estimation').correct, false);
});

test('nonterminating expected value and bounds show exact fractions and labelled approximations', () => {
  const settings = { mode: 'estimation', operation: 'division', difficulty: 'easy' };
  const q = generatorWithDraws(settings, [drawPosition(1_000, 1_000, 9_999), drawPosition(13, 12, 99)])();
  const display = describe(q, 'estimation');
  assert.equal(display.expected, '1,000/13 (≈ 76.9231)');
  assert.equal(display.range, '800/13 (≈ 61.5385)–1,200/13 (≈ 92.3077)');
  assert.equal(grade(q, '61.53846', 'estimation').correct, false);
  assert.equal(grade(q, '61.53847', 'estimation').correct, true);
  assert.equal(grade(q, '92.30769', 'estimation').correct, true);
  assert.equal(grade(q, '92.30770', 'estimation').correct, false);
});

test('answer parsing normalizes numeric notation without accepting junk or expressions', () => {
  const settings = { mode: 'precise', operation: 'addition', difficulty: 'medium' };
  const q = generatorWithDraws(settings, [drawPosition(250, 100, 999), drawPosition(1_000 - 1, 100, 999)])();
  // 250 + 999 = 1249. Use the explicit grade path with the independently known numeric forms.
  assert.equal(q.prompt, '250 + 999');
  for (const value of ['1249', '1,249', '1.249k', '  +1.249K  ', '0.001249M', '0.000001249b', '1249.000']) {
    assert.equal(grade(q, value, 'precise').correct, true);
  }
  for (const value of ['1250', '-1249', '1249.1', '.50', '12490000000000000000000000000000000000000']) {
    assert.equal(grade(q, value, 'precise').valid, true);
    assert.equal(grade(q, value, 'precise').correct, false);
  }
  for (const value of ['', '   ', '12,49', '1,24,900', '1,249.0.0', '1.249kk', '1249abc',
    '1249%', '1 249', '1.249 k', '1248+1', '1249/1', 'Infinity', 'NaN', '1e3', null]) {
    const answer = grade(q, value, 'precise');
    assert.equal(answer.valid, false);
    assert.ok(answer.error);
  }
  const qExact = generatorWithDraws(settings, [drawPosition(251, 100, 999), drawPosition(999, 100, 999)])();
  for (const value of ['1250', '1,250', '1.25k']) assert.equal(grade(qExact, value, 'precise').correct, true);
});

test('mobile suffix actions preserve the numeric part and replace rather than stack', () => {
  assert.equal(withSuffix('1,250.00', 'k'), '1,250.00k');
  assert.equal(withSuffix('  +1.250k  ', 'M'), '+1.250m');
  assert.equal(withSuffix('1.25M', 'b'), '1.25b');
  assert.equal(withSuffix('-.5', 'K'), '-.5k');
  for (const draft of ['', '+', '1.25bK', '1,25', '1+2', 'number']) assert.equal(withSuffix(draft, 'k'), null);
  assert.equal(withSuffix('1250', 'million'), null);
});

test('excessive pasted numbers and decimals stay unscored before exact arithmetic', () => {
  const question = makeGenerator({ mode: 'precise', operation: 'multiplication', difficulty: 'hard' },
    { fixture: 'multiply' })();
  const atLimit = '1776.' + '0'.repeat(251);
  assert.equal(grade(question, atLimit, 'precise').correct, true);
  assert.equal(withSuffix(atLimit, 'k'), null);
  assert.equal(withSuffix(atLimit.slice(0, -1) + 'k', 'm'), atLimit.slice(0, -1) + 'm');

  for (const oversized of [atLimit + '0', '1.' + '0'.repeat(100_000) + 'k', '9'.repeat(100_000)]) {
    const result = grade(question, oversized, 'precise');
    assert.equal(result.valid, false);
    assert.equal(Object.hasOwn(result, 'correct'), false);
    assert.ok(result.error);
    assert.equal(withSuffix(oversized, 'k'), null);
  }
});
