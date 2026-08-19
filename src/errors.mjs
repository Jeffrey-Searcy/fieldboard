/**
 * Defines the typed errors that cross the board's domain and HTTP boundaries.
 * Every expected failure includes a stable code, HTTP status, and plain message.
 */

/** A known board error that can be shown to a person without leaking internals. */
export class BoardError extends Error {
  /**
   * Create a board error.
   * @param {string} code Stable machine-readable error code.
   * @param {number} status HTTP status for API responses.
   * @param {string} message Plain explanation of the failure.
   * @param {Record<string, unknown>} [details] Optional safe validation details.
   */
  constructor(code, status, message, details = {}) {
    super(message);
    this.name = "BoardError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * Convert an unknown failure into a safe HTTP response shape.
 * @param {unknown} error Failure raised by a request handler.
 * @returns {{status: number, body: {error: {code: string, message: string, details: Record<string, unknown>}}}}
 */
export function toErrorResponse(error) {
  if (error instanceof BoardError) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      },
    };
  }

  return {
    status: 500,
    body: {
      error: {
        code: "INTERNAL_ERROR",
        message: "The board could not complete the request.",
        details: {},
      },
    },
  };
}
