import test from "node:test";
import assert from "node:assert/strict";
import { calculateRefund } from "../src/domain/refundPolicy.js";
import { createClock } from "../src/lib/clock.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { cancelBookingService } from "../src/services/bookingService.js";
import { joinWaitlistService, acceptOfferService } from "../src/services/waitlistService.js";
import { releaseSeats } from "../src/services/seatService.js";
import { runMaintenanceJob, HOLD_TIME_MS } from "../src/jobs/maintenance.js";

const DAY = 24 * 60 * 60 * 1000;

test("refund boundaries use the better tier", () => {
  const now = new Date("2027-01-01T12:00:00Z");
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 7 * DAY), now }), 1001);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 6 * DAY + 23 * 60 * 60 * 1000), now }), 500);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 2 * DAY), now }), 500);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + DAY + 23 * 60 * 60 * 1000), now }), 0);
  assert.throws(
    () => calculateRefund({ amountCents: 1001, startsAt: now, now }),
    (error) => error.code === "EVENT_STARTED",
  );
});

test("paid cancellation refunds once and a second cancellation does not release twice", async () => {
  const repository = createMemoryRepository();
  const event = await repository.saveEvent({
    id: "event-1",
    title: "Concert",
    date: new Date(Date.now() + 10 * DAY).toISOString(),
    published: true,
    tiers: new Map(),
  });
  const tier = { id: "tier-1", eventId: event.id, name: "General", priceCents: 1001, capacity: 1, available: 0 };
  event.tiers.set(tier.id, tier);
  await repository.saveTier(tier);
  const booking = {
    id: "booking-1",
    reference: "REF1",
    eventId: event.id,
    tierId: tier.id,
    userId: "user-1",
    quantity: 1,
    amountCents: 1001,
    status: "paid",
  };
  await repository.saveBooking(booking);
  let refundCalls = 0;
  const gateway = { refund: async () => { refundCalls += 1; return { success: true }; } };
  const testClock = createClock(new Date());
  const cancelled = await cancelBookingService(repository, "user-1", "REF1", {
    gateway,
    clock: testClock,
  });
  assert.equal(cancelled.status, "refunded");
  assert.equal(cancelled.refundCents, 1001);
  assert.equal(tier.available, 1);
  await assert.rejects(
    cancelBookingService(repository, "user-1", "REF1", { gateway, clock: testClock }),
    (error) => error.code === "ALREADY_CANCELLED",
  );
  assert.equal(refundCalls, 1);
  assert.equal(tier.available, 1);
});

test("waitlist is FIFO, holds seats, expires, and passes to the next person", async () => {
  const repository = createMemoryRepository();
  const event = {
    id: "event-2",
    title: "Show",
    date: new Date(Date.now() + 30 * DAY).toISOString(),
    published: true,
    tiers: new Map(),
  };
  const tier = { id: "tier-2", eventId: event.id, name: "General", priceCents: 500, capacity: 1, available: 0 };
  event.tiers.set(tier.id, tier);
  await repository.saveEvent(event);
  await joinWaitlistService(repository, "A", { eventId: event.id, tierId: tier.id });
  await joinWaitlistService(repository, "B", { eventId: event.id, tierId: tier.id });
  const testClock = createClock("2027-01-01T00:00:00Z");
  const offers = await releaseSeats({
    repository,
    eventId: event.id,
    tierId: tier.id,
    quantity: 1,
    offerMs: 1000,
    activeClock: testClock,
  });
  assert.equal(offers.length, 1);
  assert.equal(offers[0].userId, "A");
  assert.equal(tier.available, 0);
  testClock.setNow("2027-01-01T00:00:02Z");
  await assert.rejects(
    acceptOfferService(repository, "A", offers[0].id, testClock),
    (error) => error.code === "OFFER_EXPIRED",
  );
  const next = [...repository.domainStore.waitlistOffers.values()]
    .find((offer) => offer.status === "offered");
  assert.equal(next.userId, "B");
  assert.equal(tier.available, 0);
});

test("maintenance expires an unpaid hold once and releases its seat", async () => {
  const repository = createMemoryRepository();
  const event = {
    id: "event-3",
    title: "Talk",
    published: true,
    tiers: new Map(),
  };
  const tier = { id: "tier-3", eventId: event.id, name: "General", priceCents: 500, capacity: 1, available: 0 };
  event.tiers.set(tier.id, tier);
  await repository.saveEvent(event);
  const booking = {
    id: "booking-3",
    reference: "REF3",
    eventId: event.id,
    tierId: tier.id,
    userId: "user-3",
    quantity: 1,
    amountCents: 500,
    status: "pending",
    createdAt: "2027-01-01T00:00:00Z",
  };
  await repository.saveBooking(booking);
  const testClock = createClock("2027-01-01T00:16:00Z");
  const cancelled = await runMaintenanceJob(repository, {
    activeClock: testClock,
    holdTimeMs: 15 * 60 * 1000,
  });
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].status, "cancelled");
  assert.equal(tier.available, 1);
});
