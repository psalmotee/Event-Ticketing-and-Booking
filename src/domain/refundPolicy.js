import { DomainError } from "./errors.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function databaseTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string") return Number.NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T00:00:00Z`).getTime();
  }
  const normalized = value.includes(" ")
    ? value.replace(" ", "T")
    : value;
  const withDatabaseTimezone = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i
    .test(normalized)
    ? normalized
    : `${normalized}Z`;
  return new Date(withDatabaseTimezone).getTime();
}

export function getRefundPercentage({ startsAt, now } = {}) {
  const start = databaseTimestamp(startsAt);
  const current = databaseTimestamp(now);
  if (!Number.isFinite(start) || !Number.isFinite(current)) {
    throw new DomainError("VALIDATION", "startsAt and now must be valid dates");
  }
  if (current >= start) {
    throw new DomainError("EVENT_STARTED", "The event has started");
  }

  const timeUntilStart = start - current;
  if (timeUntilStart >= 7 * DAY_MS) return 100;
  if (timeUntilStart >= 2 * DAY_MS) return 50;
  return 0;
}

export function calculateRefund({ amountCents, startsAt, now } = {}) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new DomainError("VALIDATION", "amountCents must be a whole number");
  }
  return Math.floor(
    amountCents * getRefundPercentage({ startsAt, now }) / 100,
  );
}

export default calculateRefund;
