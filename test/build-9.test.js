import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatTicketCode,
  parseTicketCode,
  signTicketToken,
  verifyTicketToken,
} from "../src/lib/ticketToken.js";
import { checkinService } from "../src/services/checkinService.js";
import { updateTicketAttendeeService } from "../src/services/bookingService.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createSQLiteRepository } from "../src/repositories/sqlite.js";
import { startServer } from "../src/server.js";
import { DomainError } from "../src/domain/errors.js";

process.env.TICKET_SECRET ??= "build-9-ticket-test-secret";

function paidBooking(reference, eventId = "event-1", status = "paid") {
  return {
    id: `booking-${reference}`,
    reference,
    eventId,
    tierId: "tier-1",
    userId: "attendee-1",
    quantity: 1,
    amountCents: 1000,
    status,
  };
}

async function saveEvent(repository, id = "event-1") {
  await repository.saveEvent({
    id,
    title: "Check-in Event",
    city: "Lagos",
    venue: "Hall",
    date: "2027-01-01T10:00:00.000Z",
    published: true,
    tiers: new Map(),
  });
}

test("ticket tokens reject forged codes and contain no personal data", () => {
  const secret = "build-9-ticket-test-secret";
  const token = signTicketToken("TKT-ABC123", secret, 1_700_000_000);
  assert.equal(verifyTicketToken(token, secret)?.reference, "TKT-ABC123");
  assert.equal(verifyTicketToken(`${token}x`, secret), null);
  assert.equal(verifyTicketToken(token, "wrong-secret"), null);
  const payload = JSON.parse(
    Buffer.from(token.split(".")[0], "base64url").toString("utf8"),
  );
  assert.deepEqual(Object.keys(payload).sort(), ["iat", "reference"]);
  const shortCode = formatTicketCode("A2BCD34XEF");
  assert.equal(shortCode, "A2BCD34XEF");
  assert.equal(parseTicketCode(shortCode), "A2BCD34XEF");
  assert.equal(parseTicketCode("A2BCD34XE!"), null);
});

test("staff accepts an individual ticket code and records check-in details", async () => {
  const repository = createMemoryRepository();
  const booking = paidBooking("A2BCD34XEF");
  await saveEvent(repository, booking.eventId);
  await repository.saveBooking(booking);
  const [ticket] = await repository.getTicketsForBooking(booking.reference);
  const checkedIn = await checkinService(repository, ticket.code, {
    role: "staff",
    eventId: booking.eventId,
    now: "2026-12-05T12:00:00.000Z",
  });
  assert.equal(checkedIn.status, "checked_in");
  assert.equal(checkedIn.ticketId, ticket.id);
  assert.equal(checkedIn.ticketCode, formatTicketCode(ticket.code));
  assert.equal(checkedIn.ticketStatus, "paid");
  assert.equal(checkedIn.checkInStatus, "checked_in");
  assert.equal(checkedIn.checkedInAt, "2026-12-05T12:00:00.000Z");
  assert.equal((await repository.getTicketsForBooking(booking.reference))[0].checkedInAt,
    "2026-12-05T12:00:00.000Z");
});

