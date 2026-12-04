/**
 * Base class for errors that map cleanly onto an HTTP response.
 * Every error body produced from these follows the shape { error, code, details? }.
 */
export class AppError extends Error {
  constructor(message, { code = 'INTERNAL_ERROR', statusCode = 500, details } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    if (details !== undefined) this.details = details;
  }
}

/**
 * Error thrown when input parameters fail validation.
 */
export class ValidationError extends AppError {
  constructor(message, details = {}) {
    super(message, { code: 'VALIDATION_ERROR', statusCode: 400, details });
  }
}

/**
 * Error thrown when a monetary amount or quantity cannot be represented
 * in the database column (NUMERIC(14, 4) / INTEGER).
 */
export class ValueOutOfRangeError extends AppError {
  constructor(message, details = {}) {
    super(message, { code: 'VALUE_OUT_OF_RANGE', statusCode: 400, details });
  }
}

/**
 * Error thrown when a sale requests more units than available in inventory batches.
 */
export class InsufficientStockError extends AppError {
  constructor({ productId, requestedQuantity, availableQuantity }) {
    super(
      `Insufficient stock for product "${productId}": requested ${requestedQuantity}, available ${availableQuantity}`,
      {
        code: 'INSUFFICIENT_STOCK',
        statusCode: 409,
        details: { product_id: productId, requested_quantity: requestedQuantity, available_quantity: availableQuantity },
      }
    );
    this.productId = productId;
    this.requestedQuantity = requestedQuantity;
    this.availableQuantity = availableQuantity;
  }
}

/**
 * Error thrown when an event_id / Idempotency-Key is reused with a different payload.
 */
export class IdempotencyConflictError extends AppError {
  constructor(eventId) {
    super(`event_id "${eventId}" was already used with a different payload`, {
      code: 'IDEMPOTENCY_CONFLICT',
      statusCode: 409,
      details: { event_id: eventId },
    });
    this.eventId = eventId;
  }
}

export class NotFoundError extends AppError {
  constructor(message, code = 'NOT_FOUND') {
    super(message, { code, statusCode: 404 });
  }
}

/**
 * Domain errors are deterministic: retrying the same event will fail the same way.
 * They are recorded as rejected events (dead letters) rather than retried.
 */
export function isDomainError(error) {
  return (
    error instanceof ValidationError ||
    error instanceof ValueOutOfRangeError ||
    error instanceof InsufficientStockError ||
    error instanceof IdempotencyConflictError
  );
}

const PG_ERROR_MAP = {
  '22003': { statusCode: 400, code: 'VALUE_OUT_OF_RANGE', message: 'Numeric value out of range' },
  '23514': { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Value violates a data constraint' },
  '22P02': { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Invalid input syntax' },
  '22007': { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Invalid date/time value' },
  '22008': { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Date/time value out of range' },
};

/**
 * Translates well-known PostgreSQL SQLSTATE codes into client errors without leaking internals.
 * Returns null when the error is not a recognised client-caused database error.
 */
export function mapPgError(error) {
  if (!error || typeof error.code !== 'string') return null;
  const mapped = PG_ERROR_MAP[error.code];
  if (!mapped) return null;
  return mapped.code === 'VALUE_OUT_OF_RANGE'
    ? new ValueOutOfRangeError(mapped.message)
    : new ValidationError(mapped.message);
}

/**
 * Normalises any thrown value into a domain error when it is client-caused, otherwise returns it unchanged.
 */
export function toDomainError(error) {
  if (error instanceof AppError) return error;
  return mapPgError(error) || error;
}
