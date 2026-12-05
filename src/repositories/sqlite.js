import { createDatabase } from "../db/connection.js";
import { DomainError } from "../domain/errors.js";
import {
  SQL,
  applyBookingToStore,
  applyCancelToStore,
  applyCheckInToStore,
  bookingFromRow,
  bookingParams,
  computeCancelPlan,
  emailTakenError,
  eventParams,
  hydrateStore,
  notificationFromRow,
  shouldReleaseSeatsOnSave,
  tierParams,
  userFromRow,
  waitlistEntryParams,
  waitlistOfferParams,
} from "./sqlShared.js";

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
    const row = this.#database.prepare(SQL.NOW).get();
    return new Date(row.now);
  }

  async getUserByEmail(email) {
    return userFromRow(this.#database.prepare(SQL.USER_BY_EMAIL).get(email));
  }

  async getUserById(id) {
    return userFromRow(this.#database.prepare(SQL.USER_BY_ID).get(id));
  }

  async createUser(user) {
    const result = this.#database
      .prepare(SQL.CREATE_USER)
      .run(user.id, user.name, user.email, user.passwordHash, user.role);
    if (result.changes !== 1) throw emailTakenError();
    return user;
  }

  #loadStore() {
    hydrateStore(this.#store, {
      events: this.#database.prepare(SQL.ALL_EVENTS).all(),
      tiers: this.#database.prepare(SQL.ALL_TIERS).all(),
      bookings: this.#database.prepare(SQL.ALL_BOOKINGS).all(),
      waitlistEntries: this.#database
        .prepare(SQL.ALL_WAITLIST_ENTRIES)
        .all(),
      waitlistOffers: this.#database
        .prepare(SQL.ALL_WAITLIST_OFFERS)
        .all(),
    });
  }

  async saveEvent(event) {
    this.#database.prepare(SQL.UPSERT_EVENT).run(...eventParams(event));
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
    this.#database.prepare(SQL.UPSERT_TIER).run(...tierParams(tier));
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
      .prepare(SQL.RESERVE_SEATS)
      .run(quantity, tierId, quantity);
    const row = this.#database.prepare(SQL.TIER_AVAILABILITY).get(tierId);
    if (row) tier.available = row.capacity - row.sold;
    return result.changes === 1;
  }

  async releaseWaitlistSeats(eventId, tierId, quantity) {
    const tier = await this.getTier(eventId, tierId);
    if (!tier) throw new DomainError("NOT_FOUND", "Ticket tier not found");
    const result = this.#database
      .prepare(SQL.RELEASE_SEATS)
      .run(quantity, tierId, quantity);
    if (result.changes !== 1) {
      throw new DomainError("INVALID_STATE", "Waitlist seats were not reserved");
    }
    const row = this.#database.prepare(SQL.TIER_AVAILABILITY).get(tierId);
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
        .prepare(SQL.BOOKING_STATUS_BY_ID)
        .get(booking.id);
      isNewBooking = !existingBooking;
      releasesSeats = shouldReleaseSeatsOnSave(existingBooking, booking);
      if (isNewBooking && !booking.seatsAlreadyHeld) {
        const reservation = this.#database
          .prepare(SQL.RESERVE_SEATS)
          .run(booking.quantity, tier.id, booking.quantity);
        if (reservation.changes !== 1) {
          throw new DomainError("SOLD_OUT", "Not enough seats available");
        }
      } else if (releasesSeats) {
        const release = this.#database
          .prepare(SQL.RELEASE_SEATS)
          .run(booking.quantity, tier.id, booking.quantity);
        if (release.changes !== 1) {
          throw new DomainError(
            "INVALID_STATE",
            "Booking seats were not reserved",
          );
        }
      }
      this.#database
        .prepare(SQL.ENSURE_ATTENDEE_USER)
        .run(booking.userId, booking.userId);
      this.#database
        .prepare(SQL.UPSERT_BOOKING)
        .run(...bookingParams(booking));
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }

    return applyBookingToStore(this.#store, tier, booking, {
      isNewBooking,
      releasesSeats,
    });
  }

  async cancelBookingQuantity(reference, quantity, options) {
    let updatedRow;
    this.#database.exec("BEGIN");
    try {
      const current = this.#database
        .prepare(SQL.BOOKING_FOR_CANCEL)
        .get(reference);
      const plan = computeCancelPlan(current, quantity, options);
      if (!plan) {
        this.#database.exec("ROLLBACK");
        return false;
      }

      const bookingUpdate = this.#database
        .prepare(SQL.UPDATE_CANCELLED_BOOKING)
        .run(
          plan.nextQuantity,
          plan.nextAmount,
          plan.status,
          reference,
          current.status,
          current.quantity,
        );
      if (bookingUpdate.changes !== 1) {
        this.#database.exec("ROLLBACK");
        return false;
      }
      const seatUpdate = this.#database
        .prepare(SQL.RELEASE_SEATS)
        .run(quantity, current.tier_id, quantity);
      if (seatUpdate.changes !== 1) {
        throw new DomainError("INVALID_STATE", "Booking seats were not reserved");
      }
      updatedRow = plan.updatedRow;
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }

    applyCancelToStore(this.#store, reference, quantity, updatedRow);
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
      .prepare(SQL.BOOKING_BY_REFERENCE)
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
      .prepare(SQL.CHECK_IN_BOOKING)
      .run(checkedInAt, checkedInBy ?? null, reference);
    const updated = result.changes === 1;
    applyCheckInToStore(this.#store, reference, checkedInAt, checkedInBy, updated);
    const row = this.#database
      .prepare(SQL.BOOKING_CHECKED_IN_AT)
      .get(reference);
    return {
      checkedIn: updated,
      checkedInAt: row?.checked_in_at,
    };
  }

  async addNotification(notification) {
    this.#database
      .prepare(SQL.ADD_NOTIFICATION)
      .run(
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
    return this.#database
      .prepare(SQL.LIST_NOTIFICATIONS)
      .all(userId)
      .map(notificationFromRow);
  }

  async markNotificationRead(userId, notificationId, readAt) {
    const result = this.#database
      .prepare(SQL.MARK_NOTIFICATION_READ)
      .run(readAt, notificationId, userId);
    return result.changes === 1;
  }

  async markAllNotificationsRead(userId, readAt) {
    this.#database
      .prepare(SQL.MARK_ALL_NOTIFICATIONS_READ)
      .run(readAt, userId);
  }

  async saveWaitlistEntry(entry) {
    this.#database
      .prepare(SQL.ENSURE_ATTENDEE_USER)
      .run(entry.userId, entry.userId);
    this.#database
      .prepare(SQL.UPSERT_WAITLIST_ENTRY)
      .run(...waitlistEntryParams(entry));
    this.#store.waitlistEntries ??= new Map();
    this.#store.waitlistEntries.set(entry.id, entry);
    return entry;
  }

  async saveWaitlistOffer(offer) {
    this.#database
      .prepare(SQL.ENSURE_ATTENDEE_USER)
      .run(offer.userId, offer.userId);
    this.#database
      .prepare(SQL.UPSERT_WAITLIST_OFFER)
      .run(...waitlistOfferParams(offer));
    this.#store.waitlistOffers ??= new Map();
    this.#store.waitlistOffers.set(offer.id, offer);
    return offer;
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