test("check-in rejects cancelled, duplicate and wrong-role requests", async () => {
  const secret = "build-9-checkin-test-secret";
  const memory = createMemoryRepository();
  const paid = paidBooking("TKT-PAID");
  await saveEvent(memory, paid.eventId);
  await saveEvent(memory, "another-event");
  await memory.saveBooking(paid);
  const [paidTicket] = await memory.getTicketsForBooking(paid.reference);

  const duplicateCode = signTicketToken(paidTicket.code, secret, 1_700_000_000);
  const first = await checkinService(memory, duplicateCode, {
    role: "staff",
    secret,
    eventId: paid.eventId,
  });
  assert.equal(first.status, "checked_in");
  await assert.rejects(
    checkinService(memory, duplicateCode, {
      role: "staff",
      secret,
      eventId: paid.eventId,
    }),
    (error) => error instanceof DomainError && error.code === "DUPLICATE",
  );
  await assert.rejects(
    checkinService(memory, duplicateCode, { role: "staff", secret }),
    (error) => error instanceof DomainError && error.code === "VALIDATION",
  );
  await assert.rejects(
    checkinService(memory, duplicateCode, {
      role: "staff",
      secret,
      eventId: "another-event",
    }),
    (error) => error instanceof DomainError && error.code === "INVALID",
  );

  const cancelled = paidBooking("TKT-CANCELLED", "event-1", "cancelled");
  await memory.saveBooking(cancelled);
  const [cancelledTicket] = await memory.getTicketsForBooking(cancelled.reference);
  await assert.rejects(
    checkinService(
      memory,
      signTicketToken(cancelledTicket.code, secret),
      { role: "staff", secret, eventId: cancelled.eventId },
    ),
    (error) => error instanceof DomainError && error.code === "INVALID",
  );
  const pending = paidBooking("TKT-PENDING", "event-1", "pending");
  await memory.saveBooking(pending);
  const [pendingTicket] = await memory.getTicketsForBooking(pending.reference);
  await assert.rejects(
    checkinService(memory, pendingTicket.code, {
      role: "staff",
      secret,
      eventId: pending.eventId,
    }),
    (error) => error instanceof DomainError && error.code === "INVALID",
  );

  await assert.rejects(
    checkinService(memory, duplicateCode, {
      role: "attendee",
      secret,
      eventId: paid.eventId,
    }),
    (error) => error instanceof DomainError && error.code === "FORBIDDEN",
  );
});

test("partial check-in marks only the presented tickets", async () => {
  const repository = createMemoryRepository();
  const booking = { ...paidBooking("TKT-PARTIAL"), quantity: 5 };
  await saveEvent(repository, booking.eventId);
  await repository.saveBooking(booking);
  const tickets = await repository.getTicketsForBooking(booking.reference);
  for (const ticket of tickets.slice(0, 2)) {
    await checkinService(repository, ticket.code, {
      role: "staff",
      eventId: booking.eventId,
    });
  }
  const updatedTickets = await repository.getTicketsForBooking(booking.reference);
  assert.deepEqual(
    updatedTickets.map((ticket) => Boolean(ticket.checkedInAt)),
    [true, true, false, false, false],
  );
  assert.equal((await repository.getBooking(booking.reference)).status, "paid");
});

test("attendee details can be reassigned with history until check-in", async () => {
  const repository = createMemoryRepository();
  await saveEvent(repository);
  const paid = paidBooking("TKT-ASSIGN");
  const pending = paidBooking("TKT-PENDING-ASSIGN", "event-1", "pending");
  const cancelled = paidBooking("TKT-CANCELLED-ASSIGN", "event-1", "cancelled");
  const refunded = paidBooking("TKT-REFUNDED-ASSIGN", "event-1", "refunded");
  for (const booking of [paid, pending, cancelled, refunded]) {
    await repository.saveBooking(booking);
  }
  const [paidTicket] = await repository.getTicketsForBooking(paid.reference);
  const firstAssignment = await updateTicketAttendeeService(
    repository,
    paid.userId,
    paid.reference,
    paidTicket.id,
    {
      attendeeName: "John Example",
      attendeeEmail: "john@example.test",
      attendeePhone: "+1 555 010 1000",
    },
  );
  const reassignment = await updateTicketAttendeeService(
    repository,
    paid.userId,
    paid.reference,
    paidTicket.id,
    {
      attendeeName: "Peter Example",
      attendeeEmail: "peter@example.test",
      attendeePhone: "+1 555 010 2000",
    },
  );
  assert.equal(firstAssignment.attendeeHistory.length, 1);
  assert.equal(reassignment.attendeeHistory.length, 2);
  assert.equal(reassignment.attendeeHistory[1].previousName, "John Example");
  assert.equal(reassignment.attendeeHistory[1].newName, "Peter Example");
  assert.equal(reassignment.attendeeHistory[1].changedByUserId, paid.userId);
  const [pendingTicket] = await repository.getTicketsForBooking(pending.reference);
  const pendingUpdate = await updateTicketAttendeeService(
    repository,
    pending.userId,
    pending.reference,
    pendingTicket.id,
    { attendeeName: "Pending attendee" },
  );
  assert.equal(pendingUpdate.attendeeName, "Pending attendee");
  assert.equal((await repository.getTicketAttendeeHistory(pendingTicket.id)).length, 1);

  await repository.checkInTicket(paidTicket.id, "2026-12-05T12:00:00.000Z");
  await assert.rejects(
    updateTicketAttendeeService(
      repository,
      paid.userId,
      paid.reference,
      paidTicket.id,
      { attendeeName: "Too late" },
    ),
    (error) => error instanceof DomainError && error.code === "INVALID_STATE",
  );
  for (const booking of [cancelled, refunded]) {
    const [ticket] = await repository.getTicketsForBooking(booking.reference);
    await assert.rejects(
      updateTicketAttendeeService(
        repository,
        booking.userId,
        booking.reference,
        ticket.id,
        { attendeeName: "Not eligible" },
      ),
      (error) => error instanceof DomainError && error.code === "INVALID_STATE",
    );
  }
});

