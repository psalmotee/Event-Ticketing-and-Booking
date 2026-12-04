import { clock, getNow } from "../lib/clock.js";
import { DomainError } from "../domain/errors.js";
import { expireAndOffer, releaseSeats } from "../services/seatService.js";
import { HOLD_TIME_MS } from "../services/bookingService.js";
import { createNotification } from "../services/notificationService.js";

export { HOLD_TIME_MS };

export async function runMaintenance(
  repository,
  {
    activeClock = clock,
    holdTimeMs = HOLD_TIME_MS,
  } = {},
) {
  const now = activeClock.now().getTime();
  const cancelled = [];
  for (const booking of await repository.listBookings()) {
    if (booking.status !== "pending") continue;
    const createdAt = new Date(booking.createdAt ?? 0).getTime();
    if (createdAt && now - createdAt >= holdTimeMs) {
      if (repository.compareAndSetBookingStatus) {
        const changed = await repository.compareAndSetBookingStatus(
          booking.reference,
          ["pending"],
          "cancelled",
        );
        if (!changed) continue;
      } else if (booking.status === "pending") {
        booking.status = "cancelled";
      }
      await repository.saveBooking(booking);
      await createNotification(repository, {
        userId: booking.userId,
        type: "booking_expired",
        title: "Payment hold expired",
        message: `Booking ${booking.reference} expired and its seats were released.`,
        href: "/tickets.html",
      });
      const event = await repository.getEvent(booking.eventId);
      await createNotification(repository, {
        userId: event?.organizerId,
        type: "booking_expired",
        title: "Unpaid booking expired",
        message: `An unpaid booking for ${event?.title ?? event?.name ?? "your event"} expired.`,
        href: "/organizer.html",
      });
      await releaseSeats({
        repository,
        eventId: booking.eventId,
        tierId: booking.tierId,
        quantity: booking.quantity,
        activeClock,
      });
      cancelled.push(booking);
    }
  }
  for (const event of await repository.listEvents()) {
    for (const tier of event.tiers.values()) {
      await expireAndOffer({
        repository,
        eventId: event.id,
        tierId: tier.id,
        clock: activeClock,
      });
    }
  }
  return cancelled;
}

export const runMaintenanceJob = runMaintenance;
export const maintenanceJob = runMaintenance;
