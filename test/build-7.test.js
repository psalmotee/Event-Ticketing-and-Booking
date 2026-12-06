import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signToken } from "../src/lib/token.js";
import { createSQLiteRepository } from "../src/repositories/sqlite.js";
import { loginService, signupService } from "../src/services/authService.js";
import { startServer } from "../src/server.js";
import { createMemoryRepository } from "../src/repositories/memory.js";

process.env.JWT_SECRET ??= "build-7-test-secret";
process.env.TICKET_SECRET ??= "build-7-test-ticket-secret";

function call(port, path, { method = "GET", body, token } = {}) {
  return new Promise((resolve, reject) => {
    const requestHandle = request({
      port,
      path,
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({
        status: response.statusCode,
        body: text ? JSON.parse(text) : undefined,
      }));
    });
    requestHandle.on("error", reject);
    if (body !== undefined) requestHandle.write(JSON.stringify(body));
    requestHandle.end();
  });
}

async function withServer(action) {
  const server = startServer({ port: 0, repository: createMemoryRepository() });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await action(server.address().port);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

async function signup(port, email, role = "attendee") {
  return call(port, "/api/auth/signup", {
    method: "POST",
    body: { name: email.split("@")[0], email, password: "correct-horse", role },
  });
}

test("signup stores only a password hash and login returns a signed token", async () => {
  await withServer(async (port) => {
    const registered = await signup(port, "new@example.test");
    assert.equal(registered.status, 201);
    assert.equal(registered.body.user.name, "new");
    assert.equal(registered.body.user.email, "new@example.test");
    assert.equal(registered.body.user.role, "attendee");
    assert.equal(JSON.stringify(registered.body).includes("correct-horse"), false);
    assert.equal(JSON.stringify(registered.body).includes("passwordHash"), false);

    const signedIn = await call(port, "/api/auth/login", {
      method: "POST",
      body: { email: "new@example.test", password: "correct-horse" },
    });
    assert.equal(signedIn.status, 200);
    assert.ok(signedIn.body.token);
    assert.equal(signedIn.body.user.id, registered.body.user.id);
    assert.equal((await call(port, "/api/auth/me", { token: signedIn.body.token })).body.user.email,
      "new@example.test");

    const duplicate = await signup(port, "new@example.test");
    assert.equal(duplicate.body.error.code, "EMAIL_TAKEN");
    const wrongPassword = await call(port, "/api/auth/login", {
      method: "POST",
      body: { email: "new@example.test", password: "wrong-password" },
    });
    const unknownEmail = await call(port, "/api/auth/login", {
      method: "POST",
      body: { email: "unknown@example.test", password: "wrong-password" },
    });
    assert.equal(wrongPassword.status, 401);
    assert.deepEqual(wrongPassword.body, unknownEmail.body);
    assert.equal(wrongPassword.body.error.code, "INVALID_CREDENTIALS");
  });
});

test("signup requires a non-empty name and returns the provided name after login", async () => {
  await withServer(async (port) => {
    const missingName = await call(port, "/api/auth/signup", {
      method: "POST",
      body: { email: "nameless@example.test", password: "correct-horse" },
    });
    assert.equal(missingName.status, 400);
    assert.equal(missingName.body.error.code, "VALIDATION");

    const registered = await call(port, "/api/auth/signup", {
      method: "POST",
      body: { name: "  Alex Example  ", email: "alex@example.test", password: "correct-horse" },
    });
    assert.equal(registered.body.user.name, "Alex Example");
    const signedIn = await call(port, "/api/auth/login", {
      method: "POST",
      body: { email: "alex@example.test", password: "correct-horse" },
    });
    assert.equal(signedIn.body.user.name, "Alex Example");
  });
});

test("bad and expired bearer tokens are rejected as unauthenticated", async () => {
  await withServer(async (port) => {
    const badToken = await call(port, "/api/bookings", { token: "not.a.valid-token" });
    assert.equal(badToken.status, 401);
    assert.equal(badToken.body.error.code, "UNAUTHENTICATED");

    const unsupportedAlgorithm = [
      Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({ sub: "someone", email: "someone@example.test", role: "attendee", exp: 9999999999 })).toString("base64url"),
      "unsigned",
    ].join(".");
    const rejectedAlgorithm = await call(port, "/api/bookings", { token: unsupportedAlgorithm });
    assert.equal(rejectedAlgorithm.status, 401);
    assert.equal(rejectedAlgorithm.body.error.code, "UNAUTHENTICATED");

    const expiredToken = signToken({
      id: "expired-user",
      email: "expired@example.test",
      role: "attendee",
    }, { expiresInSeconds: 1, now: Math.floor(Date.now() / 1000) - 10 });
    const expired = await call(port, "/api/bookings", { token: expiredToken });
    assert.equal(expired.status, 401);
    assert.equal(expired.body.error.code, "UNAUTHENTICATED");
  });
});

