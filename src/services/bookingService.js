import {
  bookTickets,
  createBookingDraft,
} from "../domain/inventory.js";
import { assertTransition } from "../domain/bookingStateMachine.js";
import { DomainError } from "../domain/errors.js";
import { calculateRefund } from "../domain/refundPolicy.js";
import { createMockPaymentGateway } from "../lib/mockPaymentGateway.js";
import { clock } from "../lib/clock.js";
import { releaseSeats } from "./seatService.js";
import { formatTicketCode, signTicketToken } from "../lib/ticketToken.js";
import { createNotification } from "./notificationService.js";

export const HOLD_TIME_MS = 15 * 60 * 1000;

function requireUser(userId) {
  if (typeof userId !== "string" || userId.trim() === "") {
    throw new DomainError("UNAUTHENTICATED", "A valid bearer token is required");
  }
  return userId.trim();
}

async function ownedBooking(repository, userId, reference) {
  const owner = requireUser(userId);
  const booking = await repository.getBooking(reference);
  if (!booking || booking.userId !== owner) {
    throw new DomainError("NOT_FOUND", "Booking not found");
  }
  return booking;
}

export async function createBookingService(repository, userId, details) {
  const owner = requireUser(userId);
  const event = await repository.getEvent(details?.eventId);
  if (!event)
    throw new DomainError("NOT_FOUND", `Event not found: ${details?.eventId}`);
  if (!event.published)
    throw new DomainError("INVALID_STATE", "Event is not published");
  const bookingDetails = {
    ...details,
    customerName: owner,
  };
  const booking = repository.atomicReservations
    ? createBookingDraft(repository.domainStore, bookingDetails)
    : bookTickets(repository.domainStore, bookingDetails);
  booking.userId = owner;
  booking.amountCents = booking.priceCents;
  booking.status = "pending";
  booking.createdAt = new Date(clock.now()).toISOString();
  booking.expiresAt = new Date(
    new Date(booking.createdAt).getTime() + HOLD_TIME_MS,
  ).toISOString();
  delete booking.customerName;
  await repository.saveBooking(booking);
  await createNotification(repository, {
    userId: owner,
    type: "booking_pending",
    title: "Booking created",
    message: "Your tickets are held for 15 minutes while you complete payment.",
    href: "/tickets.html",
  });
  await createNotification(repository, {
    userId: event.organizerId,
    type: "booking_created",
    title: "New booking",
    message: `A new booking was placed for ${event.title ?? event.name}.`,
    href: "/organizer.html",
  });
  return booking;
}

export async function payBookingService(
  repository,
  gateway,
  userId,
  reference,
  paymentRequest,
) {
  const owner = requireUser(userId);
  const booking = await ownedBooking(repository, owner, reference);
  if (booking.status === "cancelled" || booking.status === "refunded") {
    throw new DomainError("BOOKING_EXPIRED", "The booking has expired");
  }
  if (booking.status === "pending") {
    const expiresAt = booking.expiresAt ?? new Date(
      new Date(booking.createdAt).getTime() + HOLD_TIME_MS,
    ).toISOString();
    if (new Date(expiresAt).getTime() <= clock.now().getTime()) {
      await cancelBookingService(repository, owner, reference);
      throw new DomainError("BOOKING_EXPIRED", "The payment hold expired and the booking was cancelled");
    }
  }
  assertTransition(booking.status, "paid");
  const result = await gateway.charge({
    amountCents: booking.amountCents,
    shouldDecline: paymentRequest?.decline === true,
  });
  if (!result.success)
    throw new DomainError("PAYMENT_DECLINED", "Payment was declined");
  booking.status = "paid";
  await repository.saveBooking(booking);
  await createNotification(repository, {
    userId: owner,
    type: "payment_confirmed",
    title: "Payment confirmed",
    message: `Payment for booking ${booking.reference} was successful.`,
    href: "/tickets.html",
  });
  const event = await repository.getEvent(booking.eventId);
  await createNotification(repository, {
    userId: event?.organizerId,
    type: "booking_paid",
    title: "Booking paid",
    message: `A booking for ${event?.title ?? event?.name ?? "your event"} has been paid.`,
    href: "/organizer.html",
  });
  return booking;
}

