import test from 'node:test';
import assert from 'node:assert/strict';
import {
  divideScaledByQuantity,
  formatScaledAmount,
  multiplyQuantityByScaledPrice,
  scaledToNumber,
  toScaledAmount,
} from '../src/utils/money.js';

test('money helpers avoid IEEE-754 floating point drift', () => {
  const a = toScaledAmount(0.1);
  const b = toScaledAmount(0.2);
  const sum = a + b;

  assert.equal(formatScaledAmount(sum), '0.3000');
  assert.equal(scaledToNumber(sum), 0.3);

  const line = multiplyQuantityByScaledPrice(3, toScaledAmount('19.99'));
  assert.equal(formatScaledAmount(line), '59.9700');
  assert.equal(scaledToNumber(line), 59.97);

  // 100.00 / 3 = 33.3333 (half-up)
  const avg = divideScaledByQuantity(toScaledAmount('100.00'), 3);
  assert.equal(formatScaledAmount(avg), '33.3333');
  assert.equal(scaledToNumber(avg), 33.3333);
});

test('money helpers handle scientific notation and 4-decimal rounding', () => {
  assert.equal(formatScaledAmount(toScaledAmount(1e-4)), '0.0001');
  assert.equal(formatScaledAmount(toScaledAmount('12.34565')), '12.3457');
  assert.equal(formatScaledAmount(toScaledAmount('12.34564')), '12.3456');
});

