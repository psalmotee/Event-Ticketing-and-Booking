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

test("staff accepts the short ticket code displayed on attendee tickets", async () => {
  const repository = createMemoryRepository();
  await repository.saveBooking(paidBooking("A2BCD34XEF"));
  const checkedIn = await checkinService(
    repository,
    formatTicketCode("A2BCD34XEF"),
    { role: "staff" },
  );
  assert.equal(checkedIn.status, "checked_in");
  assert.equal(checkedIn.ticketCode, "A2BCD34XEF");
});

test("check-in rejects cancelled, duplicate and wrong-role requests", async () => {
  const secret = "build-9-checkin-test-secret";
  const memory = createMemoryRepository();
  await memory.saveBooking(paidBooking("TKT-PAID"));

  const duplicateCode = signTicketToken("TKT-PAID", secret, 1_700_000_000);
  const first = await checkinService(memory, duplicateCode, {
    role: "staff",
    secret,
  });
  assert.equal(first.status, "checked_in");
  await assert.rejects(
    checkinService(memory, duplicateCode, { role: "staff", secret }),
    (error) => error instanceof DomainError && error.code === "DUPLICATE",
  );

  await memory.saveBooking(paidBooking("TKT-CANCELLED", "event-1", "cancelled"));
  await assert.rejects(
    checkinService(
      memory,
      signTicketToken("TKT-CANCELLED", secret),
      { role: "staff", secret },
    ),
    (error) => error instanceof DomainError && error.code === "INVALID",
  );

  await assert.rejects(
    checkinService(memory, duplicateCode, { role: "attendee", secret }),
    (error) => error instanceof DomainError && error.code === "FORBIDDEN",
  );
});

test("two simultaneous SQLite check-ins admit exactly once", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-checkin-"));
  const databasePath = join(directory, "test.db");
  const setup = createSQLiteRepository({ databasePath });
  const first = createSQLiteRepository({ databasePath });
  const second = createSQLiteRepository({ databasePath });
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
    const code = signTicketToken("TKT-RACE", secret);

    const outcomes = await Promise.all([
      checkinService(first, code, { role: "staff", secret }),
      checkinService(second, code, { role: "staff", secret }),
    ].map((promise) => promise.then(
      () => ({ admitted: true }),
      (error) => ({ admitted: false, code: error.code }),
    )));
    assert.equal(outcomes.filter((outcome) => outcome.admitted).length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.code === "DUPLICATE").length, 1);
  } finally {
    setup.close();
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
