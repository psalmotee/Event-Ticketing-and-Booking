import { createDatabase } from "../db/connection.js";
import { DomainError } from "../domain/errors.js";

function eventFromRow(row) {
  const event = {
    id: row.id,
    name: row.title,
    tiers: new Map(),
    published: row.published === 1,
  };
  if (row.city !== null || row.venue !== null || row.starts_at !== null) {
    event.title = row.title;
    event.city = row.city;
    event.venue = row.venue;
    event.date = row.starts_at;
  }
  if (row.organizer_id !== null) event.organizerId = row.organizer_id;
  return event;
}

function tierFromRow(row) {
  return {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    priceCents: row.price_cents,
    capacity: row.capacity,
    available: row.capacity - row.sold,
  };
}

function bookingFromRow(row) {
  const createdAt = row.created_at?.includes(" ")
    ? `${row.created_at.replace(" ", "T")}Z`
    : row.created_at;
  return {
    id: row.id,
    eventId: row.event_id,
    tierId: row.tier_id,
    reference: row.reference,
    userId: row.user_id,
    quantity: row.quantity,
    amountCents: row.amount_cents,
    priceCents: row.amount_cents,
    status: row.status,
    createdAt,
    expiresAt: row.expires_at ?? undefined,
    checkedInAt: row.checked_in_at ?? undefined,
    checkedInBy: row.checked_in_by ?? undefined,
  };
}

function userFromRow(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    passwordHash: row.password_hash,
  };
}

