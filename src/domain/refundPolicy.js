import { DomainError } from "./errors.js";

export function calculateRefund({ amountCents, startsAt, now } = {}) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new DomainError("VALIDATION", "amountCents must be a whole number");
  }
  const start = new Date(startsAt).getTime();
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(current)) {
    throw new DomainError("VALIDATION", "startsAt and now must be valid dates");
  }
  if (current >= start) {
    throw new DomainError("EVENT_STARTED", "The event has started");
  }

  const daysBefore = (start - current) / (24 * 60 * 60 * 1000);
  if (daysBefore >= 7) return Math.floor(amountCents);
  if (daysBefore >= 2) return Math.floor(amountCents * 0.5);
  return 0;
}

export default calculateRefund;
