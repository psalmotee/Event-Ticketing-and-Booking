import { DomainError } from "../domain/errors.js";
import {
  formatTicketCode,
  parseTicketCode,
  verifyTicketToken,
} from "../lib/ticketToken.js";
import { createNotification } from "./notificationService.js";
import { requireRole, requireUser } from "../http/guards.js";

function requireRepository(repository) {
  if (!repository?.getBooking) {
    throw new TypeError("A repository is required");
  }
}

export async function checkinService(repository, code, options = {}) {
  requireRepository(repository);
  let staff;
  if (options.request) {
    staff = requireRole(requireUser(options.request), "staff");
  }
  if (options.role && options.role !== "staff") {
    throw new DomainError("FORBIDDEN", "Staff role is required");
  }

  const payload = verifyTicketToken(code, options.secret);
  const reference = payload?.reference ?? parseTicketCode(code);
  if (!reference) {
    throw new DomainError("INVALID", "Ticket code is invalid");
  }

  const booking = await repository.getBooking(reference);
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
      staff?.id,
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
      staff?.id,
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
    if (staff?.id) booking.checkedInBy = staff.id;
    await createNotification(repository, {
      userId: booking.userId,
      type: "ticket_checked_in",
      title: "Ticket checked in",
      message: `Your ticket ${formatTicketCode(booking.reference)} has been checked in.`,
      href: "/tickets.html",
    });
    await createNotification(repository, {
      userId: staff?.id,
      type: "attendee_checked_in",
      title: "Attendee checked in",
      message: `Ticket ${formatTicketCode(booking.reference)} was checked in.`,
      href: "/checkin.html",
    });
    const event = await repository.getEvent(booking.eventId);
    await createNotification(repository, {
      userId: event?.organizerId,
      type: "attendee_checked_in",
      title: "Attendee checked in",
      message: `A ticket for ${event?.title ?? event?.name ?? "your event"} was checked in.`,
      href: "/organizer.html",
    });
    return { ...booking, ticketCode: formatTicketCode(booking.reference) };
  }

  throw new TypeError("Repository does not support atomic check-in");
}

export const checkInTicket = checkinService;
export const checkInBooking = checkinService;
