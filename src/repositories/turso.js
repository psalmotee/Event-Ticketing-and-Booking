import { createTursoClient } from "../db/connection.js";
import { DomainError } from "../domain/errors.js";
import { newId, newReference } from "../domain/ids.js";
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
  ticketAttendeeHistoryFromRow,
  ticketFromRow,
  ticketStatusForBooking,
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
      await this.#ensureTicketRows(booking, tx);
      const ticketStatus = ticketStatusForBooking(booking.status);
      if (ticketStatus === "paid") {
        await this.#run(SQL.UPDATE_PENDING_TICKETS, [ticketStatus, booking.reference], tx);
      } else if (["cancelled", "refunded"].includes(ticketStatus)) {
        await this.#run(SQL.UPDATE_ACTIVE_TICKETS, [ticketStatus, booking.reference], tx);
      }
      await tx.commit();
    });

    return applyBookingToStore(this.#store, tier, booking, {
      isNewBooking,
      releasesSeats,
    });
  }

  async #ensureTicketRows(booking, executor = this.#client) {
    const rows = await this.#queryAll(
      SQL.TICKETS_FOR_BOOKING,
      [booking.reference],
      executor,
    );
    const positions = new Set(rows.map((row) => row.position));
    const ticketStatus = ticketStatusForBooking(booking.status);
    for (let position = 1; position <= booking.quantity; position += 1) {
      if (positions.has(position)) continue;
      let inserted = false;
      for (let attempt = 0; attempt < 5 && !inserted; attempt += 1) {
        const result = await this.#run(SQL.INSERT_TICKET, [
          newId(),
          booking.reference,
          position,
          newReference(),
          ticketStatus,
        ], executor);
        inserted = result.rowsAffected === 1;
      }
      if (!inserted) {
        throw new Error(`Could not create ticket ${position} for booking ${booking.reference}`);
      }
    }
  }

  async ensureTicketsForBooking(booking) {
    await this.#withWriteTransaction(async (tx) => {
      await this.#ensureTicketRows(booking, tx);
      await tx.commit();
    });
  }

  async getTicketsForBooking(reference) {
    return (await this.#queryAll(SQL.TICKETS_FOR_BOOKING, [reference]))
      .map(ticketFromRow);
  }

  async getTicketById(id) {
    return ticketFromRow(await this.#queryOne(SQL.TICKET_BY_ID, [id]));
  }

  async getTicketByCode(code) {
    return ticketFromRow(await this.#queryOne(SQL.TICKET_BY_CODE, [code]));
  }

  async getOrCreateTicketShareToken(id, bookingReference, candidateToken) {
    return this.#withWriteTransaction(async (tx) => {
      await this.#run(SQL.SET_TICKET_SHARE_TOKEN, [
        candidateToken,
        id,
        bookingReference,
      ], tx);
      const row = await this.#queryOne(
        SQL.TICKET_SHARE_TOKEN,
        [id, bookingReference],
        tx,
      );
      await tx.commit();
      return row?.share_token;
    });
  }

  async getTicketByShareToken(token) {
    const row = await this.#queryOne(SQL.PUBLIC_TICKET_BY_SHARE_TOKEN, [token]);
    if (!row) return undefined;
    return {
      ...ticketFromRow(row),
      eventTitle: row.event_title,
      eventDate: row.event_date ?? undefined,
      eventVenue: row.event_venue ?? undefined,
      tierName: row.tier_name,
    };
  }

  async updateTicketAttendeeDetails(id, bookingReference, details, changedBy, changedAt) {
    return this.#withWriteTransaction(async (tx) => {
      const current = ticketFromRow(
        await this.#queryOne(SQL.TICKET_BY_ID, [id], tx),
      );
      if (
        !current
        || current.bookingReference !== bookingReference
        || !["pending", "paid"].includes(current.status)
        || current.checkedInAt
      ) {
        await tx.commit();
        return false;
      }
      if (
        current.attendeeName === details.attendeeName
        && current.attendeeEmail === details.attendeeEmail
        && current.attendeePhone === details.attendeePhone
      ) {
        await tx.commit();
        return true;
      }
      const result = await this.#run(SQL.UPDATE_TICKET_ATTENDEE, [
        details.attendeeName ?? null,
        details.attendeeEmail ?? null,
        details.attendeePhone ?? null,
        id,
        bookingReference,
      ], tx);
      if (result.rowsAffected !== 1) {
        await tx.commit();
        return false;
      }
      await this.#run(SQL.INSERT_TICKET_ATTENDEE_HISTORY, [
        newId(),
        id,
        changedBy,
        current.attendeeName ?? null,
        current.attendeeEmail ?? null,
        current.attendeePhone ?? null,
        details.attendeeName ?? null,
        details.attendeeEmail ?? null,
        details.attendeePhone ?? null,
        changedAt,
      ], tx);
      await tx.commit();
      return true;
    });
  }

  async getTicketAttendeeHistory(ticketId) {
    return (await this.#queryAll(SQL.TICKET_ATTENDEE_HISTORY, [ticketId]))
      .map(ticketAttendeeHistoryFromRow);
  }

  async checkInTicket(id, checkedInAt, checkedInBy) {
    return this.#withWriteTransaction(async (tx) => {
      const result = await this.#run(SQL.CHECK_IN_TICKET, [
        checkedInAt,
        checkedInBy ?? null,
        id,
      ], tx);
      const row = await this.#queryOne(SQL.TICKET_CHECKED_IN_AT, [id], tx);
      const ticket = await this.#queryOne(SQL.TICKET_BY_ID, [id], tx);
      if (result.rowsAffected === 1 && ticket) {
        const completed = await this.#run(SQL.MARK_BOOKING_CHECKED_IN, [
          checkedInAt,
          checkedInBy ?? null,
          ticket.booking_reference,
          ticket.booking_reference,
        ], tx);
        if (completed.rowsAffected === 1) {
          const booking = this.#store.bookingsByReference.get(ticket.booking_reference);
          if (booking) {
            booking.status = "checked_in";
            booking.checkedInAt = checkedInAt;
            if (checkedInBy) booking.checkedInBy = checkedInBy;
          }
        }
      }
      await tx.commit();
      return { checkedIn: result.rowsAffected === 1, checkedInAt: row?.checked_in_at };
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

      await this.#ensureTicketRows({
        reference,
        quantity: current.quantity,
        status: current.status,
      }, tx);
      await this.#run(SQL.CANCEL_BOOKING_TICKETS, [
        options.finalStatus,
        reference,
        quantity,
      ], tx);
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
