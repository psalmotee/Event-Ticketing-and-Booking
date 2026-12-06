import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTursoRepository, TursoRepository } from "../src/repositories/turso.js";
import { createConfiguredRepository } from "../src/repositories/factory.js";
import {
  createSQLiteRepository,
  SQLiteRepository,
} from "../src/repositories/sqlite.js";
import {
  addTierService,
  createEventService,
  publishEventService,
} from "../src/services/eventService.js";
import {
  cancelBookingService,
  createBookingService,
  payBookingService,
  updateTicketAttendeeService,
} from "../src/services/bookingService.js";
import {
  acceptOfferService,
  cancelWaitlistService,
  joinWaitlistService,
  listUserWaitlistService,
} from "../src/services/waitlistService.js";
import { checkinService } from "../src/services/checkinService.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";
import { signTicketToken } from "../src/lib/ticketToken.js";
import { startServer } from "../src/server.js";

function removeTempDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    // @libsql/client's native Windows driver may retain file handles until process exit.
    if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;
  }
}

function makeTempDbUrl(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = join(directory, "turso-test.db");
  return {
    directory,
    url: pathToFileURL(dbPath).href,
  };
}

function httpGetJson(port, path) {
  return new Promise((resolve, reject) => {
    const req = request({ port, path, method: "GET" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        resolve({ status: res.statusCode, body: JSON.parse(body) });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

test("TursoRepository persists users, events, tiers, bookings, check-ins and notifications across restarts", async () => {
  const { directory, url } = makeTempDbUrl("event-ticketing-turso-");
  const repo = await createTursoRepository({ url });
  try {
    const now = await repo.getCurrentTime();
    assert.ok(now instanceof Date && !Number.isNaN(now.getTime()));

    await repo.createUser({
      id: "org-1",
      name: "Organizer One",
      email: "org1@example.test",
      passwordHash: "hash-1",
      role: "organizer",
    });
    await assert.rejects(
      repo.createUser({
        id: "org-2",
        name: "Duplicate",
        email: "org1@example.test",
        passwordHash: "hash-2",
        role: "organizer",
      }),
      (error) => error.code === "EMAIL_TAKEN",
    );
    const loadedUser = await repo.getUserByEmail("org1@example.test");
    assert.equal(loadedUser?.id, "org-1");
    assert.equal((await repo.getUserById("org-1"))?.role, "organizer");

    const event = await createEventService(repo, {
      title: "Turso Persistence Conf",
      city: "Lagos",
      venue: "Main Hall",
      date: "2027-08-20",
      organizerId: "org-1",
    });
    const tier = await addTierService(repo, event.id, {
      name: "VIP",
      priceCents: 5000,
      capacity: 3,
    });
    await publishEventService(repo, event.id);

    const booking = await createBookingService(repo, "buyer-1", {
      eventId: event.id,
      tierId: tier.id,
      quantity: 2,
    });
    await payBookingService(
      repo,
      createMockPaymentGateway(),
      "buyer-1",
      booking.reference,
    );

    await repo.addNotification({
      id: "notif-1",
      userId: "org-1",
      type: "booking",
      title: "New booking",
      message: "2 tickets sold",
      href: "/organizer.html",
      createdAt: "2027-01-01T00:00:00.000Z",
    });
    assert.equal(
      await repo.markNotificationRead("org-1", "notif-1", "2027-01-01T01:00:00.000Z"),
      true,
    );
    repo.close();

    // Reopen a fresh TursoRepository instance (simulates cold start after sleep)
    const reopened = await createTursoRepository({ url });
    try {
      const persistedEvent = await reopened.getEvent(event.id);
      assert.equal(persistedEvent?.title, "Turso Persistence Conf");
      assert.equal(persistedEvent?.published, true);
      assert.equal((await reopened.getTier(event.id, tier.id))?.available, 1);

      const persistedBooking = await reopened.getBooking(booking.reference);
      assert.equal(persistedBooking?.status, "paid");
      assert.equal(persistedBooking?.quantity, 2);
      const persistedTickets = await reopened.getTicketsForBooking(booking.reference);
      assert.equal(persistedTickets.length, 2);
      const shareToken = await reopened.getOrCreateTicketShareToken(
        persistedTickets[0].id,
        booking.reference,
        "S".repeat(43),
      );
      const afterShareRestart = await createTursoRepository({ url });
      try {
        const sharedTicket = await afterShareRestart.getTicketByShareToken(shareToken);
        assert.equal(sharedTicket?.code, persistedTickets[0].code);
        assert.equal(sharedTicket?.eventTitle, "Turso Persistence Conf");
        const reassigned = await updateTicketAttendeeService(
          afterShareRestart,
          "buyer-1",
          booking.reference,
          persistedTickets[0].id,
          {
            attendeeName: "Ada Lovelace",
            attendeeEmail: "ada@example.test",
            attendeePhone: "+1 555 010 1000",
          },
        );
        assert.equal(reassigned.attendeeName, "Ada Lovelace");
        assert.equal(reassigned.attendeeEmail, "ada@example.test");
      } finally {
        afterShareRestart.close();
      }
      const afterAttendeeRestart = await createTursoRepository({ url });
      try {
        const history = await afterAttendeeRestart.getTicketAttendeeHistory(
          persistedTickets[0].id,
        );
        const updatedTicket = await afterAttendeeRestart.getTicketById(
          persistedTickets[0].id,
        );
        assert.equal(updatedTicket?.attendeePhone, "+1 555 010 1000");
        assert.equal(history.length, 1);
        assert.equal(history[0].newName, "Ada Lovelace");
      } finally {
        afterAttendeeRestart.close();
      }

      const secret = "turso-checkin-secret";
      const token = signTicketToken(persistedTickets[0].code, secret);
      const checkedIn = await checkinService(reopened, token, {
        role: "staff",
        secret,
        eventId: booking.eventId,
      });
      assert.equal(checkedIn.checkInStatus, "checked_in");
      assert.equal(checkedIn.ticketId, persistedTickets[0].id);
      const checkedInTickets = await reopened.getTicketsForBooking(booking.reference);
      assert.equal(checkedInTickets.length, 2);
      assert.equal(checkedInTickets.filter((ticket) => ticket.checkedInAt).length, 1);
      const otherTicket = checkedInTickets.find((ticket) => !ticket.checkedInAt);
      assert.ok(otherTicket);
      await checkinService(reopened, otherTicket.code, {
        role: "staff",
        secret,
        eventId: booking.eventId,
      });
      assert.equal(
        (await reopened.getTicketsForBooking(booking.reference))
          .filter((ticket) => ticket.checkedInAt).length,
        2,
      );
      assert.equal((await reopened.getBooking(booking.reference)).status, "checked_in");
      await assert.rejects(
        checkinService(reopened, token, {
          role: "staff",
          secret,
          eventId: booking.eventId,
        }),
        (error) => error.code === "DUPLICATE",
      );

      const notifications = await reopened.listNotifications("org-1");
      assert.equal(notifications.length, 1);
      assert.equal(notifications[0].readAt, "2027-01-01T01:00:00.000Z");
    } finally {
      reopened.close();
    }
  } finally {
    removeTempDir(directory);
  }
});

test("TursoRepository prevents overselling under concurrent bookings and restores seats on cancel", async () => {
  const { directory, url } = makeTempDbUrl("event-ticketing-turso-race-");
  const repo = await createTursoRepository({ url });
  try {
    const event = await createEventService(repo, {
      title: "Last Seat Concert",
      city: "Lagos",
      venue: "Arena",
      date: "2027-09-10",
    });
    const tier = await addTierService(repo, event.id, {
      name: "Regular",
      priceCents: 1500,
      capacity: 1,
    });
    await publishEventService(repo, event.id);

    const results = await Promise.all(
      Array.from({ length: 5 }, async (_, index) => {
        try {
          const booking = await createBookingService(repo, `user-${index}`, {
            eventId: event.id,
            tierId: tier.id,
            quantity: 1,
          });
          return { ok: true, reference: booking.reference };
        } catch (error) {
          if (error.code === "SOLD_OUT") return { ok: false, code: error.code };
          throw error;
        }
      }),
    );

    const winners = results.filter((r) => r.ok);
    assert.equal(winners.length, 1);
    assert.equal(results.filter((r) => r.code === "SOLD_OUT").length, 4);
    assert.equal((await repo.getTier(event.id, tier.id))?.available, 0);

    const [winner] = await repo.listBookings();
    await cancelBookingService(repo, winner.userId, winner.reference);
    assert.equal((await repo.getTier(event.id, tier.id))?.available, 1);
  } finally {
    repo.close();
    removeTempDir(directory);
  }
});

test("createConfiguredRepository and startServer select Turso when TURSO_DATABASE_URL is set", async () => {
  const { directory, url } = makeTempDbUrl("event-ticketing-turso-server-");
  const localDir = mkdtempSync(join(tmpdir(), "event-ticketing-local-factory-"));
  try {
    const localRepo = await createConfiguredRepository({
      environment: {},
      databasePath: join(localDir, "local.db"),
    });
    assert.ok(localRepo instanceof SQLiteRepository);
    localRepo.close();

    const tursoRepo = await createConfiguredRepository({
      environment: { TURSO_DATABASE_URL: url },
    });
    assert.ok(tursoRepo instanceof TursoRepository);
    const event = await createEventService(tursoRepo, {
      title: "Seeded Over Turso",
      city: "Abuja",
      venue: "Civic Center",
      date: "2027-10-01",
    });
    await addTierService(tursoRepo, event.id, {
      name: "Standard",
      priceCents: 2000,
      capacity: 10,
    });
    await publishEventService(tursoRepo, event.id);
    tursoRepo.close();

    const server = startServer({
      port: 0,
      environment: { TURSO_DATABASE_URL: url },
    });
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const response = await httpGetJson(server.address().port, "/api/events");
      assert.equal(response.status, 200);
      assert.equal(response.body.length, 1);
      assert.equal(response.body[0].title, "Seeded Over Turso");
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  } finally {
    removeTempDir(directory);
    removeTempDir(localDir);
  }
});

test("TursoRepository persists waitlist entries, FIFO order, and offers across restarts", async () => {
  const { directory, url } = makeTempDbUrl("event-ticketing-turso-waitlist-");
  try {
    const repo = await createTursoRepository({ url });
    const event = await createEventService(repo, {
      title: "Waitlist Sleep Test",
      city: "Lagos",
      venue: "Arena",
      date: "2027-11-01",
    });
    const tier = await addTierService(repo, event.id, {
      name: "General",
      priceCents: 2500,
      capacity: 1,
    });
    await publishEventService(repo, event.id);
    const initial = await createBookingService(repo, "holder-1", {
      eventId: event.id,
      tierId: tier.id,
      quantity: 1,
    });
    const firstEntry = await joinWaitlistService(repo, "wait-a", {
      eventId: event.id,
      tierId: tier.id,
      requestedQuantity: 2,
    });
    await joinWaitlistService(repo, "wait-b", {
      eventId: event.id,
      tierId: tier.id,
      requestedQuantity: 1,
    });
    repo.close();

    // Restart 1: verify FIFO queue survived sleep before any seat is released
    const afterSleep1 = await createTursoRepository({ url });
    const queueA = await listUserWaitlistService(afterSleep1, "wait-a");
    const queueB = await listUserWaitlistService(afterSleep1, "wait-b");
    assert.equal(queueA[0].queuePosition, 1);
    assert.equal(queueA[0].requestedQuantity, 2);
    assert.equal(queueB[0].queuePosition, 2);

    // Release seat while awake -> creates persisted offer for wait-a
    await cancelBookingService(afterSleep1, "holder-1", initial.reference);
    afterSleep1.close();

    // Restart 2: verify offer survived sleep and declining passes seat to wait-b
    const afterSleep2 = await createTursoRepository({ url });
    const offeredA = await listUserWaitlistService(afterSleep2, "wait-a");
    assert.equal(offeredA[0].status, "offered");
    assert.equal(offeredA[0].offerQuantity, 1);
    assert.ok(offeredA[0].offerId);

    await cancelWaitlistService(afterSleep2, "wait-a", firstEntry.id);
    afterSleep2.close();

    // Restart 3: verify wait-b now holds the offer and can accept it
    const afterSleep3 = await createTursoRepository({ url });
    try {
      const offeredB = await listUserWaitlistService(afterSleep3, "wait-b");
      assert.equal(offeredB[0].status, "offered");
      const booking = await acceptOfferService(
        afterSleep3,
        "wait-b",
        offeredB[0].offerId,
      );
      assert.equal(booking.status, "pending");
      assert.equal(booking.quantity, 1);

      const acceptedB = await listUserWaitlistService(afterSleep3, "wait-b");
      assert.equal(acceptedB[0].status, "accepted");
      assert.equal(acceptedB[0].bookingReference, booking.reference);
    } finally {
      afterSleep3.close();
    }
  } finally {
    removeTempDir(directory);
  }
});

test("SQLiteRepository persists waitlist entries and allows rejoining after cancel", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-sqlite-waitlist-"));
  const databasePath = join(directory, "test.db");
  try {
    const repo = createSQLiteRepository({ databasePath });
    const event = await createEventService(repo, {
      title: "SQLite Waitlist Test",
      city: "Lagos",
      venue: "Hall",
      date: "2027-11-15",
    });
    const tier = await addTierService(repo, event.id, {
      name: "General",
      priceCents: 1000,
      capacity: 1,
    });
    await publishEventService(repo, event.id);
    await createBookingService(repo, "holder-1", {
      eventId: event.id,
      tierId: tier.id,
      quantity: 1,
    });
    const entry = await joinWaitlistService(repo, "rejoiner", {
      eventId: event.id,
      tierId: tier.id,
      requestedQuantity: 1,
    });
    await cancelWaitlistService(repo, "rejoiner", entry.id);
    const rejoined = await joinWaitlistService(repo, "rejoiner", {
      eventId: event.id,
      tierId: tier.id,
      requestedQuantity: 2,
    });
    repo.close();

    const reopened = createSQLiteRepository({ databasePath });
    try {
      const rows = await listUserWaitlistService(reopened, "rejoiner");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].waitlistId, rejoined.id);
      assert.equal(rows[0].requestedQuantity, 2);
      assert.equal(rows[0].queuePosition, 1);
    } finally {
      reopened.close();
    }
  } finally {
    removeTempDir(directory);
  }
});
