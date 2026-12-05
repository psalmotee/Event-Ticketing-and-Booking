import { createTursoClient } from "../db/connection.js";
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

/**
 * Async libSQL/Turso-backed repository sharing the same contract as SQLiteRepository.
 */
export class TursoRepository {
  #client;
  #writeQueue = Promise.resolve();
  #store = {
    events: new Map(),
    bookingsByReference: new Map(),
  };

  constructor(client) {
    this.#client = client;
  }

  #enqueueWrite(fn) {
    const run = this.#writeQueue.then(fn);
    this.#writeQueue = run.catch(() => {});
    return run;
  }

  #withWriteTransaction(fn) {
    return this.#enqueueWrite(async () => {
      const tx = await this.#client.transaction("write");
      try {
        return await fn(tx);
      } finally {
        tx.close();
      }
    });
  }

  async init() {
    await this.#loadStore();
    return this;
  }

  get atomicReservations() {
    return true;
  }

  async #queryOne(sql, args = [], executor = this.#client) {
    const result = await executor.execute({
      sql,
      args: args.map((arg) => (arg === undefined ? null : arg)),
    });
    return result.rows[0];
  }

  async #queryAll(sql, args = [], executor = this.#client) {
    const result = await executor.execute({
      sql,
      args: args.map((arg) => (arg === undefined ? null : arg)),
    });
    return result.rows;
  }

  async #run(sql, args = [], executor = this.#client) {
    const normalizedArgs = args.map((arg) => (arg === undefined ? null : arg));
    if (executor !== this.#client) {
      return executor.execute({ sql, args: normalizedArgs });
    }
    return this.#enqueueWrite(() =>
      this.#client.execute({ sql, args: normalizedArgs }),
    );
  }

  async getCurrentTime() {
    const row = await this.#queryOne(SQL.NOW);
    return new Date(row.now);
  }

  async getUserByEmail(email) {
    return userFromRow(await this.#queryOne(SQL.USER_BY_EMAIL, [email]));
  }

  async getUserById(id) {
    return userFromRow(await this.#queryOne(SQL.USER_BY_ID, [id]));
  }

  async createUser(user) {
    const result = await this.#run(SQL.CREATE_USER, [
      user.id,
      user.name,
      user.email,
      user.passwordHash,
      user.role,
    ]);
    if (result.rowsAffected !== 1) throw emailTakenError();
    return user;
  }

  async #loadStore() {
    const [events, tiers, bookings, waitlistEntries, waitlistOffers] =
      await Promise.all([
        this.#queryAll(SQL.ALL_EVENTS),
        this.#queryAll(SQL.ALL_TIERS),
        this.#queryAll(SQL.ALL_BOOKINGS),
        this.#queryAll(SQL.ALL_WAITLIST_ENTRIES),
        this.#queryAll(SQL.ALL_WAITLIST_OFFERS),
      ]);
    hydrateStore(this.#store, {
      events,
      tiers,
      bookings,
      waitlistEntries,
      waitlistOffers,
    });
  }

  async saveEvent(event) {
    await this.#run(SQL.UPSERT_EVENT, eventParams(event));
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
    await this.#run(SQL.UPSERT_TIER, tierParams(tier));
    this.#store.events.get(tier.eventId)?.tiers.set(tier.id, tier);
    return tier;
  }

  async getTier(eventId, tierId) {
    return this.#store.events.get(eventId)?.tiers.get(tierId);
  }

  async holdWaitlistSeats(eventId, tierId, quantity) {
    const tier = await this.getTier(eventId, tierId);
    if (!tier) return false;
    const result = await this.#run(SQL.RESERVE_SEATS, [
      quantity,
      tierId,
      quantity,
    ]);
    const row = await this.#queryOne(SQL.TIER_AVAILABILITY, [tierId]);
    if (row) tier.available = row.capacity - row.sold;
    return result.rowsAffected === 1;
  }

  async releaseWaitlistSeats(eventId, tierId, quantity) {
    const tier = await this.getTier(eventId, tierId);
    if (!tier) throw new DomainError("NOT_FOUND", "Ticket tier not found");
    const result = await this.#run(SQL.RELEASE_SEATS, [
      quantity,
      tierId,
      quantity,
    ]);
    if (result.rowsAffected !== 1) {
      throw new DomainError("INVALID_STATE", "Waitlist seats were not reserved");
    }
    const row = await this.#queryOne(SQL.TIER_AVAILABILITY, [tierId]);
    if (row) tier.available = row.capacity - row.sold;
  }

  async saveBooking(booking) {
    const event = this.#store.events.get(booking.eventId);
    const tier = event?.tiers.get(booking.tierId);
    if (!tier) throw new Error(`Ticket tier not found: ${booking.tierId}`);

    let isNewBooking = false;
    let releasesSeats = false;
    await this.#withWriteTransaction(async (tx) => {
      const existingBooking = await this.#queryOne(
        SQL.BOOKING_STATUS_BY_ID,
        [booking.id],
        tx,
      );
      isNewBooking = !existingBooking;
      releasesSeats = shouldReleaseSeatsOnSave(existingBooking, booking);
      if (isNewBooking && !booking.seatsAlreadyHeld) {
        const reservation = await this.#run(
          SQL.RESERVE_SEATS,
          [booking.quantity, tier.id, booking.quantity],
          tx,
        );
        if (reservation.rowsAffected !== 1) {
          throw new DomainError("SOLD_OUT", "Not enough seats available");
        }
      } else if (releasesSeats) {
        const release = await this.#run(
          SQL.RELEASE_SEATS,
          [booking.quantity, tier.id, booking.quantity],
          tx,
        );
        if (release.rowsAffected !== 1) {
          throw new DomainError(
            "INVALID_STATE",
            "Booking seats were not reserved",
          );
        }
      }
      await this.#run(
        SQL.ENSURE_ATTENDEE_USER,
        [booking.userId, booking.userId],
        tx,
      );
      await this.#run(SQL.UPSERT_BOOKING, bookingParams(booking), tx);
      await tx.commit();
    });

    return applyBookingToStore(this.#store, tier, booking, {
      isNewBooking,
      releasesSeats,
    });
  }

  async cancelBookingQuantity(reference, quantity, options) {
    const updatedRow = await this.#withWriteTransaction(async (tx) => {
      const current = await this.#queryOne(
        SQL.BOOKING_FOR_CANCEL,
        [reference],
        tx,
      );
      const plan = computeCancelPlan(current, quantity, options);
      if (!plan) return null;

      const bookingUpdate = await this.#run(
        SQL.UPDATE_CANCELLED_BOOKING,
        [
          plan.nextQuantity,
          plan.nextAmount,
          plan.status,
          reference,
          current.status,
          current.quantity,
        ],
        tx,
      );
      if (bookingUpdate.rowsAffected !== 1) return null;

      const seatUpdate = await this.#run(
        SQL.RELEASE_SEATS,
        [quantity, current.tier_id, quantity],
        tx,
      );
      if (seatUpdate.rowsAffected !== 1) {
        throw new DomainError("INVALID_STATE", "Booking seats were not reserved");
      }
      await tx.commit();
      return plan.updatedRow;
    });
    if (!updatedRow) return false;

    applyCancelToStore(this.#store, reference, quantity, updatedRow);
    return true;
  }

  async compareAndSetBookingStatus(reference, fromStatuses, toStatus) {
    const booking = this.#store.bookingsByReference.get(reference);
    if (!booking || !fromStatuses.includes(booking.status)) return false;
    const placeholders = fromStatuses.map(() => "?").join(",");
    const result = await this.#run(
      `UPDATE bookings SET status = ? WHERE reference = ? AND status IN (${placeholders})`,
      [toStatus, reference, ...fromStatuses],
    );
    if (result.rowsAffected !== 1) return false;
    booking.status = toStatus;
    booking.seatsNeedRelease = true;
    return true;
  }

  async getBooking(reference) {
    const row = await this.#queryOne(SQL.BOOKING_BY_REFERENCE, [reference]);
    if (!row) return undefined;
    const booking = bookingFromRow(row);
    this.#store.bookingsByReference.set(reference, booking);
    return booking;
  }

  async listBookings() {
    return [...this.#store.bookingsByReference.values()];
  }

  async checkInBooking(reference, checkedInAt, checkedInBy) {
    const result = await this.#run(SQL.CHECK_IN_BOOKING, [
      checkedInAt,
      checkedInBy ?? null,
      reference,
    ]);
    const updated = result.rowsAffected === 1;
    applyCheckInToStore(this.#store, reference, checkedInAt, checkedInBy, updated);
    const row = await this.#queryOne(SQL.BOOKING_CHECKED_IN_AT, [reference]);
    return {
      checkedIn: updated,
      checkedInAt: row?.checked_in_at,
    };
  }

  async addNotification(notification) {
    await this.#run(SQL.ADD_NOTIFICATION, [
      notification.id,
      notification.userId,
      notification.type,
      notification.title,
      notification.message,
      notification.href,
      notification.createdAt,
    ]);
    return notification;
  }

  async listNotifications(userId) {
    const rows = await this.#queryAll(SQL.LIST_NOTIFICATIONS, [userId]);
    return rows.map(notificationFromRow);
  }

  async markNotificationRead(userId, notificationId, readAt) {
    const result = await this.#run(SQL.MARK_NOTIFICATION_READ, [
      readAt,
      notificationId,
      userId,
    ]);
    return result.rowsAffected === 1;
  }

  async markAllNotificationsRead(userId, readAt) {
    await this.#run(SQL.MARK_ALL_NOTIFICATIONS_READ, [readAt, userId]);
  }

  async saveWaitlistEntry(entry) {
    await this.#withWriteTransaction(async (tx) => {
      await this.#run(
        SQL.ENSURE_ATTENDEE_USER,
        [entry.userId, entry.userId],
        tx,
      );
      await this.#run(
        SQL.UPSERT_WAITLIST_ENTRY,
        waitlistEntryParams(entry),
        tx,
      );
      await tx.commit();
    });
    this.#store.waitlistEntries ??= new Map();
    this.#store.waitlistEntries.set(entry.id, entry);
    return entry;
  }

  async saveWaitlistOffer(offer) {
    await this.#withWriteTransaction(async (tx) => {
      await this.#run(
        SQL.ENSURE_ATTENDEE_USER,
        [offer.userId, offer.userId],
        tx,
      );
      await this.#run(
        SQL.UPSERT_WAITLIST_OFFER,
        waitlistOfferParams(offer),
        tx,
      );
      await tx.commit();
    });
    this.#store.waitlistOffers ??= new Map();
    this.#store.waitlistOffers.set(offer.id, offer);
    return offer;
  }

  get domainStore() {
    return this.#store;
  }

  close() {
    this.#client.close();
  }
}

export async function createTursoRepository(options = {}) {
  const client = options.client ?? (await createTursoClient(options));
  return new TursoRepository(client).init();
}
