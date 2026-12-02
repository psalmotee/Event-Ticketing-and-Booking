export class MemoryRepository {
  #store = {
    events: new Map(),
    bookingsByReference: new Map(),
    usersById: new Map(),
    userIdsByEmail: new Map(),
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

  get domainStore() {
    return this.#store;
  }
}

export function createMemoryRepository() {
  return new MemoryRepository();
}
