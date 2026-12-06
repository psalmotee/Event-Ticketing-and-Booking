import { newId, newReference } from "../domain/ids.js";

export class MemoryRepository {
  #store = {
    events: new Map(),
    bookingsByReference: new Map(),
    ticketsById: new Map(),
    ticketAttendeeHistory: new Map(),
    usersById: new Map(),
    userIdsByEmail: new Map(),
    notifications: new Map(),
  };

  async getUserByEmail(email) {
    const id = this.#store.userIdsByEmail.get(email);
    return id === undefined ? undefined : this.#store.usersById.get(id);
  }

  async getUserById(id) {
    return this.#store.usersById.get(id);
  }

  async createUser(user) {
    if (this.#store.userIdsByEmail.has(user.email)) {
      const error = new Error("Email is already registered");
      error.code = "EMAIL_TAKEN";
      throw error;
    }
    this.#store.usersById.set(user.id, user);
    this.#store.userIdsByEmail.set(user.email, user.id);
    return user;
  }

  async saveEvent(event) {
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
    const event = this.#store.events.get(tier.eventId);
    if (event) event.tiers.set(tier.id, tier);
    return tier;
  }

  async getTier(eventId, tierId) {
    return this.#store.events.get(eventId)?.tiers.get(tierId);
  }

  async saveBooking(booking) {
    const isNewBooking = !this.#store.bookingsByReference.has(booking.reference);
    this.#store.bookingsByReference.set(booking.reference, booking);
    await this.ensureTicketsForBooking(booking);
    if (
      !isNewBooking
      && ["paid", "CONFIRMED", "checked_in"].includes(booking.status)
    ) {
      for (const ticket of this.#store.ticketsById.values()) {
        if (ticket.bookingReference === booking.reference && ticket.status === "pending") {
          ticket.status = "paid";
        }
      }
    } else if (
      !isNewBooking
      && ["cancelled", "refunded", "CANCELLED", "REFUNDED"].includes(booking.status)
    ) {
      const finalStatus = booking.status.toLowerCase();
      for (const ticket of this.#store.ticketsById.values()) {
        if (ticket.bookingReference === booking.reference
          && ["pending", "paid"].includes(ticket.status)) {
          ticket.status = finalStatus;
        }
      }
    }
    return booking;
  }

  async ensureTicketsForBooking(booking) {
    const ticketStatus = ["paid", "CONFIRMED", "checked_in"].includes(booking.status)
      ? "paid"
      : booking.status === "CANCELLED"
        ? "cancelled"
        : booking.status === "REFUNDED"
          ? "refunded"
          : booking.status;
    for (let position = 1; position <= booking.quantity; position += 1) {
      const exists = [...this.#store.ticketsById.values()].some(
        (ticket) => ticket.bookingReference === booking.reference
          && ticket.position === position,
      );
      if (!exists) {
        const id = newId();
        let code;
        do {
          code = newReference();
        } while ([...this.#store.ticketsById.values()]
          .some((ticket) => ticket.code === code));
        this.#store.ticketsById.set(id, {
          id,
          bookingReference: booking.reference,
          position,
          code,
          status: ticketStatus,
        });
      }
    }
  }

  async cancelBookingQuantity(
    reference,
    quantity,
    { expectedStatus, finalStatus, remainingAmountCents },
  ) {
    const booking = this.#store.bookingsByReference.get(reference);
    if (!booking || booking.status !== expectedStatus || quantity > booking.quantity) {
      return false;
    }
    const remainingQuantity = booking.quantity - quantity;
    const ticketsToCancel = [...this.#store.ticketsById.values()]
      .filter((ticket) => ticket.bookingReference === reference
        && ["pending", "paid"].includes(ticket.status))
      .sort((left, right) => left.position - right.position)
      .slice(0, quantity);
    for (const ticket of ticketsToCancel) ticket.status = finalStatus;
    if (remainingQuantity === 0) {
      booking.status = finalStatus;
    } else {
      booking.quantity = remainingQuantity;
      booking.amountCents = remainingAmountCents;
      booking.priceCents = remainingAmountCents;
    }
    booking.cancelledQuantity = quantity;
    return true;
  }

  async compareAndSetBookingStatus(reference, fromStatuses, toStatus) {
    const booking = this.#store.bookingsByReference.get(reference);
    if (!booking || !fromStatuses.includes(booking.status)) return false;
    booking.status = toStatus;
    return true;
  }

  async getBooking(reference) {
    return this.#store.bookingsByReference.get(reference);
  }

  async getTicketsForBooking(reference) {
    return [...this.#store.ticketsById.values()]
      .filter((ticket) => ticket.bookingReference === reference)
      .sort((left, right) => left.position - right.position)
      .map(({ shareToken: _shareToken, ...ticket }) => ticket);
  }

  async getTicketById(id) {
    const ticket = this.#store.ticketsById.get(id);
    if (!ticket) return undefined;
    const { shareToken: _shareToken, ...details } = ticket;
    return details;
  }

  async getTicketByCode(code) {
    return [...this.#store.ticketsById.values()].find((ticket) => ticket.code === code);
  }

  async getOrCreateTicketShareToken(id, bookingReference, candidateToken) {
    const ticket = this.#store.ticketsById.get(id);
    if (
      !ticket
      || ticket.bookingReference !== bookingReference
      || ticket.status !== "paid"
    ) return undefined;
    if (!ticket.shareToken) {
      if ([...this.#store.ticketsById.values()]
        .some((entry) => entry.shareToken === candidateToken)) return undefined;
      ticket.shareToken = candidateToken;
    }
    return ticket.shareToken;
  }

  async getTicketByShareToken(token) {
    const ticket = [...this.#store.ticketsById.values()]
      .find((entry) => entry.shareToken === token && entry.status === "paid");
    if (!ticket) return undefined;
    const booking = this.#store.bookingsByReference.get(ticket.bookingReference);
    const event = booking && this.#store.events.get(booking.eventId);
    const tier = event?.tiers.get(booking.tierId);
    return {
      ...ticket,
      eventTitle: event?.title ?? event?.name,
      eventDate: event?.date,
      eventVenue: event?.venue ?? event?.city,
      tierName: tier?.name,
    };
  }

  async updateTicketAttendeeDetails(id, bookingReference, details, changedBy, changedAt) {
    const ticket = this.#store.ticketsById.get(id);
    if (
      !ticket
      || ticket.bookingReference !== bookingReference
      || !["pending", "paid"].includes(ticket.status)
      || ticket.checkedInAt
    ) return false;
    const previous = {
      name: ticket.attendeeName,
      email: ticket.attendeeEmail,
      phone: ticket.attendeePhone,
    };
    const next = {
      name: details.attendeeName ?? undefined,
      email: details.attendeeEmail ?? undefined,
      phone: details.attendeePhone ?? undefined,
    };
    if (
      previous.name !== next.name
      || previous.email !== next.email
      || previous.phone !== next.phone
    ) {
      for (const [field, value] of [
        ["attendeeName", next.name],
        ["attendeeEmail", next.email],
        ["attendeePhone", next.phone],
      ]) {
        if (value === undefined) delete ticket[field];
        else ticket[field] = value;
      }
      const history = this.#store.ticketAttendeeHistory.get(id) ?? [];
      history.push({
        id: newId(),
        ticketId: id,
        changedByUserId: changedBy,
        previousName: previous.name,
        previousEmail: previous.email,
        previousPhone: previous.phone,
        newName: next.name,
        newEmail: next.email,
        newPhone: next.phone,
        changedAt,
      });
      this.#store.ticketAttendeeHistory.set(id, history);
    }
    return true;
  }

  async getTicketAttendeeHistory(ticketId) {
    return [...(this.#store.ticketAttendeeHistory.get(ticketId) ?? [])];
  }

  async checkInTicket(id, checkedInAt, checkedInBy) {
    const ticket = this.#store.ticketsById.get(id);
    if (!ticket || ticket.status !== "paid" || ticket.checkedInAt) {
      return { checkedIn: false, checkedInAt: ticket?.checkedInAt };
    }
    ticket.checkedInAt = checkedInAt;
    if (checkedInBy) ticket.checkedInBy = checkedInBy;
    const tickets = await this.getTicketsForBooking(ticket.bookingReference);
    const booking = this.#store.bookingsByReference.get(ticket.bookingReference);
    if (booking && tickets.every((entry) => entry.status !== "paid" || entry.checkedInAt)) {
      booking.status = "checked_in";
      booking.checkedInAt = checkedInAt;
      if (checkedInBy) booking.checkedInBy = checkedInBy;
    }
    return { checkedIn: true, checkedInAt };
  }

  async listBookings() {
    return [...this.#store.bookingsByReference.values()];
  }

  async checkInBooking(reference, checkedInAt, checkedInBy) {
    const booking = this.#store.bookingsByReference.get(reference);
    if (!booking || !["paid", "CONFIRMED"].includes(booking.status)) {
      return { checkedIn: false, checkedInAt: booking?.checkedInAt };
    }
    booking.status = "checked_in";
    booking.checkedInAt = checkedInAt;
    if (checkedInBy) booking.checkedInBy = checkedInBy;
    return { checkedIn: true, checkedInAt };
  }

  async addNotification(notification) {
    this.#store.notifications.set(notification.id, notification);
    return notification;
  }

  async listNotifications(userId) {
    return [...this.#store.notifications.values()]
      .filter((notification) => notification.userId === userId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async markNotificationRead(userId, notificationId, readAt) {
    const notification = this.#store.notifications.get(notificationId);
    if (!notification || notification.userId !== userId) return false;
    notification.readAt ??= readAt;
    return true;
  }

  async markAllNotificationsRead(userId, readAt) {
    for (const notification of this.#store.notifications.values()) {
      if (notification.userId === userId) notification.readAt ??= readAt;
    }
  }

  async saveWaitlistEntry(entry) {
    this.#store.waitlistEntries ??= new Map();
    this.#store.waitlistEntries.set(entry.id, entry);
    return entry;
  }

  async saveWaitlistOffer(offer) {
    this.#store.waitlistOffers ??= new Map();
    this.#store.waitlistOffers.set(offer.id, offer);
    return offer;
  }

  get domainStore() {
    return this.#store;
  }
}

export function createMemoryRepository() {
  return new MemoryRepository();
}
