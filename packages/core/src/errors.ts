/**
 * Thrown when data crossing a core boundary fails validation. The message is fixed and never includes
 * the rejected value, so health data cannot reach logs through an error.
 */
export class CoreValidationError extends Error {
  constructor(subject: string) {
    super(`${subject} failed validation`);
    this.name = "CoreValidationError";
  }
}

/** Thrown when a route or parameter is not allowed. The message is fixed and carries no supplied value. */
export class ApiPathError extends Error {
  constructor() {
    super("Invalid API path or parameters");
    this.name = "ApiPathError";
  }
}
