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
  if (typeof options.eventId !== "string" || options.eventId.trim() === "") {
    throw new DomainError("VALIDATION", "Select an event before checking in a ticket");
  }
  const eventId = options.eventId.trim();
  const selectedEvent = await repository.getEvent(eventId);
  if (!selectedEvent) {
    throw new DomainError("INVALID", "Selected event was not found");
  }

  const payload = verifyTicketToken(code, options.secret);
  const ticketCode = payload?.reference ?? parseTicketCode(code);
  const ticket = payload?.ticketId
    ? await repository.getTicketById(payload.ticketId)
    : ticketCode && typeof repository.getTicketByCode === "function"
      ? await repository.getTicketByCode(ticketCode)
      : undefined;

  if (!ticket) {
    throw new DomainError("INVALID", "Ticket code is invalid");
  }

  const booking = await repository.getBooking(ticket.bookingReference);
  if (!booking) throw new DomainError("INVALID", "Ticket code is invalid");
  if (booking.eventId !== eventId) {
    throw new DomainError("INVALID", "Ticket code is for a different event");
  }
  if (ticket.status !== "paid"
    || !["paid", "checked_in", "CONFIRMED"].includes(booking.status)) {
    throw new DomainError(
      "INVALID",
      "Ticket is not paid or has been cancelled",
    );
  }
  if (ticket.checkedInAt) {
    throw new DomainError(
      "DUPLICATE",
      "This ticket has already been checked in",
      { checkedInAt: ticket.checkedInAt },
    );
  }

  const checkedInAt = options.now
    ? new Date(options.now).toISOString()
    : new Date().toISOString();
  const result = await repository.checkInTicket(ticket.id, checkedInAt, staff?.id);
  if (!result.checkedIn) {
    throw new DomainError(
      result.checkedInAt ? "DUPLICATE" : "INVALID",
      result.checkedInAt
        ? "This ticket has already been checked in"
        : "Ticket is not paid or has been cancelled",
      result.checkedInAt ? { checkedInAt: result.checkedInAt } : undefined,
    );
  }

  const updatedBooking = await repository.getBooking(ticket.bookingReference) ?? booking;
  const event = selectedEvent;
  const tier = await repository.getTier(booking.eventId, booking.tierId);
  const attendee = await repository.getUserById(booking.userId);
  const formattedCode = formatTicketCode(ticket.code);
  await createNotification(repository, {
    userId: booking.userId,
    type: "ticket_checked_in",
    title: "Ticket checked in",
    message: `Your ticket ${formattedCode} has been checked in.`,
    href: "/tickets.html",
  });
  await createNotification(repository, {
    userId: staff?.id,
    type: "attendee_checked_in",
    title: "Attendee checked in",
    message: `Ticket ${formattedCode} was checked in.`,
    href: "/checkin.html",
  });
  await createNotification(repository, {
    userId: event?.organizerId,
    type: "attendee_checked_in",
    title: "Attendee checked in",
    message: `A ticket for ${event?.title ?? event?.name ?? "your event"} was checked in.`,
    href: "/organizer.html",
  });
  return {
    ...updatedBooking,
    ticketId: ticket.id,
    ticketCode: formattedCode,
    ticketStatus: ticket.status,
    checkInStatus: "checked_in",
    checkedInAt: result.checkedInAt,
    checkedInBy: staff?.id,
    eventTitle: event?.title ?? event?.name ?? "Event",
    eventDate: event?.date,
    eventVenue: event?.venue ?? event?.city,
    tierName: tier?.name ?? "Ticket tier",
    attendeeName: ticket.attendeeName ?? attendee?.name ?? undefined,
  };
}

export const checkInTicket = checkinService;
export const checkInBooking = checkinService;
