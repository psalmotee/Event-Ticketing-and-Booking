export class DomainError extends Error {
  constructor(code, message, details) {
    if (typeof code !== 'string' || code.length === 0) {
      throw new TypeError('DomainError code must be a non-empty string');
    }
    if (typeof message !== 'string' || message.length === 0) {
      throw new TypeError('DomainError message must be a non-empty string');
    }

    super(message);
    this.name = 'DomainError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
