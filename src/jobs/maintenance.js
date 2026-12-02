import { clock, getNow } from "../lib/clock.js";
import { DomainError } from "../domain/errors.js";
import { releaseSeats } from "../services/seatService.js";
import { HOLD_TIME_MS } from "../services/bookingService.js";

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
  return cancelled;
}

export const runMaintenanceJob = runMaintenance;
export const maintenanceJob = runMaintenance;
