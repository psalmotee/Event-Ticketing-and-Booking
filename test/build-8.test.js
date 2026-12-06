import test from "node:test";
import assert from "node:assert/strict";
import { calculateRefund } from "../src/domain/refundPolicy.js";
import { createClock } from "../src/lib/clock.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createSQLiteRepository } from "../src/repositories/sqlite.js";
import {
  cancelBookingService,
  createBookingService,
  payBookingService,
} from "../src/services/bookingService.js";
import {
  cancelWaitlistService,
  joinWaitlistService,
  acceptOfferService,
  listUserWaitlistService,
} from "../src/services/waitlistService.js";
import { DEFAULT_OFFER_MS, releaseSeats } from "../src/services/seatService.js";
import { runMaintenanceJob, HOLD_TIME_MS } from "../src/jobs/maintenance.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DAY = 24 * 60 * 60 * 1000;

test("waitlist offers are held for one hour", () => {
  assert.equal(DEFAULT_OFFER_MS, 60 * 60 * 1000);
});

test("refund boundaries use the better tier", () => {
  const now = new Date("2027-01-01T12:00:00Z");
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 7 * DAY), now }), 1001);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 7 * DAY - 1), now }), 500);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 6 * DAY + 23 * 60 * 60 * 1000), now }), 500);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 2 * DAY), now }), 500);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + 2 * DAY - 1), now }), 0);
  assert.equal(calculateRefund({ amountCents: 1001, startsAt: new Date(now.getTime() + DAY + 23 * 60 * 60 * 1000), now }), 0);
  assert.equal(
    calculateRefund({
      amountCents: 1001,
      startsAt: "2027-01-08 12:00:00",
      now,
    }),
    1001,
  );
  assert.equal(
    calculateRefund({
      amountCents: 1001,
      startsAt: "2027-01-08",
      now: new Date("2027-01-01T00:00:00Z"),
    }),
    1001,
  );
  assert.equal(
    calculateRefund({
      amountCents: 1001,
      startsAt: "2027-01-03T11:59:59",
      now,
    }),
    0,
  );
  assert.equal(
    calculateRefund({
      amountCents: 1001,
      startsAt: new Date(now.getTime() + 1000),
      now,
    }),
    0,
  );
  assert.throws(
    () => calculateRefund({ amountCents: 1001, startsAt: now, now }),
    (error) => error.code === "EVENT_STARTED",
  );
});

test("paid cancellation uses repository time instead of the host clock", async () => {
  const repository = createMemoryRepository();
  const databaseNow = new Date("2027-01-01T12:00:00Z");
  repository.getCurrentTime = () => databaseNow;
  const event = await repository.saveEvent({
    id: "event-database-clock",
    title: "Database clock event",
    date: new Date(databaseNow.getTime() + 6 * DAY + 23 * 60 * 60 * 1000).toISOString(),
    published: true,
    tiers: new Map(),
  });
  const tier = {
    id: "tier-database-clock",
    eventId: event.id,
    name: "General",
    priceCents: 1001,
    capacity: 1,
    available: 0,
  };
  event.tiers.set(tier.id, tier);
  await repository.saveTier(tier);
  await repository.saveBooking({
    id: "booking-database-clock",
    reference: "REF-DATABASE-CLOCK",
    eventId: event.id,
    tierId: tier.id,
    userId: "database-clock-user",
    quantity: 1,
    amountCents: 1001,
    status: "paid",
  });
  let refundedCents;
  const gateway = {
    refund: async ({ amountCents }) => {
      refundedCents = amountCents;
      return { success: true };
    },
  };

  await cancelBookingService(
    repository,
    "database-clock-user",
    "REF-DATABASE-CLOCK",
    { gateway },
  );
  assert.equal(refundedCents, 500);
});