export class SQLiteRepository {
  #database;
  #store = {
    events: new Map(),
    bookingsByReference: new Map(),
  };

  constructor({ databasePath } = {}) {
    this.#database = createDatabase(databasePath);
    this.#loadStore();
  }

  get atomicReservations() {
    return true;
  }

  getCurrentTime() {
    const row = this.#database
      .prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now")
      .get();
    return new Date(row.now);
  }

  async getUserByEmail(email) {
    const row = this.#database
      .prepare("SELECT id, name, email, role, password_hash FROM users WHERE email = ?")
      .get(email);
    return userFromRow(row);
  }

  async getUserById(id) {
    const row = this.#database
      .prepare("SELECT id, name, email, role, password_hash FROM users WHERE id = ?")
      .get(id);
    return userFromRow(row);
  }

  async createUser(user) {
    const result = this.#database
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(email) DO NOTHING`,
      )
      .run(user.id, user.name, user.email, user.passwordHash, user.role);
    if (result.changes !== 1) {
      const error = new Error("Email is already registered");
      error.code = "EMAIL_TAKEN";
      throw error;
    }
    return user;
  }

  #loadStore() {
    const events = this.#database.prepare("SELECT * FROM events").all();
    for (const row of events) this.#store.events.set(row.id, eventFromRow(row));

    const tiers = this.#database.prepare("SELECT * FROM ticket_tiers").all();
    for (const row of tiers) {
      const event = this.#store.events.get(row.event_id);
      if (event) event.tiers.set(row.id, tierFromRow(row));
    }

    const bookings = this.#database
      .prepare(
        `
      SELECT bookings.*, ticket_tiers.event_id
      FROM bookings
      JOIN ticket_tiers ON ticket_tiers.id = bookings.tier_id
    `,
      )
      .all();
    for (const row of bookings) {
      this.#store.bookingsByReference.set(row.reference, bookingFromRow(row));
    }
  }

  async saveEvent(event) {
    this.#database
      .prepare(
        `
      INSERT INTO events (id, organizer_id, title, city, venue, starts_at, published)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        organizer_id = excluded.organizer_id,
        title = excluded.title,
        city = excluded.city,
        venue = excluded.venue,
        starts_at = excluded.starts_at,
        published = excluded.published
    `,
      )
      .run(
        event.id,
        event.organizerId ?? null,
        event.title ?? event.name,
        event.city ?? null,
        event.venue ?? null,
        event.date ?? null,
        event.published ? 1 : 0,
      );
    this.#store.events.set(event.id, event);
    return event;
  }

  async getEvent(id) {
    return this.#store.events.get(id);
  }

  async listEvents() {
    return [...this.#store.events.values()];
  }

  async saveTier(tier) {
    this.#database
      .prepare(
        `
      INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        event_id = excluded.event_id,
        name = excluded.name,
        price_cents = excluded.price_cents,
        capacity = excluded.capacity,
        sold = excluded.sold
    `,
      )
      .run(
        tier.id,
        tier.eventId,
        tier.name,
        tier.priceCents,
        tier.capacity,
        tier.capacity - tier.available,
      );
    this.#store.events.get(tier.eventId)?.tiers.set(tier.id, tier);
    return tier;
  }

  async getTier(eventId, tierId) {
    return this.#store.events.get(eventId)?.tiers.get(tierId);
  }

  async holdWaitlistSeats(eventId, tierId, quantity) {
    const tier = await this.getTier(eventId, tierId);
    if (!tier) return false;
    const result = this.#database
      .prepare(
        "UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity",
      )
      .run(quantity, tierId, quantity);
    const row = this.#database
      .prepare("SELECT capacity, sold FROM ticket_tiers WHERE id = ?")
      .get(tierId);
    if (row) tier.available = row.capacity - row.sold;
    return result.changes === 1;
  }

  async releaseWaitlistSeats(eventId, tierId, quantity) {
    const tier = await this.getTier(eventId, tierId);
    if (!tier) throw new DomainError("NOT_FOUND", "Ticket tier not found");
    const result = this.#database
      .prepare(
        "UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?",
      )
      .run(quantity, tierId, quantity);
    if (result.changes !== 1) {
      throw new DomainError("INVALID_STATE", "Waitlist seats were not reserved");
    }
    const row = this.#database
      .prepare("SELECT capacity, sold FROM ticket_tiers WHERE id = ?")
      .get(tierId);
    if (row) tier.available = row.capacity - row.sold;
  }

  async saveBooking(booking) {
    const event = this.#store.events.get(booking.eventId);
    const tier = event?.tiers.get(booking.tierId);
    if (!tier) throw new Error(`Ticket tier not found: ${booking.tierId}`);

    let isNewBooking = false;
    let releasesSeats = false;
    this.#database.exec("BEGIN");
    try {
      const existingBooking = this.#database
        .prepare("SELECT id, status FROM bookings WHERE id = ?")
        .get(booking.id);
      isNewBooking = !existingBooking;
      releasesSeats = Boolean(
        existingBooking &&
        (
          (["pending", "paid", "CONFIRMED"].includes(existingBooking.status) &&
            ["cancelled", "refunded", "CANCELLED"].includes(booking.status)) ||
          booking.seatsNeedRelease === true
        ),
      );
      if (isNewBooking && !booking.seatsAlreadyHeld) {
        const reservation = this.#database
          .prepare(
            "UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity",
          )
          .run(booking.quantity, tier.id, booking.quantity);
        if (reservation.changes !== 1) {
          throw new DomainError("SOLD_OUT", "Not enough seats available");
        }
      } else if (releasesSeats) {
        const release = this.#database
          .prepare(
            "UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?",
          )
          .run(booking.quantity, tier.id, booking.quantity);
        if (release.changes !== 1) {
          throw new DomainError(
            "INVALID_STATE",
            "Booking seats were not reserved",
          );
        }
      }
      this.#database
        .prepare(
          `
        INSERT INTO users (id, name, role)
        VALUES (?, ?, 'attendee')
        ON CONFLICT(id) DO NOTHING
      `,
        )
        .run(booking.userId, booking.userId);
      this.#database
        .prepare(
          `
        INSERT INTO bookings (
          id, user_id, tier_id, reference, quantity, amount_cents, status,
          created_at, expires_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          user_id = excluded.user_id,
          tier_id = excluded.tier_id,
          reference = excluded.reference,
          quantity = excluded.quantity,
          amount_cents = excluded.amount_cents,
          status = excluded.status,
          created_at = excluded.created_at,
          expires_at = excluded.expires_at
      `,
        )
        .run(
          booking.id,
          booking.userId,
          booking.tierId,
          booking.reference,
          booking.quantity,
          booking.amountCents ?? booking.priceCents,
          booking.status,
          booking.createdAt ?? new Date().toISOString(),
          booking.expiresAt ?? null,
        );
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }

    if (isNewBooking && !booking.seatsAlreadyHeld) {
      tier.available -= booking.quantity;
    }
    if (releasesSeats) tier.available += booking.quantity;
    delete booking.seatsNeedRelease;
    this.#store.bookingsByReference.set(booking.reference, booking);
    return booking;
  }

  async cancelBookingQuantity(
    reference,
    quantity,
    { expectedStatus, finalStatus, remainingAmountCents },
  ) {
    let updatedRow;
    this.#database.exec("BEGIN");
    try {
      const current = this.#database.prepare(`
        SELECT id, tier_id, quantity, amount_cents, status
        FROM bookings WHERE reference = ?
      `).get(reference);
      if (!current || current.status !== expectedStatus || quantity > current.quantity) {
        this.#database.exec("ROLLBACK");
        return false;
      }

      const remainingQuantity = current.quantity - quantity;
      const status = remainingQuantity === 0 ? finalStatus : current.status;
      const nextQuantity = remainingQuantity === 0
        ? current.quantity
        : remainingQuantity;
      const nextAmount = remainingQuantity === 0
        ? current.amount_cents
        : remainingAmountCents;
      const bookingUpdate = this.#database.prepare(`
        UPDATE bookings
        SET quantity = ?, amount_cents = ?, status = ?
        WHERE reference = ? AND status = ? AND quantity = ?
      `).run(
        nextQuantity,
        nextAmount,
        status,
        reference,
        current.status,
        current.quantity,
      );
      if (bookingUpdate.changes !== 1) {
        this.#database.exec("ROLLBACK");
        return false;
      }
      const seatUpdate = this.#database.prepare(`
        UPDATE ticket_tiers SET sold = sold - ?
        WHERE id = ? AND sold >= ?
      `).run(quantity, current.tier_id, quantity);
      if (seatUpdate.changes !== 1) {
        throw new DomainError("INVALID_STATE", "Booking seats were not reserved");
      }
      updatedRow = {
        ...current,
        quantity: nextQuantity,
        amount_cents: nextAmount,
        status,
      };
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }

    let tier;
    for (const event of this.#store.events.values()) {
      tier = event.tiers.get(updatedRow.tier_id);
      if (tier) break;
    }
    if (tier) tier.available += quantity;
    const booking = this.#store.bookingsByReference.get(reference);
    if (booking) {
      booking.quantity = updatedRow.quantity;
      booking.amountCents = updatedRow.amount_cents;
      booking.priceCents = updatedRow.amount_cents;
      booking.status = updatedRow.status;
      booking.cancelledQuantity = quantity;
    }
    return true;
  }

  async compareAndSetBookingStatus(reference, fromStatuses, toStatus) {
    const booking = this.#store.bookingsByReference.get(reference);
    if (!booking || !fromStatuses.includes(booking.status)) return false;
    const placeholders = fromStatuses.map(() => "?").join(",");
    const result = this.#database
      .prepare(
        `UPDATE bookings SET status = ? WHERE reference = ? AND status IN (${placeholders})`,
      )
      .run(toStatus, reference, ...fromStatuses);
    if (result.changes !== 1) return false;
    booking.status = toStatus;
    booking.seatsNeedRelease = true;
    return true;
  }

  async getBooking(reference) {
    const row = this.#database
      .prepare(`
        SELECT bookings.*, ticket_tiers.event_id
        FROM bookings
        JOIN ticket_tiers ON ticket_tiers.id = bookings.tier_id
        WHERE bookings.reference = ?
      `)
      .get(reference);
    if (!row) return undefined;
    const booking = bookingFromRow(row);
    this.#store.bookingsByReference.set(reference, booking);
    return booking;
  }

  async listBookings() {
    return [...this.#store.bookingsByReference.values()];
  }

  async checkInBooking(reference, checkedInAt, checkedInBy) {
    const result = this.#database
      .prepare(`
        UPDATE bookings
        SET status = 'checked_in', checked_in_at = ?, checked_in_by = ?
        WHERE reference = ? AND status IN ('paid', 'CONFIRMED')
          AND checked_in_at IS NULL
      `)
      .run(checkedInAt, checkedInBy ?? null, reference);
    const booking = this.#store.bookingsByReference.get(reference);
    if (result.changes === 1 && booking) {
      booking.status = "checked_in";
      booking.checkedInAt = checkedInAt;
      if (checkedInBy) booking.checkedInBy = checkedInBy;
    }
    const row = this.#database
      .prepare("SELECT checked_in_at FROM bookings WHERE reference = ?")
      .get(reference);
    return {
      checkedIn: result.changes === 1,
      checkedInAt: row?.checked_in_at,
    };
  }

  async addNotification(notification) {
    this.#database.prepare(`
      INSERT INTO notifications (id, user_id, type, title, message, href, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      notification.id,
      notification.userId,
      notification.type,
      notification.title,
      notification.message,
      notification.href,
      notification.createdAt,
    );
    return notification;
  }

  async listNotifications(userId) {
    return this.#database.prepare(`
      SELECT id, user_id AS userId, type, title, message, href,
        created_at AS createdAt, read_at AS readAt
      FROM notifications
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT 100
    `).all(userId);
  }

  async markNotificationRead(userId, notificationId, readAt) {
    const result = this.#database.prepare(`
      UPDATE notifications SET read_at = COALESCE(read_at, ?)
      WHERE id = ? AND user_id = ?
    `).run(readAt, notificationId, userId);
    return result.changes === 1;
  }

  async markAllNotificationsRead(userId, readAt) {
    this.#database.prepare(`
      UPDATE notifications SET read_at = COALESCE(read_at, ?)
      WHERE user_id = ?
    `).run(readAt, userId);
  }

  get domainStore() {
    return this.#store;
  }

  close() {
    this.#database.close();
  }
}

export function createSQLiteRepository(options) {
  return new SQLiteRepository(options);
}