export async function cancelBookingService(
  repository,
  userId,
  reference,
  options = {},
) {
  const owner = requireUser(userId);
  const booking = await ownedBooking(repository, owner, reference);
  if (["cancelled", "refunded", "CANCELLED"].includes(booking.status)) {
    throw new DomainError("ALREADY_CANCELLED", "Booking has already been cancelled");
  }
  const quantity = options.quantity ?? booking.quantity;
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > booking.quantity) {
    throw new DomainError(
      "VALIDATION",
      `Choose a whole number between 1 and ${booking.quantity} tickets to cancel`,
    );
  }
  const cancelledAmountCents = Math.round(
    booking.amountCents * quantity / booking.quantity,
  );
  const remainingAmountCents = booking.amountCents - cancelledAmountCents;

  const gateway = options.gateway ?? createMockPaymentGateway();
  const activeClock = options.clock ?? clock;
  const now = options.clock
    ? activeClock.now()
    : await repository.getCurrentTime?.() ?? activeClock.now();
  let finalStatus;
  let refundCents;

  if (booking.status === "paid") {
    const event = await repository.getEvent(booking.eventId);
    const startsAt = event?.date;
    refundCents = calculateRefund({
      amountCents: cancelledAmountCents,
      startsAt,
      now,
    });
    finalStatus = refundCents > 0 ? "refunded" : "cancelled";
    assertTransition("paid", finalStatus);
    if (refundCents > 0) {
      await gateway.refund({ amountCents: refundCents, bookingReference: reference });
    }
  } else {
    assertTransition(booking.status, "cancelled");
    finalStatus = "cancelled";
  }

  if (typeof repository.cancelBookingQuantity === "function") {
    const updated = await repository.cancelBookingQuantity(reference, quantity, {
      expectedStatus: booking.status,
      finalStatus,
      remainingAmountCents,
    });
    if (!updated) {
      throw new DomainError("ALREADY_CANCELLED", "Booking has already changed");
    }
  } else if (quantity === booking.quantity) {
    const changed = await repository.compareAndSetBookingStatus(
      reference,
      [booking.status],
      finalStatus,
    );
    if (!changed) throw new DomainError("ALREADY_CANCELLED", "Booking has already changed");
    booking.status = finalStatus;
  } else {
    booking.quantity -= quantity;
    booking.amountCents = remainingAmountCents;
    booking.priceCents = remainingAmountCents;
    await repository.saveBooking(booking);
  }
  const remainingQuantity = booking.status === finalStatus
    ? 0
    : booking.quantity;
  booking.cancelledQuantity = quantity;
  if (refundCents !== undefined) booking.refundCents = refundCents;
  await createNotification(repository, {
    userId: owner,
    type: refundCents > 0 ? "booking_refunded" : "booking_cancelled",
    title: remainingQuantity > 0 ? "Booking partially cancelled" : "Booking cancelled",
    message: `Cancelled ${quantity} ticket${quantity === 1 ? "" : "s"} from booking ${booking.reference}.`,
    href: "/tickets.html",
  });
  const event = await repository.getEvent(booking.eventId);
  await createNotification(repository, {
    userId: event?.organizerId,
    type: "booking_cancelled",
    title: remainingQuantity > 0 ? "Booking partially cancelled" : "Booking cancelled",
    message: `${quantity} ticket${quantity === 1 ? "" : "s"} for ${event?.title ?? event?.name ?? "your event"} ${remainingQuantity > 0 ? "were cancelled" : "was cancelled"}.`,
    href: "/organizer.html",
  });
  await (options.seatService?.releaseSeats ?? releaseSeats)({
    repository,
    eventId: booking.eventId,
    tierId: booking.tierId,
    quantity,
    activeClock,
  });
  return {
    ...booking,
    cancelledQuantity: quantity,
    remainingQuantity,
    ...(refundCents === undefined ? {} : { refundCents }),
  };
}

export async function getBookingService(repository, userId, reference) {
  return ownedBooking(repository, userId, reference);
}

export async function listBookingsService(repository, userId) {
  const owner = requireUser(userId);
  return (await repository.listBookings()).filter((booking) => booking.userId === owner);
}

export async function listAttendeeBookingsService(repository, userId) {
  const bookings = await listBookingsService(repository, userId);
  return Promise.all(bookings.map(async (booking) => {
    const event = await repository.getEvent(booking.eventId);
    const tier = await repository.getTier(booking.eventId, booking.tierId);
    const expiresAt = booking.expiresAt ?? new Date(
      new Date(booking.createdAt).getTime() + HOLD_TIME_MS,
    ).toISOString();
    const paid = ["paid", "checked_in", "CONFIRMED"].includes(booking.status);
    return {
      ...booking,
      eventTitle: event?.title ?? event?.name ?? "Event",
      eventDate: event?.date,
      tierName: tier?.name ?? "Ticket tier",
      ticketToken: paid ? signTicketToken(booking.reference) : null,
      ticketCode: paid ? formatTicketCode(booking.reference) : null,
      expiresAt,
    };
  }));
}

export async function listOrganizerBookingsService(repository, organizerId) {
  const owner = requireUser(organizerId);
  const ownedEvents = new Map(
    (await repository.listEvents())
      .filter((event) => event.organizerId === owner)
      .map((event) => [event.id, event]),
  );
  const bookings = (await repository.listBookings())
    .filter((booking) => ownedEvents.has(booking.eventId));
  const details = await Promise.all(bookings.map(async (booking) => {
    const event = ownedEvents.get(booking.eventId);
    const tier = await repository.getTier(booking.eventId, booking.tierId);
    const attendee = await repository.getUserById(booking.userId);
    return {
      reference: booking.reference,
      eventId: booking.eventId,
      eventTitle: event.title ?? event.name,
      tierId: booking.tierId,
      tierName: tier?.name ?? 'Ticket tier',
      attendeeName: attendee?.name ?? 'Attendee',
      quantity: booking.quantity,
      amountCents: booking.amountCents,
      status: booking.status,
      createdAt: booking.createdAt,
    };
  }));
  return details.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export async function listStaffCheckinsService(repository) {
  const checkedIn = (await repository.listBookings())
    .filter((booking) => booking.status === "checked_in" || booking.checkedInAt);
  return Promise.all(checkedIn.map(async (booking) => {
    const event = await repository.getEvent(booking.eventId);
    const tier = await repository.getTier(booking.eventId, booking.tierId);
    const attendee = await repository.getUserById(booking.userId);
    const staff = booking.checkedInBy
      ? await repository.getUserById(booking.checkedInBy)
      : undefined;
    return {
      reference: booking.reference,
      ticketCode: formatTicketCode(booking.reference),
      eventTitle: event?.title ?? event?.name ?? "Event",
      tierName: tier?.name ?? "Ticket tier",
      attendeeName: attendee?.name ?? "Attendee",
      attendeeEmail: attendee?.email,
      quantity: booking.quantity,
      checkedInAt: booking.checkedInAt,
      checkedInBy: staff?.name ?? "Staff",
    };
  })).then((rows) => rows.sort(
    (left, right) => new Date(right.checkedInAt).getTime() - new Date(left.checkedInAt).getTime(),
  ));
}