test("SQLite persists attendee change history and blocks reassignment after check-in", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-attendee-history-"));
  const databasePath = join(directory, "test.db");
  let repository = createSQLiteRepository({ databasePath });
  try {
    await saveEvent(repository);
    await repository.saveTier({
      id: "tier-1",
      eventId: "event-1",
      name: "General",
      priceCents: 1000,
      capacity: 10,
      available: 10,
    });
    const booking = paidBooking("TKT-SQLITE-ATTENDEE");
    await repository.saveBooking(booking);
    const [ticket] = await repository.getTicketsForBooking(booking.reference);
    await updateTicketAttendeeService(
      repository,
      booking.userId,
      booking.reference,
      ticket.id,
      { attendeeName: "Ada Lovelace", attendeeEmail: "ada@example.test" },
    );
    repository.close();

    repository = createSQLiteRepository({ databasePath });
    const persistedTicket = await repository.getTicketById(ticket.id);
    const history = await repository.getTicketAttendeeHistory(ticket.id);
    assert.equal(persistedTicket.attendeeName, "Ada Lovelace");
    assert.equal(persistedTicket.attendeeEmail, "ada@example.test");
    assert.equal(history.length, 1);
    assert.equal(history[0].newEmail, "ada@example.test");
    assert.equal(history[0].changedByUserId, booking.userId);
    await repository.checkInTicket(ticket.id, "2026-12-05T12:00:00.000Z");
    await assert.rejects(
      updateTicketAttendeeService(
        repository,
        booking.userId,
        booking.reference,
        ticket.id,
        { attendeeName: "Too late" },
      ),
      (error) => error instanceof DomainError && error.code === "INVALID_STATE",
    );
    assert.equal((await repository.getTicketById(ticket.id)).attendeeName, "Ada Lovelace");
  } finally {
    repository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("two simultaneous SQLite check-ins admit exactly once", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-checkin-"));
  const databasePath = join(directory, "test.db");
  const setup = createSQLiteRepository({ databasePath });
  let first;
  let second;
  const secret = "build-9-simultaneous-secret";
  try {
    await setup.saveEvent({
      id: "event-1",
      title: "Check-in Event",
      published: true,
      tiers: new Map(),
    });
    await setup.saveTier({
      id: "tier-1",
      eventId: "event-1",
      name: "General",
      priceCents: 1000,
      capacity: 10,
      available: 10,
    });
    await setup.saveBooking(paidBooking("TKT-RACE"));
    first = createSQLiteRepository({ databasePath });
    second = createSQLiteRepository({ databasePath });
    const [ticket] = await setup.getTicketsForBooking("TKT-RACE");
    const code = signTicketToken(ticket.code, secret);

    const outcomes = await Promise.all([
      checkinService(first, code, { role: "staff", secret, eventId: "event-1" }),
      checkinService(second, code, { role: "staff", secret, eventId: "event-1" }),
    ].map((promise) => promise.then(
      () => ({ admitted: true }),
      (error) => ({ admitted: false, code: error.code }),
    )));
    assert.equal(outcomes.filter((outcome) => outcome.admitted).length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.code === "DUPLICATE").length, 1);
  } finally {
    setup.close();
    first?.close();
    second?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
