const SCALE_DIGITS = 4;
const SCALE_FACTOR = 10n ** BigInt(SCALE_DIGITS);

/** Largest value storable in NUMERIC(14, 4): 9,999,999,999.9999 (as a 10^4-scaled BigInt). */
export const MAX_SCALED_AMOUNT = 10n ** 14n - 1n;
/** Guards against pathological inputs such as "1e999999999" expanding into gigabytes of zeros. */
const MAX_EXPONENT_MAGNITUDE = 40;
const MAX_AMOUNT_STRING_LENGTH = 64;

/**
 * Thrown when an amount is syntactically valid but outside the supported range.
 */
export class AmountRangeError extends RangeError {
  constructor(message) {
    super(message);
    this.name = 'AmountRangeError';
  }
}

/**
 * Returns true when a 10^4-scaled amount fits in NUMERIC(14, 4).
 */
export function isWithinNumericBounds(scaled) {
  const abs = scaled < 0n ? -scaled : scaled;
  return abs <= MAX_SCALED_AMOUNT;
}

/**
 * Expands scientific notation (e.g. "1e-4") into a plain decimal string.
 */
function expandScientificNotation(raw) {
  const match = raw.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return raw;

  const [, sign, intPart, fracPart = '', expStr] = match;
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp) || Math.abs(exp) > MAX_EXPONENT_MAGNITUDE) {
    throw new AmountRangeError(`Amount exponent out of supported range: "${raw}"`);
  }
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;

  if (decimalPos <= 0) {
    return `${sign}0.${'0'.repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

/**
 * Parses a number or decimal string into a BigInt scaled by 10^4 (matching NUMERIC(14, 4)).
 * Rounds half-up if more than 4 fractional digits are present.
 */
export function toScaledAmount(value) {
  if (value === null || value === undefined || value === '') {
    throw new Error('Amount cannot be empty');
  }

  let str;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Amount must be a finite number');
    }
    str = expandScientificNotation(value.toString());
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > MAX_AMOUNT_STRING_LENGTH) {
      throw new AmountRangeError('Amount string is too long');
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      throw new Error(`Invalid numeric amount: "${value}"`);
    }
    str = expandScientificNotation(trimmed);
  } else {
    throw new Error('Amount must be a number or numeric string');
  }

  const negative = str.startsWith('-');
  const unsigned = str.replace(/^[+-]/, '');
  const [intPart = '0', fracPart = ''] = unsigned.split('.');

  const paddedFrac = fracPart.padEnd(SCALE_DIGITS + 1, '0');
  const keptFrac = paddedFrac.slice(0, SCALE_DIGITS);
  const nextDigit = Number.parseInt(paddedFrac[SCALE_DIGITS] || '0', 10);

  let scaled = BigInt(intPart || '0') * SCALE_FACTOR + BigInt(keptFrac);
  if (nextDigit >= 5) {
    scaled += 1n;
  }

  return negative ? -scaled : scaled;
}

/**
 * Formats a 10^4-scaled BigInt into a fixed 4-decimal string for PostgreSQL NUMERIC(14, 4).
 */
export function formatScaledAmount(scaled) {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const intPart = abs / SCALE_FACTOR;
  const fracPart = (abs % SCALE_FACTOR).toString().padStart(SCALE_DIGITS, '0');
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

/**
 * Converts a 10^4-scaled BigInt into a clean JavaScript Number without float drift.
 */
export function scaledToNumber(scaled) {
  return Number(formatScaledAmount(scaled));
}

/**
 * Multiplies an integer quantity by a 10^4-scaled unit price (result remains 10^4-scaled).
 */
export function multiplyQuantityByScaledPrice(quantity, unitPriceScaled) {
  return BigInt(quantity) * unitPriceScaled;
}

/**
 * Divides a 10^4-scaled total cost by an integer quantity, rounding half-up to 4 decimals.
 */
export function divideScaledByQuantity(totalScaled, quantity) {
  const divisor = BigInt(quantity);
  if (divisor <= 0n) {
    throw new Error('Quantity divisor must be positive');
  }
  const negative = totalScaled < 0n;
  const abs = negative ? -totalScaled : totalScaled;
  const quotient = (abs + divisor / 2n) / divisor;
  return negative ? -quotient : quotient;
}

