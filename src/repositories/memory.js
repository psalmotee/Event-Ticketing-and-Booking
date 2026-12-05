export class MemoryRepository {
  #store = {
    events: new Map(),
    bookingsByReference: new Map(),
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
    this.#store.bookingsByReference.set(booking.reference, booking);
    return booking;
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
