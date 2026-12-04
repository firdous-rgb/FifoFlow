/**
 * Error thrown when input parameters fail validation.
 */
export class ValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ValidationError';
    this.code = 'VALIDATION_ERROR';
    this.statusCode = 400;
    this.details = details;
  }
}

/**
 * Error thrown when a sale requests more units than available in inventory batches.
 */
export class InsufficientStockError extends Error {
  constructor({ productId, requestedQuantity, availableQuantity }) {
    super(
      `Insufficient stock for product "${productId}": requested ${requestedQuantity}, available ${availableQuantity}`
    );
    this.name = 'InsufficientStockError';
    this.code = 'INSUFFICIENT_STOCK';
    this.statusCode = 409;
    this.productId = productId;
    this.requestedQuantity = requestedQuantity;
    this.availableQuantity = availableQuantity;
  }
}