test("SQLite persists password hashes and supports login after reopening", async () => {
  const directory = mkdtempSync(join(tmpdir(), "event-ticketing-auth-test-"));
  const databasePath = join(directory, "auth.db");
  let repository;
  try {
    const legacyDatabase = new DatabaseSync(databasePath);
    legacyDatabase.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE,
        role TEXT NOT NULL DEFAULT 'attendee'
          CHECK (role IN ('organizer', 'attendee', 'staff'))
      )
      ;
      CREATE TABLE tickets (
        id TEXT PRIMARY KEY,
        booking_reference TEXT NOT NULL,
        position INTEGER NOT NULL,
        code TEXT NOT NULL UNIQUE,
        attendee_name TEXT,
        status TEXT NOT NULL,
        checked_in_at TEXT,
        checked_in_by TEXT
      )
    `);
    legacyDatabase.close();
    repository = createSQLiteRepository({ databasePath });
    const created = await signupService(repository, {
      name: "Persistent User",
      email: "persistent@example.test",
      password: "persistent-password",
    });
    const stored = await repository.getUserByEmail("persistent@example.test");
    assert.match(stored.passwordHash, /^scrypt\$/);
    assert.equal(JSON.stringify(stored).includes("persistent-password"), false);
    repository.close();
    repository = createSQLiteRepository({ databasePath });
    const signedIn = await loginService(repository, {
      email: "persistent@example.test",
      password: "persistent-password",
    });
    assert.equal(signedIn.user.id, created.user.id);
    repository.close();
    repository = undefined;
    const migratedDatabase = new DatabaseSync(databasePath);
    const ticketColumns = migratedDatabase.prepare("PRAGMA table_info(tickets)")
      .all().map((column) => column.name);
    assert.ok(ticketColumns.includes("share_token"));
    assert.ok(ticketColumns.includes("attendee_email"));
    assert.ok(ticketColumns.includes("attendee_phone"));
    assert.equal(
      migratedDatabase.prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name = 'ticket_attendee_history'
      `).get()?.name,
      "ticket_attendee_history",
    );
    migratedDatabase.close();
  } finally {
    repository?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("server rejects wrong roles and organizers cannot modify another organizer's event", async () => {
  await withServer(async (port) => {
    const attendee = await signup(port, "attendee@example.test");
    const organizerA = await signup(port, "organizer-a@example.test", "organizer");
    const organizerB = await signup(port, "organizer-b@example.test", "organizer");
    const deniedCreate = await call(port, "/api/events", {
      method: "POST",
      token: attendee.body.token,
      body: { title: "Not allowed", city: "Lagos", venue: "Hall", date: "2027-01-01" },
    });
    assert.equal(deniedCreate.status, 403);
    assert.equal(deniedCreate.body.error.code, "FORBIDDEN");

    const event = await call(port, "/api/events", {
      method: "POST",
      token: organizerA.body.token,
      body: { title: "Owned event", city: "Lagos", venue: "Hall", date: "2027-01-01" },
    });
    const edit = await call(port, `/api/events/${event.body.id}/tiers`, {
      method: "POST",
      token: organizerB.body.token,
      body: { name: "General", priceCents: 500, capacity: 5 },
    });
    assert.equal(edit.status, 403);
    assert.equal(edit.body.error.code, "FORBIDDEN");
  });
});

test("attendees can only read or cancel their own bookings", async () => {
  await withServer(async (port) => {
    const organizer = await signup(port, "owner@example.test", "organizer");
    const attendeeA = await signup(port, "buyer-a@example.test");
    const attendeeB = await signup(port, "buyer-b@example.test");
    const event = await call(port, "/api/events", {
      method: "POST",
      token: organizer.body.token,
      body: { title: "Ticketed event", city: "Lagos", venue: "Hall", date: "2027-01-01" },
    });
    const tier = await call(port, `/api/events/${event.body.id}/tiers`, {
      method: "POST",
      token: organizer.body.token,
      body: { name: "General", priceCents: 500, capacity: 5 },
    });
    await call(port, `/api/events/${event.body.id}/publish`, {
      method: "POST",
      token: organizer.body.token,
    });
    const booking = await call(port, "/api/bookings", {
      method: "POST",
      token: attendeeA.body.token,
      body: { eventId: event.body.id, tierId: tier.body.id, quantity: 2 },
    });

    const hiddenBooking = await call(port, `/api/bookings/${booking.body.reference}`, {
      token: attendeeB.body.token,
    });
    assert.equal(hiddenBooking.status, 404);
    assert.equal(hiddenBooking.body.error.code, "NOT_FOUND");
    const hiddenCancellation = await call(port, `/api/bookings/${booking.body.reference}/cancel`, {
      method: "POST",
      token: attendeeB.body.token,
    });
    assert.equal(hiddenCancellation.status, 404);
    assert.equal(hiddenCancellation.body.error.code, "NOT_FOUND");
    const partialCancellation = await call(
      port,
      `/api/bookings/${booking.body.reference}/cancel`,
      {
        method: "POST",
        token: attendeeA.body.token,
        body: { quantity: 1 },
      },
    );
    assert.equal(partialCancellation.status, 200);
    assert.equal(partialCancellation.body.remainingQuantity, 1);
    assert.equal(partialCancellation.body.quantity, 1);
    const ownList = await call(port, "/api/bookings", { token: attendeeB.body.token });
    assert.deepEqual(ownList.body, []);
    assert.equal((await call(port, "/api/bookings", { token: attendeeA.body.token })).body.length, 1);
  });
});

test("organizers can edit owned events and tiers and only see bookings for their events", async () => {
  await withServer(async (port) => {
    const organizerA = await signup(port, "owner-a@example.test", "organizer");
    const organizerB = await signup(port, "owner-b@example.test", "organizer");
    const attendee = await signup(port, "booking-user@example.test");
    const futureDate = (days = 2) =>
      new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    const eventBody = (title) => ({
      title,
      city: "Lagos",
      venue: "Hall",
      date: futureDate(),
    });
    const eventA = await call(port, "/api/events", {
      method: "POST",
      token: organizerA.body.token,
      body: eventBody("Owner A event"),
    });
    const eventB = await call(port, "/api/events", {
      method: "POST",
      token: organizerB.body.token,
      body: eventBody("Owner B event"),
    });

    const pastEvent = await call(port, "/api/events", {
      method: "POST",
      token: organizerA.body.token,
      body: { ...eventBody("Past event"), date: new Date(Date.now() - 60_000).toISOString() },
    });
    assert.equal(pastEvent.status, 400);

    const deniedEdit = await call(port, `/api/events/${eventA.body.id}`, {
      method: "PATCH",
      token: organizerB.body.token,
      body: eventBody("Stolen event"),
    });
    assert.equal(deniedEdit.status, 403);

    const updatedEvent = await call(port, `/api/events/${eventA.body.id}`, {
      method: "PATCH",
      token: organizerA.body.token,
      body: { ...eventBody("Updated event"), city: "Abuja" },
    });
    assert.equal(updatedEvent.status, 200);
    assert.equal(updatedEvent.body.title, "Updated event");
    assert.equal(updatedEvent.body.city, "Abuja");

    const tierA = await call(port, `/api/events/${eventA.body.id}/tiers`, {
      method: "POST",
      token: organizerA.body.token,
      body: { name: "Standard", priceCents: 500, capacity: 3 },
    });
    const tierB = await call(port, `/api/events/${eventB.body.id}/tiers`, {
      method: "POST",
      token: organizerB.body.token,
      body: { name: "General", priceCents: 800, capacity: 3 },
    });
    await call(port, `/api/events/${eventA.body.id}/publish`, {
      method: "POST",
      token: organizerA.body.token,
    });
    await call(port, `/api/events/${eventB.body.id}/publish`, {
      method: "POST",
      token: organizerB.body.token,
    });
    await call(port, "/api/bookings", {
      method: "POST",
      token: attendee.body.token,
      body: { eventId: eventA.body.id, tierId: tierA.body.id, quantity: 2 },
    });
    await call(port, "/api/bookings", {
      method: "POST",
      token: attendee.body.token,
      body: { eventId: eventB.body.id, tierId: tierB.body.id, quantity: 1 },
    });

    const invalidTierCapacity = await call(
      port,
      `/api/events/${eventA.body.id}/tiers/${tierA.body.id}`,
      {
        method: "PATCH",
        token: organizerA.body.token,
        body: { capacity: 1 },
      },
    );
    assert.equal(invalidTierCapacity.status, 400);

    const updatedTier = await call(
      port,
      `/api/events/${eventA.body.id}/tiers/${tierA.body.id}`,
      {
        method: "PATCH",
        token: organizerA.body.token,
        body: { name: "Early access", priceCents: 700, capacity: 4 },
      },
    );
    assert.equal(updatedTier.status, 200);
    assert.equal(updatedTier.body.available, 2);

    const ownerABookings = await call(port, "/api/organizer/bookings", {
      token: organizerA.body.token,
    });
    assert.equal(ownerABookings.status, 200);
    assert.equal(ownerABookings.body.length, 1);
    assert.equal(ownerABookings.body[0].eventTitle, "Updated event");
    assert.equal(ownerABookings.body[0].tierName, "Early access");
    assert.equal(ownerABookings.body[0].attendeeName, attendee.body.user.name);

    const ownerBBookings = await call(port, "/api/organizer/bookings", {
      token: organizerB.body.token,
    });
    assert.equal(ownerBBookings.body.length, 1);
    assert.equal(ownerBBookings.body[0].eventTitle, "Owner B event");
    const attendeeBookings = await call(port, "/api/organizer/bookings", {
      token: attendee.body.token,
    });
    assert.equal(attendeeBookings.status, 403);
  });
});

test("attendees receive ticket and waitlist details and staff can record check-ins", async () => {
  await withServer(async (port) => {
    const organizer = await signup(port, "checkin-organizer@example.test", "organizer");
    const attendee = await signup(port, "checkin-attendee@example.test");
    const staff = await signup(port, "checkin-staff@example.test", "staff");
    const event = await call(port, "/api/events", {
      method: "POST",
      token: organizer.body.token,
      body: {
        title: "Check-in event",
        city: "Lagos",
        venue: "Hall",
        date: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      },
    });
    const tier = await call(port, `/api/events/${event.body.id}/tiers`, {
      method: "POST",
      token: organizer.body.token,
      body: { name: "Standard", priceCents: 1000000, capacity: 1 },
    });
    await call(port, `/api/events/${event.body.id}/publish`, {
      method: "POST",
      token: organizer.body.token,
    });
    const booking = await call(port, "/api/bookings", {
      method: "POST",
      token: attendee.body.token,
      body: { eventId: event.body.id, tierId: tier.body.id, quantity: 1 },
    });
    await call(port, `/api/bookings/${booking.body.reference}/pay`, {
      method: "POST",
      token: attendee.body.token,
      body: {},
    });
    const refundPreview = await call(
      port,
      `/api/bookings/${booking.body.reference}/refund-preview`,
      { token: attendee.body.token },
    );
    assert.equal(refundPreview.status, 200);
    assert.equal(refundPreview.body.refundPercentage, 50);
    assert.equal(refundPreview.body.refundCents, 500000);

    const tickets = await call(port, "/api/bookings", { token: attendee.body.token });
    assert.equal(tickets.status, 200);
    assert.equal(tickets.body.length, 1);
    assert.equal(tickets.body[0].eventTitle, "Check-in event");
    assert.equal(tickets.body[0].tierName, "Standard");
    assert.equal(tickets.body[0].amountCents, 1000000);
    assert.ok(tickets.body[0].ticketToken);
    assert.match(tickets.body[0].ticketCode, /^[A-Z0-9]{10}$/);
    assert.match(tickets.body[0].ticketQr, /^data:image\/png;base64,/);
    assert.ok(tickets.body[0].expiresAt);

    const joined = await call(port, "/api/waitlist", {
      method: "POST",
      token: attendee.body.token,
      body: {
        eventId: event.body.id,
        tierId: tier.body.id,
        quantity: 5,
        requestedQuantity: 5,
      },
    });
    assert.equal(joined.status, 201);
    assert.equal(joined.body.quantity, 5);
    assert.equal(joined.body.requestedQuantity, 5);
    const waitlist = await call(port, "/api/waitlist", { token: attendee.body.token });
    assert.equal(waitlist.status, 200);
    assert.equal(waitlist.body[0].tierName, "Standard");
    assert.equal(waitlist.body[0].waitlistId, joined.body.id);
    assert.equal(waitlist.body[0].requestedQuantity, 5);
    const cancelledWaitlist = await call(
      port,
      `/api/waitlist/${waitlist.body[0].waitlistId}/cancel`,
      { method: "POST", token: attendee.body.token },
    );
    assert.equal(cancelledWaitlist.status, 200);
    const afterCancellation = await call(port, "/api/waitlist", { token: attendee.body.token });
    assert.deepEqual(afterCancellation.body, []);

    const admitted = await call(port, "/api/checkin", {
      method: "POST",
      token: staff.body.token,
      body: { code: tickets.body[0].ticketCode, eventId: event.body.id },
    });
    assert.equal(admitted.status, 200);
    assert.equal(admitted.body.status, "checked_in");
    assert.equal(admitted.body.ticketCode, tickets.body[0].ticketCode);
    const checkins = await call(port, "/api/staff/checkins", { token: staff.body.token });
    assert.equal(checkins.status, 200);
    assert.equal(checkins.body.length, 1);
    assert.equal(checkins.body[0].ticketCode, tickets.body[0].ticketCode);
    assert.equal(checkins.body[0].attendeeName, attendee.body.user.name);
    assert.equal(checkins.body[0].checkedInBy, staff.body.user.name);

    const attendeeNotifications = await call(port, "/api/notifications", {
      token: attendee.body.token,
    });
    assert.ok(attendeeNotifications.body.some((item) => item.type === "payment_confirmed"));
    assert.ok(attendeeNotifications.body.some((item) => item.type === "ticket_checked_in"));
    const markedRead = await call(port, "/api/notifications/read-all", {
      method: "POST",
      token: attendee.body.token,
    });
    assert.equal(markedRead.status, 200);
    assert.ok((await call(port, "/api/notifications", {
      token: attendee.body.token,
    })).body.every((item) => item.readAt));

    const staffNotifications = await call(port, "/api/notifications", {
      token: staff.body.token,
    });
    assert.ok(staffNotifications.body.some((item) => item.type === "attendee_checked_in"));

    const denied = await call(port, "/api/staff/checkins", { token: attendee.body.token });
    assert.equal(denied.status, 403);
  });
});

test("one booking creates independent tickets with optional names and check-ins", async () => {
  await withServer(async (port) => {
    const sharedTicketPage = await fetch(`http://127.0.0.1:${port}/shared-ticket.html`);
    assert.equal(sharedTicketPage.status, 200);
    assert.equal(sharedTicketPage.headers.get("cache-control"), "no-store");
    assert.equal(sharedTicketPage.headers.get("referrer-policy"), "no-referrer");
    const organizer = await signup(port, "individual-organizer@example.test", "organizer");
    const attendee = await signup(port, "individual-attendee@example.test");
    const staff = await signup(port, "individual-staff@example.test", "staff");
    const event = await call(port, "/api/events", {
      method: "POST",
      token: organizer.body.token,
      body: {
        title: "Individual tickets event",
        city: "Lagos",
        venue: "Civic Hall",
        date: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      },
    });
    const tier = await call(port, `/api/events/${event.body.id}/tiers`, {
      method: "POST",
      token: organizer.body.token,
      body: { name: "Standard", priceCents: 1000, capacity: 5 },
    });
    await call(port, `/api/events/${event.body.id}/publish`, {
      method: "POST",
      token: organizer.body.token,
    });
    const booking = await call(port, "/api/bookings", {
      method: "POST",
      token: attendee.body.token,
      body: { eventId: event.body.id, tierId: tier.body.id, quantity: 5 },
    });
    await call(port, `/api/bookings/${booking.body.reference}/pay`, {
      method: "POST",
      token: attendee.body.token,
      body: {},
    });

    const firstRead = await call(port, "/api/bookings", { token: attendee.body.token });
    const listedBooking = firstRead.body.find(
      (entry) => entry.reference === booking.body.reference,
    );
    assert.equal(firstRead.status, 200);
    assert.equal(firstRead.body.filter(
      (entry) => entry.reference === booking.body.reference,
    ).length, 1);
    assert.equal(listedBooking.tickets.length, 5);
    assert.equal(new Set(listedBooking.tickets.map((ticket) => ticket.id)).size, 5);
    assert.equal(new Set(listedBooking.tickets.map((ticket) => ticket.ticketCode)).size, 5);
    assert.equal(new Set(listedBooking.tickets.map((ticket) => ticket.ticketToken)).size, 5);
    assert.ok(listedBooking.tickets.every(
      (ticket) => /^data:image\/png;base64,/.test(ticket.ticketQr),
    ));
    assert.equal(listedBooking.eventVenue, "Civic Hall");
    assert.ok(listedBooking.tickets.every((ticket) => ticket.attendeeName === undefined));

    const pdfResponse = await fetch(
      `http://127.0.0.1:${port}/api/bookings/${booking.body.reference}/tickets/${listedBooking.tickets[0].id}/pdf`,
      { headers: { authorization: `Bearer ${attendee.body.token}` } },
    );
    const pdf = Buffer.from(await pdfResponse.arrayBuffer());
    const pdfText = pdf.toString("latin1").toLowerCase();
    assert.equal(pdfResponse.status, 200);
    assert.equal(pdfResponse.headers.get("content-type"), "application/pdf");
    assert.match(pdfResponse.headers.get("content-disposition"), /attachment; filename="ticket-/);
    assert.ok(pdf.subarray(0, 8).toString("ascii").startsWith("%PDF-"));
    assert.ok(pdfText.includes(Buffer.from("Individual").toString("hex")));
    assert.ok(pdfText.includes(Buffer.from("Civic Hall").toString("hex")));
    assert.ok(pdfText.includes(Buffer.from("Standard").toString("hex")));
    assert.ok(pdfText.includes(Buffer.from(listedBooking.tickets[0].ticketCode).toString("hex")));
    assert.ok(pdf.includes(Buffer.from("/Subtype /Image")));
    const otherAttendee = await signup(port, "individual-other@example.test");
    const privatePdf = await fetch(
      `http://127.0.0.1:${port}/api/bookings/${booking.body.reference}/tickets/${listedBooking.tickets[0].id}/pdf`,
      { headers: { authorization: `Bearer ${otherAttendee.body.token}` } },
    );
    assert.equal(privatePdf.status, 404);

    const missingEvent = await call(port, "/api/checkin", {
      method: "POST",
      token: staff.body.token,
      body: { code: listedBooking.tickets[2].ticketCode },
    });
    assert.equal(missingEvent.status, 400);
    const checkedIn = await call(port, "/api/checkin", {
      method: "POST",
      token: staff.body.token,
      body: { code: listedBooking.tickets[2].ticketCode, eventId: event.body.id },
    });
    assert.equal(checkedIn.status, 200);
    assert.equal(checkedIn.body.ticketId, listedBooking.tickets[2].id);
    assert.equal(checkedIn.body.ticketStatus, "paid");
    assert.equal(checkedIn.body.checkInStatus, "checked_in");
    assert.equal(checkedIn.body.eventTitle, "Individual tickets event");
    assert.equal(checkedIn.body.tierName, "Standard");
    assert.equal(checkedIn.body.attendeeName, attendee.body.user.name);
    assert.equal(checkedIn.body.checkedInBy, staff.body.user.id);
    assert.equal(checkedIn.body.checkedInAt !== undefined, true);
    const duplicateCheckin = await call(port, "/api/checkin", {
      method: "POST",
      token: staff.body.token,
      body: { code: listedBooking.tickets[2].ticketCode, eventId: event.body.id },
    });
    assert.equal(duplicateCheckin.status, 409);
    assert.match(duplicateCheckin.body.error.message, /already been checked in/i);
    const scanned = await call(port, "/api/checkin", {
      method: "POST",
      token: staff.body.token,
      body: { code: listedBooking.tickets[4].ticketToken, eventId: event.body.id },
    });
    assert.equal(scanned.status, 200);
    assert.equal(scanned.body.ticketId, listedBooking.tickets[4].id);
    const secondRead = await call(port, "/api/bookings", { token: attendee.body.token });
    const updatedBooking = secondRead.body.find(
      (entry) => entry.reference === booking.body.reference,
    );
    assert.equal(updatedBooking.tickets[2].checkInStatus, "checked_in");
    assert.equal(updatedBooking.tickets[4].checkInStatus, "checked_in");
    assert.equal(updatedBooking.tickets.filter(
      (ticket) => ticket.checkInStatus === "checked_in",
    ).length, 2);
    assert.equal(updatedBooking.status, "paid");
    const attendance = await call(port, "/api/staff/checkins", {
      token: staff.body.token,
    });
    assert.equal(attendance.status, 200);
    assert.equal(attendance.body.length, 2);
    assert.ok(attendance.body.every((entry) => entry.quantity === 1));
    assert.equal(new Set(attendance.body.map((entry) => entry.ticketId)).size, 2);
    assert.ok(attendance.body.every((entry) => entry.checkedInById === staff.body.user.id));
    const bookingBeforeReassignment = {
      quantity: updatedBooking.quantity,
      status: updatedBooking.status,
    };
    const checkedInReassignment = await call(
      port,
      `/api/bookings/${booking.body.reference}/tickets/${listedBooking.tickets[2].id}`,
      {
        method: "PATCH",
        token: attendee.body.token,
        body: { attendeeName: "Not allowed" },
      },
    );
    assert.equal(checkedInReassignment.status, 409);

    const namedTicket = await call(
      port,
      `/api/bookings/${booking.body.reference}/tickets/${listedBooking.tickets[0].id}`,
      {
        method: "PATCH",
        token: attendee.body.token,
        body: {
          attendeeName: "Ada Lovelace",
          attendeeEmail: "ada@example.test",
          attendeePhone: "+234 800 000 0000",
        },
      },
    );
    assert.equal(namedTicket.status, 200);
    assert.equal(namedTicket.body.attendeeName, "Ada Lovelace");
    assert.equal(namedTicket.body.attendeeEmail, "ada@example.test");
    assert.equal(namedTicket.body.attendeePhone, "+234 800 000 0000");
    const reassignedTicket = await call(
      port,
      `/api/bookings/${booking.body.reference}/tickets/${listedBooking.tickets[0].id}`,
      {
        method: "PATCH",
        token: attendee.body.token,
        body: {
          attendeeName: "Peter Example",
          attendeeEmail: "peter@example.test",
          attendeePhone: "+234 801 111 2222",
        },
      },
    );
    assert.equal(reassignedTicket.status, 200);
    assert.equal(reassignedTicket.body.id, listedBooking.tickets[0].id);
    assert.equal(reassignedTicket.body.code, listedBooking.tickets[0].code);
    assert.equal(reassignedTicket.body.attendeeHistory.length, 2);
    const reassignedPdfResponse = await fetch(
      `http://127.0.0.1:${port}/api/bookings/${booking.body.reference}/tickets/${listedBooking.tickets[0].id}/pdf`,
      { headers: { authorization: `Bearer ${attendee.body.token}` } },
    );
    const reassignedPdf = Buffer.from(await reassignedPdfResponse.arrayBuffer())
      .toString("latin1")
      .toLowerCase();
    assert.ok(reassignedPdf.includes(Buffer.from("eter Example").toString("hex")));
    const repeatRead = await call(port, "/api/bookings", { token: attendee.body.token });
    const currentBooking = repeatRead.body.find(
      (entry) => entry.reference === booking.body.reference,
    );
    assert.equal(currentBooking.tickets.length, 5);
    const ticketBeforeShare = currentBooking.tickets[0];
    assert.equal(currentBooking.quantity, bookingBeforeReassignment.quantity);
    assert.equal(currentBooking.status, bookingBeforeReassignment.status);
    assert.equal(ticketBeforeShare.attendeeName, "Peter Example");
    assert.equal(ticketBeforeShare.attendeeEmail, "peter@example.test");
    assert.equal(ticketBeforeShare.attendeePhone, "+234 801 111 2222");
    assert.equal(ticketBeforeShare.attendeeHistory.length, 2);
    assert.equal(ticketBeforeShare.ticketQr, listedBooking.tickets[0].ticketQr);
    const shareStateBefore = {
      quantity: currentBooking.quantity,
      status: currentBooking.status,
      ticketId: ticketBeforeShare.id,
      ticketCode: ticketBeforeShare.ticketCode,
      attendeeName: ticketBeforeShare.attendeeName,
      ticketStatus: ticketBeforeShare.status,
      checkInStatus: ticketBeforeShare.checkInStatus,
    };
    const shareLink = await call(
      port,
      `/api/bookings/${booking.body.reference}/tickets/${ticketBeforeShare.id}/share-link`,
      { method: "POST", token: attendee.body.token },
    );
    const repeatedShareLink = await call(
      port,
      `/api/bookings/${booking.body.reference}/tickets/${ticketBeforeShare.id}/share-link`,
      { method: "POST", token: attendee.body.token },
    );
    assert.equal(shareLink.status, 200);
    assert.match(shareLink.body.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(repeatedShareLink.body.token, shareLink.body.token);
    const publicTicket = await call(port, `/api/public/tickets/${shareLink.body.token}`);
    assert.equal(publicTicket.status, 200);
    assert.equal(publicTicket.body.eventName, "Individual tickets event");
    assert.equal(publicTicket.body.eventVenue, "Civic Hall");
    assert.equal(publicTicket.body.ticketType, "Standard");
    assert.equal(publicTicket.body.ticketCode, ticketBeforeShare.ticketCode);
    assert.equal(publicTicket.body.attendeeName, "Peter Example");
    assert.equal("attendeeEmail" in publicTicket.body, false);
    assert.equal("attendeePhone" in publicTicket.body, false);
    assert.match(publicTicket.body.ticketQr, /^data:image\/png;base64,/);
    assert.equal(publicTicket.body.ticketQr, ticketBeforeShare.ticketQr);
    assert.equal("id" in publicTicket.body, false);
    assert.equal("bookingReference" in publicTicket.body, false);
    assert.equal("shareToken" in publicTicket.body, false);
    assert.equal("userId" in publicTicket.body, false);
    const afterShareRead = await call(port, "/api/bookings", { token: attendee.body.token });
    const afterShareBooking = afterShareRead.body.find(
      (entry) => entry.reference === booking.body.reference,
    );
    assert.equal(afterShareBooking.tickets.length, 5);
    assert.equal(afterShareBooking.quantity, shareStateBefore.quantity);
    assert.equal(afterShareBooking.status, shareStateBefore.status);
    assert.deepEqual({
      ticketId: afterShareBooking.tickets[0].id,
      ticketCode: afterShareBooking.tickets[0].ticketCode,
      attendeeName: afterShareBooking.tickets[0].attendeeName,
      ticketStatus: afterShareBooking.tickets[0].status,
      checkInStatus: afterShareBooking.tickets[0].checkInStatus,
    }, {
      ticketId: shareStateBefore.ticketId,
      ticketCode: shareStateBefore.ticketCode,
      attendeeName: shareStateBefore.attendeeName,
      ticketStatus: shareStateBefore.ticketStatus,
      checkInStatus: shareStateBefore.checkInStatus,
    });
    const invalidLink = await call(port, "/api/public/tickets/not-a-token");
    assert.equal(invalidLink.status, 404);

    const partialCancellation = await call(
      port,
      `/api/bookings/${booking.body.reference}/cancel`,
      {
        method: "POST",
        token: attendee.body.token,
        body: { quantity: 1 },
      },
    );
    assert.equal(partialCancellation.status, 200);
    assert.equal(partialCancellation.body.remainingQuantity, 4);
    const afterCancellation = await call(port, "/api/bookings", { token: attendee.body.token });
    const cancelledBooking = afterCancellation.body.find(
      (entry) => entry.reference === booking.body.reference,
    );
    assert.equal(cancelledBooking.tickets.length, 5);
    assert.equal(cancelledBooking.tickets.filter(
      (ticket) => ["cancelled", "refunded"].includes(ticket.status),
    ).length, 1);
    assert.equal(cancelledBooking.tickets[2].checkInStatus, "checked_in");
  });
});
