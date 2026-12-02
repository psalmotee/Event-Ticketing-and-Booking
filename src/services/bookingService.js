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
  delete booking.customerName;
  await repository.saveBooking(booking);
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
  assertTransition(booking.status, "paid");
  const result = await gateway.charge({
    amountCents: booking.amountCents,
    shouldDecline: paymentRequest?.decline === true,
  });
  if (!result.success)
    throw new DomainError("PAYMENT_DECLINED", "Payment was declined");
  booking.status = "paid";
  await repository.saveBooking(booking);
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

  const gateway = options.gateway ?? createMockPaymentGateway();
  const activeClock = options.clock ?? clock;
  const now = activeClock.now();

  if (booking.status === "paid") {
    assertTransition("paid", "refunded");
    const event = await repository.getEvent(booking.eventId);
    const startsAt = event?.date;
    const refundCents = calculateRefund({
      amountCents: booking.amountCents,
      startsAt,
      now,
    });
    await gateway.refund({ amountCents: refundCents, bookingReference: reference });

    const cas = repository.compareAndSetBookingStatus
      ? await repository.compareAndSetBookingStatus(
          reference,
          ["paid"],
          "refunded",
        )
      : booking.status === "paid"
        ? ((booking.status = "refunded"), true)
        : false;
    if (!cas) throw new DomainError("ALREADY_CANCELLED", "Booking has already been cancelled");
    booking.status = "refunded";
    booking.refundCents = refundCents;
  } else {
    assertTransition(booking.status, "cancelled");
    const cas = repository.compareAndSetBookingStatus
      ? await repository.compareAndSetBookingStatus(
          reference,
          ["pending"],
          "cancelled",
        )
      : booking.status === "pending"
        ? ((booking.status = "cancelled"), true)
        : false;
    if (!cas) throw new DomainError("ALREADY_CANCELLED", "Booking has already been cancelled");
    booking.status = "cancelled";
  }

  await repository.saveBooking(booking);
  await (options.seatService?.releaseSeats ?? releaseSeats)({
    repository,
    eventId: booking.eventId,
    tierId: booking.tierId,
    quantity: booking.quantity,
    activeClock,
  });
  return booking;
}

export async function getBookingService(repository, userId, reference) {
  return ownedBooking(repository, userId, reference);
}

export async function listBookingsService(repository, userId) {
  const owner = requireUser(userId);
  return (await repository.listBookings()).filter((booking) => booking.userId === owner);
}
