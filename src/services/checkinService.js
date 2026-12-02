import { DomainError } from "../domain/errors.js";
import { verifyTicketToken } from "../lib/ticketToken.js";
import { requireRole } from "../http/guards.js";

function requireRepository(repository) {
  if (!repository?.getBooking) {
    throw new TypeError("A repository is required");
  }
}

export async function checkinService(repository, code, options = {}) {
  requireRepository(repository);
  if (options.request) requireRole(options.request, "staff");
  if (options.role && options.role !== "staff") {
    throw new DomainError("FORBIDDEN", "Staff role is required");
  }

  const payload = verifyTicketToken(code, options.secret);
  if (!payload) {
    throw new DomainError("INVALID", "Ticket code is invalid");
  }

  const booking = await repository.getBooking(payload.reference);
  if (!booking) {
    throw new DomainError("INVALID", "Ticket code is invalid");
  }
  if (
    ["cancelled", "refunded", "CANCELLED", "REFUNDED"].includes(booking.status)
  ) {
    throw new DomainError("INVALID", "Booking is cancelled or refunded");
  }
  if (options.eventId && booking.eventId !== options.eventId) {
    throw new DomainError("INVALID", "Ticket code is for a different event");
  }
  if (booking.status === "checked_in" || booking.checkedInAt) {
    const result = await repository.checkInBooking(
      booking.reference,
      booking.checkedInAt ?? new Date().toISOString(),
    );
    throw new DomainError(
      "DUPLICATE",
      "Ticket code was already used",
      { checkedInAt: result.checkedInAt ?? booking.checkedInAt },
    );
  }
  if (booking.status !== "paid" && booking.status !== "CONFIRMED") {
    throw new DomainError("INVALID", "Booking is not a paid booking");
  }

  if (typeof repository.checkInBooking === "function") {
    const result = await repository.checkInBooking(
      booking.reference,
      options.now ? new Date(options.now).toISOString() : new Date().toISOString(),
    );
    if (!result.checkedIn) {
      throw new DomainError(
        "DUPLICATE",
        "Ticket code was already used",
        { checkedInAt: result.checkedInAt },
      );
    }
    booking.status = "checked_in";
    booking.checkedInAt = result.checkedInAt;
    return booking;
  }

  throw new TypeError("Repository does not support atomic check-in");
}

export const checkInTicket = checkinService;
export const checkInBooking = checkinService;
