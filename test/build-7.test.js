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
    body: { email, password: "correct-horse", role },
  });
}

test("signup stores only a password hash and login returns a signed token", async () => {
  await withServer(async (port) => {
    const registered = await signup(port, "new@example.test");
    assert.equal(registered.status, 201);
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
    `);
    legacyDatabase.close();
    repository = createSQLiteRepository({ databasePath });
    const created = await signupService(repository, {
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
      body: { eventId: event.body.id, tierId: tier.body.id, quantity: 1 },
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
    const ownList = await call(port, "/api/bookings", { token: attendeeB.body.token });
    assert.deepEqual(ownList.body, []);
    assert.equal((await call(port, "/api/bookings", { token: attendeeA.body.token })).body.length, 1);
  });
});