test("cancellation with no refund is allowed before the event and does not issue a zero refund", async () => {
  const repository = createMemoryRepository();
  const now = new Date("2027-01-01T12:00:00Z");
  const testClock = createClock(now);
  const event = await repository.saveEvent({
    id: "event-no-refund",
    title: "No refund event",
    date: new Date(now.getTime() + DAY + 23 * 60 * 60 * 1000).toISOString(),
    published: true,
    tiers: new Map(),
  });
  const tier = {
    id: "tier-no-refund",
    eventId: event.id,
    name: "General",
    priceCents: 1000,
    capacity: 1,
    available: 0,
  };
  event.tiers.set(tier.id, tier);
  await repository.saveTier(tier);
  await repository.saveBooking({
    id: "booking-no-refund",
    reference: "REF-NO-REFUND",
    eventId: event.id,
    tierId: tier.id,
    userId: "no-refund-user",
    quantity: 1,
    amountCents: 1000,
    status: "paid",
  });
  let refundCalls = 0;
  const gateway = {
    refund: async () => {
      refundCalls += 1;
      return { success: true };
    },
  };

  const cancelled = await cancelBookingService(
    repository,
    "no-refund-user",
    "REF-NO-REFUND",
    { gateway, clock: testClock },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.refundCents, 0);
  assert.equal(refundCalls, 0);
  assert.equal(tier.available, 1);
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

test("paid attendees can cancel a chosen quantity and receive a proportional refund", async () => {
  const repository = createMemoryRepository();
  const event = await repository.saveEvent({
    id: "event-partial",
    title: "Concert",
    date: new Date(Date.now() + 10 * DAY).toISOString(),
    published: true,
    tiers: new Map(),
  });
  const tier = {
    id: "tier-partial",
    eventId: event.id,
    name: "General",
    priceCents: 1000,
    capacity: 3,
    available: 0,
  };
  event.tiers.set(tier.id, tier);
  await repository.saveTier(tier);
  await repository.saveBooking({
    id: "booking-partial",
    reference: "REF-PARTIAL",
    eventId: event.id,
    tierId: tier.id,
    userId: "user-partial",
    quantity: 3,
    amountCents: 3000,
    status: "paid",
  });
  const refunds = [];
  const gateway = {
    refund: async (details) => {
      refunds.push(details.amountCents);
      return { success: true };
    },
  };
  const testClock = createClock(new Date());

  const partial = await cancelBookingService(repository, "user-partial", "REF-PARTIAL", {
    quantity: 1,
    gateway,
    clock: testClock,
  });
  assert.equal(partial.status, "paid");
  assert.equal(partial.quantity, 2);
  assert.equal(partial.amountCents, 2000);
  assert.equal(partial.refundCents, 1000);
  assert.equal(partial.remainingQuantity, 2);
  assert.equal(tier.available, 1);

  const full = await cancelBookingService(repository, "user-partial", "REF-PARTIAL", {
    quantity: 2,
    gateway,
    clock: testClock,
  });
  assert.equal(full.status, "refunded");
  assert.equal(full.remainingQuantity, 0);
  assert.deepEqual(refunds, [1000, 2000]);
  assert.equal(tier.available, 3);
});

test("waitlist is FIFO, holds seats, expires, and passes to the next person", async () => {
  const repository = createMemoryRepository();
  const event = {
    id: "event-2",
    title: "Show",
    city: "Lagos",
    venue: "Main Hall",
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
  await runMaintenanceJob(repository, { activeClock: testClock });
  const next = [...repository.domainStore.waitlistOffers.values()]
    .find((offer) => offer.status === "offered");
  assert.equal(next.userId, "B");
  assert.equal(tier.available, 0);
  const rows = await listUserWaitlistService(repository, "B");
  assert.equal(rows[0].status, "offered");
  assert.equal(rows[0].eventTitle, "Show");
  assert.equal(rows[0].eventCity, "Lagos");
  assert.equal(rows[0].eventVenue, "Main Hall");
  assert.equal(rows[0].queuePosition, null);
});

test("declining a waitlist offer releases seats to the next person immediately", async () => {
  const repository = createMemoryRepository();
  const event = {
    id: "event-waitlist-decline",
    title: "Decline offer show",
    city: "Lagos",
    venue: "Main Hall",
    date: new Date(Date.now() + 30 * DAY).toISOString(),
    published: true,
    tiers: new Map(),
  };
  const tier = {
    id: "tier-waitlist-decline",
    eventId: event.id,
    name: "General",
    priceCents: 500,
    capacity: 5,
    available: 0,
  };
  event.tiers.set(tier.id, tier);
  await repository.saveEvent(event);
  const first = await joinWaitlistService(repository, "first-decline-attendee", {
    eventId: event.id,
    tierId: tier.id,
    requestedQuantity: 5,
  });
  await joinWaitlistService(repository, "next-decline-attendee", {
    eventId: event.id,
    tierId: tier.id,
    requestedQuantity: 5,
  });
  const testClock = createClock("2027-01-01T00:00:00Z");
  const [firstOffer] = await releaseSeats({
    repository,
    eventId: event.id,
    tierId: tier.id,
    quantity: 3,
    activeClock: testClock,
  });
  assert.equal(firstOffer.userId, "first-decline-attendee");
  assert.equal(firstOffer.quantity, 3);

  const cancelled = await cancelWaitlistService(
    repository,
    "first-decline-attendee",
    first.id,
    testClock,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(firstOffer.status, "cancelled");
  assert.equal(tier.available, 0);
  const nextOffer = [...repository.domainStore.waitlistOffers.values()]
    .find((offer) => offer.userId === "next-decline-attendee" && offer.status === "offered");
  assert.equal(nextOffer.quantity, 3);
  assert.equal((await listUserWaitlistService(repository, "first-decline-attendee")).length, 0);
  const nextRows = await listUserWaitlistService(repository, "next-decline-attendee");
  assert.equal(nextRows[0].requestedQuantity, 5);
  assert.equal(nextRows[0].offerQuantity, 3);
});

test("waitlist requests accept quantities and offers the available portion", async () => {
  const repository = createMemoryRepository();
  const event = {
    id: "event-waitlist-quantity",
    title: "Multi-ticket show",
    city: "Lagos",
    venue: "Main Hall",
    date: new Date(Date.now() + 30 * DAY).toISOString(),
    published: true,
    tiers: new Map(),
  };
  const tier = {
    id: "tier-waitlist-quantity",
    eventId: event.id,
    name: "General",
    priceCents: 500,
    capacity: 3,
    available: 0,
  };
  event.tiers.set(tier.id, tier);
  await repository.saveEvent(event);
  await repository.saveTier(tier);
  await assert.rejects(
    joinWaitlistService(repository, "invalid-quantity-attendee", {
      eventId: event.id,
      tierId: tier.id,
      quantity: 6,
    }),
    (error) => error.code === "VALIDATION",
  );
  const entry = await joinWaitlistService(repository, "quantity-attendee", {
    eventId: event.id,
    tierId: tier.id,
    quantity: 3,
  });
  await joinWaitlistService(repository, "next-quantity-attendee", {
    eventId: event.id,
    tierId: tier.id,
    quantity: 1,
  });
  assert.equal(entry.quantity, 3);

  const testClock = createClock("2027-01-01T00:00:00Z");
  const offers = await releaseSeats({
    repository,
    eventId: event.id,
    tierId: tier.id,
    quantity: 2,
    activeClock: testClock,
  });
  assert.equal(offers.length, 1);
  assert.equal(offers[0].quantity, 2);
  assert.equal(tier.available, 0);

  const nextOffers = await releaseSeats({
    repository,
    eventId: event.id,
    tierId: tier.id,
    quantity: 1,
    activeClock: testClock,
  });
  assert.equal(nextOffers.length, 1);
  assert.equal(nextOffers[0].userId, "next-quantity-attendee");
  assert.equal(nextOffers[0].quantity, 1);

  const rows = await listUserWaitlistService(repository, "quantity-attendee");
  assert.equal(rows[0].requestedQuantity, 3);
  assert.equal(rows[0].offerQuantity, 2);
  const booking = await acceptOfferService(
    repository,
    "quantity-attendee",
    offers[0].id,
    testClock,
  );
  assert.equal(booking.quantity, 2);
  assert.equal(booking.status, "pending");
});

test("SQLite keeps an offered seat reserved until it is claimed or released", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-waitlist-"));
  const repository = createSQLiteRepository({
    databasePath: join(directory, "test.db"),
  });
  try {
    const event = await repository.saveEvent({
      id: "event-waitlist",
      title: "Waitlist show",
      date: new Date(Date.now() + 30 * DAY).toISOString(),
      published: true,
      tiers: new Map(),
    });
    const tier = {
      id: "tier-waitlist",
      eventId: event.id,
      name: "General",
      priceCents: 500,
      capacity: 1,
      available: 1,
    };
    event.tiers.set(tier.id, tier);
    await repository.saveTier(tier);
    await repository.createUser({
      id: "waitlisted-attendee",
      name: "Waitlisted Attendee",
      email: "waitlisted@example.test",
      passwordHash: "hash",
      role: "attendee",
    });
    await repository.saveBooking({
      id: "booking-waitlist",
      reference: "REF-WAITLIST",
      eventId: event.id,
      tierId: tier.id,
      userId: "first-attendee",
      quantity: 1,
      amountCents: 500,
      status: "pending",
    });
    await joinWaitlistService(repository, "waitlisted-attendee", {
      eventId: event.id,
      tierId: tier.id,
    });
    await cancelBookingService(repository, "first-attendee", "REF-WAITLIST");

    const offer = [...repository.domainStore.waitlistOffers.values()][0];
    assert.equal(offer.userId, "waitlisted-attendee");
    assert.equal(tier.available, 0);
    await assert.rejects(
      repository.saveBooking({
        id: "booking-racer",
        reference: "REF-RACER",
        eventId: event.id,
        tierId: tier.id,
        userId: "other-attendee",
        quantity: 1,
        amountCents: 500,
        status: "pending",
      }),
      (error) => error.code === "SOLD_OUT",
    );

    const claimed = await acceptOfferService(repository, "waitlisted-attendee", offer.id);
    assert.equal(claimed.status, "pending");
    await cancelBookingService(repository, "waitlisted-attendee", claimed.reference);
    assert.equal(tier.available, 1);
  } finally {
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("SQLite partial cancellation updates remaining tickets and releases selected seats", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-partial-cancel-"));
  const repository = createSQLiteRepository({
    databasePath: join(directory, "test.db"),
  });
  try {
    const event = await repository.saveEvent({
      id: "event-sqlite-partial",
      title: "Partial cancellation",
      date: new Date(Date.now() + 10 * DAY).toISOString(),
      published: true,
      tiers: new Map(),
    });
    const tier = {
      id: "tier-sqlite-partial",
      eventId: event.id,
      name: "General",
      priceCents: 500,
      capacity: 3,
      available: 3,
    };
    event.tiers.set(tier.id, tier);
    await repository.saveTier(tier);
    await repository.saveBooking({
      id: "booking-sqlite-partial",
      reference: "REF-SQLITE-PARTIAL",
      eventId: event.id,
      tierId: tier.id,
      userId: "user-sqlite-partial",
      quantity: 3,
      amountCents: 1500,
      status: "paid",
    });

    const cancelled = await cancelBookingService(
      repository,
      "user-sqlite-partial",
      "REF-SQLITE-PARTIAL",
      { quantity: 1 },
    );
    const booking = await repository.getBooking("REF-SQLITE-PARTIAL");
    const tickets = await repository.getTicketsForBooking("REF-SQLITE-PARTIAL");
    const persistedTier = await repository.getTier(event.id, tier.id);
    assert.equal(cancelled.remainingQuantity, 2);
    assert.equal(booking.quantity, 2);
    assert.equal(booking.amountCents, 1000);
    assert.equal(booking.status, "paid");
    assert.equal(persistedTier.available, 1);
    assert.equal(tickets.length, 3);
    assert.equal(tickets.filter(
      (ticket) => ["cancelled", "refunded"].includes(ticket.status),
    ).length, 1);
  } finally {
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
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

test("an expired payment hold is cancelled and releases its seat on payment attempt", async () => {
  const repository = createMemoryRepository();
  const event = {
    id: "event-expired",
    title: "Expired hold",
    published: true,
    tiers: new Map(),
  };
  const tier = {
    id: "tier-expired",
    eventId: event.id,
    name: "General",
    priceCents: 500,
    capacity: 1,
    available: 0,
  };
  event.tiers.set(tier.id, tier);
  await repository.saveEvent(event);
  const booking = {
    id: "booking-expired",
    reference: "REF-EXPIRED",
    eventId: event.id,
    tierId: tier.id,
    userId: "attendee-expired",
    quantity: 1,
    amountCents: 500,
    status: "pending",
    createdAt: new Date(Date.now() - HOLD_TIME_MS - 1).toISOString(),
  };
  await repository.saveBooking(booking);

  await assert.rejects(
    payBookingService(repository, undefined, booking.userId, booking.reference, {}),
    (error) => error.code === "BOOKING_EXPIRED",
  );
  assert.equal(booking.status, "cancelled");
  assert.equal(tier.available, 1);
});

test("SQLite persists the payment expiry and a freshly loaded hold can be paid", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-payment-hold-"));
  const repository = createSQLiteRepository({
    databasePath: join(directory, "test.db"),
  });
  try {
    const event = await repository.saveEvent({
      id: "event-payment-hold",
      title: "Payment hold",
      date: new Date(Date.now() + 30 * DAY).toISOString(),
      published: true,
      tiers: new Map(),
    });
    const tier = {
      id: "tier-payment-hold",
      eventId: event.id,
      name: "General",
      priceCents: 500,
      capacity: 2,
      available: 2,
    };
    event.tiers.set(tier.id, tier);
    await repository.saveTier(tier);
    const booking = await createBookingService(repository, "attendee-payment-hold", {
      eventId: event.id,
      tierId: tier.id,
      quantity: 1,
    });
    const reloaded = await repository.getBooking(booking.reference);
    assert.equal(reloaded.expiresAt, booking.expiresAt);

    const paid = await payBookingService(
      repository,
      { charge: async () => ({ success: true }) },
      "attendee-payment-hold",
      booking.reference,
      {},
    );
    assert.equal(paid.status, "paid");
  } finally {
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("SQLite notifications persist and can only be marked read by their recipient", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-notifications-"));
  const databasePath = join(directory, "test.db");
  const repository = createSQLiteRepository({ databasePath });
  try {
    await repository.createUser({
      id: "notification-user",
      name: "Attendee",
      email: "notifications@example.test",
      passwordHash: "hash",
      role: "attendee",
    });
    await repository.addNotification({
      id: "notification-1",
      userId: "notification-user",
      type: "booking_created",
      title: "Booking created",
      message: "Complete payment.",
      href: "/tickets.html",
      createdAt: new Date().toISOString(),
    });
    assert.equal(await repository.markNotificationRead(
      "somebody-else",
      "notification-1",
      new Date().toISOString(),
    ), false);
    assert.equal(await repository.markNotificationRead(
      "notification-user",
      "notification-1",
      new Date().toISOString(),
    ), true);
  } finally {
    repository.close();
  }
  const reopened = createSQLiteRepository({ databasePath });
  try {
    const notifications = await reopened.listNotifications("notification-user");
    assert.equal(notifications.length, 1);
    assert.ok(notifications[0].readAt);
    assert.equal(notifications[0].title, "Booking created");
  } finally {
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
