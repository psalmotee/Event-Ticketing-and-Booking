export const SQL = {
  NOW: "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now",
  USER_BY_EMAIL:
    "SELECT id, name, email, role, password_hash FROM users WHERE email = ?",
  USER_BY_ID:
    "SELECT id, name, email, role, password_hash FROM users WHERE id = ?",
  CREATE_USER: `INSERT INTO users (id, name, email, password_hash, role)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(email) DO NOTHING`,
  ALL_EVENTS: "SELECT * FROM events",
  ALL_TIERS: "SELECT * FROM ticket_tiers",
  ALL_BOOKINGS: `
    SELECT bookings.*, ticket_tiers.event_id
    FROM bookings
    JOIN ticket_tiers ON ticket_tiers.id = bookings.tier_id
  `,
  UPSERT_EVENT: `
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
  UPSERT_TIER: `
    INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      event_id = excluded.event_id,
      name = excluded.name,
      price_cents = excluded.price_cents,
      capacity = excluded.capacity,
      sold = excluded.sold
  `,
  RESERVE_SEATS:
    "UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity",
  RELEASE_SEATS:
    "UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?",
  TIER_AVAILABILITY: "SELECT capacity, sold FROM ticket_tiers WHERE id = ?",
  BOOKING_STATUS_BY_ID: "SELECT id, status FROM bookings WHERE id = ?",
  ENSURE_ATTENDEE_USER: `
    INSERT INTO users (id, name, role)
    VALUES (?, ?, 'attendee')
    ON CONFLICT(id) DO NOTHING
  `,
  UPSERT_BOOKING: `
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
  BOOKING_FOR_CANCEL: `
    SELECT id, tier_id, quantity, amount_cents, status
    FROM bookings WHERE reference = ?
  `,
  UPDATE_CANCELLED_BOOKING: `
    UPDATE bookings
    SET quantity = ?, amount_cents = ?, status = ?
    WHERE reference = ? AND status = ? AND quantity = ?
  `,
  BOOKING_BY_REFERENCE: `
    SELECT bookings.*, ticket_tiers.event_id
    FROM bookings
    JOIN ticket_tiers ON ticket_tiers.id = bookings.tier_id
    WHERE bookings.reference = ?
  `,
  CHECK_IN_BOOKING: `
    UPDATE bookings
    SET status = 'checked_in', checked_in_at = ?, checked_in_by = ?
    WHERE reference = ? AND status IN ('paid', 'CONFIRMED')
      AND checked_in_at IS NULL
  `,
  BOOKING_CHECKED_IN_AT:
    "SELECT checked_in_at FROM bookings WHERE reference = ?",
  ADD_NOTIFICATION: `
    INSERT INTO notifications (id, user_id, type, title, message, href, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
  LIST_NOTIFICATIONS: `
    SELECT id, user_id AS userId, type, title, message, href,
      created_at AS createdAt, read_at AS readAt
    FROM notifications
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT 100
  `,
  MARK_NOTIFICATION_READ: `
    UPDATE notifications SET read_at = COALESCE(read_at, ?)
    WHERE id = ? AND user_id = ?
  `,
  MARK_ALL_NOTIFICATIONS_READ: `
    UPDATE notifications SET read_at = COALESCE(read_at, ?)
    WHERE user_id = ?
  `,
  ALL_WAITLIST_ENTRIES:
    "SELECT * FROM waitlist_entries ORDER BY created_at ASC, rowid ASC",
  ALL_WAITLIST_OFFERS:
    "SELECT * FROM waitlist_offers ORDER BY offered_at ASC, rowid ASC",
  UPSERT_WAITLIST_ENTRY: `
    INSERT INTO waitlist_entries (
      id, event_id, tier_id, user_id, requested_quantity, status, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      requested_quantity = excluded.requested_quantity,
      status = excluded.status
  `,
  UPSERT_WAITLIST_OFFER: `
    INSERT INTO waitlist_offers (
      id, entry_id, user_id, event_id, tier_id, quantity, status,
      offered_at, expires_at, booking_reference
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      quantity = excluded.quantity,
      status = excluded.status,
      offered_at = excluded.offered_at,
      expires_at = excluded.expires_at,
      booking_reference = excluded.booking_reference
  `,
};

export function eventFromRow(row) {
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

export function tierFromRow(row) {
  return {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    priceCents: row.price_cents,
    capacity: row.capacity,
    available: row.capacity - row.sold,
  };
}

export function bookingFromRow(row) {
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

export function userFromRow(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    passwordHash: row.password_hash,
  };
}

export function notificationFromRow(row) {
  return {
    id: row.id,
    userId: row.userId,
    type: row.type,
    title: row.title,
    message: row.message,
    href: row.href,
    createdAt: row.createdAt,
    readAt: row.readAt,
  };
}

export function waitlistEntryFromRow(row) {
  const requestedQuantity = row.requested_quantity ?? 1;
  const createdAt = row.created_at?.includes(" ")
    ? `${row.created_at.replace(" ", "T")}Z`
    : row.created_at;
  return {
    id: row.id,
    eventId: row.event_id,
    tierId: row.tier_id,
    userId: row.user_id,
    quantity: requestedQuantity,
    requestedQuantity,
    status: row.status,
    createdAt,
  };
}

export function waitlistOfferFromRow(row) {
  return {
    id: row.id,
    entryId: row.entry_id,
    userId: row.user_id,
    eventId: row.event_id,
    tierId: row.tier_id,
    quantity: row.quantity,
    status: row.status,
    offeredAt: row.offered_at,
    expiresAt: row.expires_at,
    ...(row.booking_reference
      ? { bookingReference: row.booking_reference }
      : {}),
  };
}

export function hydrateStore(
  store,
  { events, tiers, bookings, waitlistEntries = [], waitlistOffers = [] },
) {
  store.events.clear();
  store.bookingsByReference.clear();
  store.waitlistEntries ??= new Map();
  store.waitlistEntries.clear();
  store.waitlists ??= new Map();
  store.waitlists.clear();
  store.waitlistOffers ??= new Map();
  store.waitlistOffers.clear();

  for (const row of events) store.events.set(row.id, eventFromRow(row));
  for (const row of tiers) {
    const event = store.events.get(row.event_id);
    if (event) event.tiers.set(row.id, tierFromRow(row));
  }
  for (const row of bookings) {
    store.bookingsByReference.set(row.reference, bookingFromRow(row));
  }
  for (const row of waitlistEntries) {
    const entry = waitlistEntryFromRow(row);
    store.waitlistEntries.set(entry.id, entry);
    if (entry.status === "WAITING") {
      const key = `${entry.eventId}:${entry.tierId}`;
      const queue = store.waitlists.get(key) ?? [];
      queue.push(entry);
      store.waitlists.set(key, queue);
    }
  }
  for (const row of waitlistOffers) {
    const offer = waitlistOfferFromRow(row);
    store.waitlistOffers.set(offer.id, offer);
  }
}

export function waitlistEntryParams(entry) {
  return [
    entry.id,
    entry.eventId,
    entry.tierId,
    entry.userId,
    entry.requestedQuantity ?? entry.quantity ?? 1,
    entry.status,
    entry.createdAt ?? new Date().toISOString(),
  ];
}

export function waitlistOfferParams(offer) {
  return [
    offer.id,
    offer.entryId,
    offer.userId,
    offer.eventId,
    offer.tierId,
    offer.quantity,
    offer.status,
    offer.offeredAt,
    offer.expiresAt,
    offer.bookingReference ?? null,
  ];
}

export function eventParams(event) {
  return [
    event.id,
    event.organizerId ?? null,
    event.title ?? event.name,
    event.city ?? null,
    event.venue ?? null,
    event.date ?? null,
    event.published ? 1 : 0,
  ];
}

export function tierParams(tier) {
  return [
    tier.id,
    tier.eventId,
    tier.name,
    tier.priceCents,
    tier.capacity,
    tier.capacity - tier.available,
  ];
}

export function bookingParams(booking) {
  return [
    booking.id,
    booking.userId,
    booking.tierId,
    booking.reference,
    booking.quantity,
    booking.amountCents ?? booking.priceCents,
    booking.status,
    booking.createdAt ?? new Date().toISOString(),
    booking.expiresAt ?? null,
  ];
}

export function shouldReleaseSeatsOnSave(existingBooking, booking) {
  return Boolean(
    existingBooking &&
      ((["pending", "paid", "CONFIRMED"].includes(existingBooking.status) &&
        ["cancelled", "refunded", "CANCELLED"].includes(booking.status)) ||
        booking.seatsNeedRelease === true),
  );
}

export function computeCancelPlan(
  current,
  quantity,
  { expectedStatus, finalStatus, remainingAmountCents },
) {
  if (
    !current ||
    current.status !== expectedStatus ||
    quantity > current.quantity
  ) {
    return null;
  }
  const remainingQuantity = current.quantity - quantity;
  const status = remainingQuantity === 0 ? finalStatus : current.status;
  const nextQuantity =
    remainingQuantity === 0 ? current.quantity : remainingQuantity;
  const nextAmount =
    remainingQuantity === 0 ? current.amount_cents : remainingAmountCents;
  return {
    status,
    nextQuantity,
    nextAmount,
    updatedRow: {
      ...current,
      quantity: nextQuantity,
      amount_cents: nextAmount,
      status,
    },
  };
}

export function applyBookingToStore(
  store,
  tier,
  booking,
  { isNewBooking, releasesSeats },
) {
  if (isNewBooking && !booking.seatsAlreadyHeld) {
    tier.available -= booking.quantity;
  }
  if (releasesSeats) tier.available += booking.quantity;
  delete booking.seatsNeedRelease;
  store.bookingsByReference.set(booking.reference, booking);
  return booking;
}

export function applyCancelToStore(store, reference, quantity, updatedRow) {
  for (const event of store.events.values()) {
    const tier = event.tiers.get(updatedRow.tier_id);
    if (tier) {
      tier.available += quantity;
      break;
    }
  }
  const booking = store.bookingsByReference.get(reference);
  if (booking) {
    booking.quantity = updatedRow.quantity;
    booking.amountCents = updatedRow.amount_cents;
    booking.priceCents = updatedRow.amount_cents;
    booking.status = updatedRow.status;
    booking.cancelledQuantity = quantity;
  }
}

export function applyCheckInToStore(
  store,
  reference,
  checkedInAt,
  checkedInBy,
  updated,
) {
  const booking = store.bookingsByReference.get(reference);
  if (updated && booking) {
    booking.status = "checked_in";
    booking.checkedInAt = checkedInAt;
    if (checkedInBy) booking.checkedInBy = checkedInBy;
  }
}

export function emailTakenError() {
  const error = new Error("Email is already registered");
  error.code = "EMAIL_TAKEN";
  return error;
}
