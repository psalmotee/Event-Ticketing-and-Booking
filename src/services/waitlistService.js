import { DomainError } from "../domain/errors.js";
import { newId } from "../domain/ids.js";
import { clock } from "../lib/clock.js";
import {
  createBookingDraft,
  MAX_TICKETS_PER_BOOKING,
} from "../domain/inventory.js";
import { HOLD_TIME_MS } from "./bookingService.js";
import {
  DEFAULT_OFFER_MS,
  expireAndOffer,
  getOffers,
  getWaitlist,
  releaseSeats,
} from "./seatService.js";
import { createNotification } from "./notificationService.js";

export async function joinWaitlistService(
  repository,
  userId,
  request = {},
) {
  const { eventId, tierId } = request;
  const quantity = request.requestedQuantity ?? request.quantity ?? 1;
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_TICKETS_PER_BOOKING
  ) {
    throw new DomainError(
      "VALIDATION",
      `Waitlist quantity must be between 1 and ${MAX_TICKETS_PER_BOOKING}`,
    );
  }
  const event = await repository.getEvent(eventId);
  const tier = event?.tiers.get(tierId);
  if (!tier) throw new DomainError("NOT_FOUND", "Ticket tier not found");
  if (tier.available > 0) {
    throw new DomainError("NOT_SOLD_OUT", "The tier still has seats available");
  }
  const waitlist = getWaitlist(repository.domainStore, eventId, tierId);
  const alreadyActive =
    waitlist.some((entry) => entry.userId === userId) ||
    [...(repository.domainStore.waitlistEntries?.values() ?? [])].some(
      (entry) =>
        entry.tierId === tierId &&
        entry.userId === userId &&
        ["WAITING", "OFFERED"].includes(entry.status),
    );
  if (alreadyActive) {
    throw new DomainError("ALREADY_ON_WAITLIST", "You are already on the waitlist");
  }
  const entry = {
    id: newId(),
    eventId,
    tierId,
    userId,
    quantity,
    requestedQuantity: quantity,
    status: "WAITING",
    createdAt: clock.now().toISOString(),
  };
  repository.domainStore.waitlistEntries ??= new Map();
  repository.domainStore.waitlistEntries.set(entry.id, entry);
  waitlist.push(entry);
  await repository.saveWaitlistEntry?.(entry);
  await createNotification(repository, {
    userId,
    type: "waitlist_joined",
    title: "You joined the waitlist",
    message: `You are in line for up to ${quantity} ticket${quantity === 1 ? "" : "s"} for ${event.title ?? event.name} — ${tier.name}.`,
    href: "/waitlist.html",
  });
  return entry;
}

export async function listUserWaitlistService(repository, userId) {
  const offers = getOffers(repository.domainStore);
  const rows = [];
  const events = new Map((await repository.listEvents()).map((event) => [event.id, event]));
  for (const entry of repository.domainStore.waitlistEntries?.values() ?? []) {
    if (entry.userId !== userId || entry.status === "CANCELLED") continue;
    const event = events.get(entry.eventId);
    const tier = event?.tiers.get(entry.tierId);
    if (!event || !tier) continue;
    const offer = [...offers.values()].find((item) => item.entryId === entry.id);
    const queue = getWaitlist(repository.domainStore, event.id, tier.id);
    const queueIndex = queue.findIndex((item) => item.id === entry.id);
    rows.push({
      waitlistId: entry.id,
      eventId: event.id,
      eventTitle: event.title ?? event.name,
      eventCity: event.city,
      eventVenue: event.venue,
      eventDate: event.date,
      tierId: tier.id,
      tierName: tier.name,
      requestedQuantity: entry.requestedQuantity ?? entry.quantity ?? 1,
      offerQuantity: offer?.quantity,
      status: offer?.status ?? entry.status.toLowerCase(),
      queuePosition: entry.status === "WAITING" && queueIndex >= 0
        ? queueIndex + 1
        : null,
      offerId: offer?.id,
      bookingReference: offer?.bookingReference,
      expiresAt: offer?.expiresAt,
    });
  }
  return rows.sort((left, right) => (
    left.eventTitle.localeCompare(right.eventTitle)
    || left.tierName.localeCompare(right.tierName)
  ));
}

export async function cancelWaitlistService(
  repository,
  userId,
  waitlistId,
  activeClock = clock,
) {
  const entry = repository.domainStore.waitlistEntries?.get(waitlistId);
  if (!entry || entry.userId !== userId) {
    throw new DomainError("NOT_FOUND", "Waitlist entry not found");
  }
  if (!["WAITING", "OFFERED"].includes(entry.status)) {
    throw new DomainError("INVALID_STATE", "This waitlist entry can no longer be cancelled");
  }
  const event = await repository.getEvent(entry.eventId);
  const tier = event?.tiers.get(entry.tierId);
  if (!event || !tier) {
    throw new DomainError("NOT_FOUND", "Waitlist event or ticket tier not found");
  }

  const queue = getWaitlist(repository.domainStore, entry.eventId, entry.tierId);
  const queueIndex = queue.findIndex((item) => item.id === entry.id);
  if (queueIndex >= 0) queue.splice(queueIndex, 1);
  const offer = [...getOffers(repository.domainStore).values()].find(
    (item) => item.entryId === entry.id && item.status === "offered",
  );
  entry.status = "CANCELLED";
  await repository.saveWaitlistEntry?.(entry);
  if (offer) {
    offer.status = "cancelled";
    await repository.saveWaitlistOffer?.(offer);
    if (repository.atomicReservations) {
      await repository.releaseWaitlistSeats(
        entry.eventId,
        entry.tierId,
        offer.quantity,
      );
    }
    await releaseSeats({
      repository,
      eventId: entry.eventId,
      tierId: entry.tierId,
      quantity: offer.quantity,
      activeClock,
    });
  } else {
    await expireAndOffer({
      repository,
      eventId: entry.eventId,
      tierId: entry.tierId,
      clock: activeClock,
    });
  }
  await createNotification(repository, {
    userId,
    type: "waitlist_cancelled",
    title: offer ? "Waitlist offer declined" : "You left the waitlist",
    message: offer
      ? "Your offered tickets were released to the next person in line."
      : `You left the waitlist for ${event.title ?? event.name} — ${tier.name}.`,
    href: "/waitlist.html",
  });
  return {
    waitlistId: entry.id,
    eventId: entry.eventId,
    tierId: entry.tierId,
    status: "cancelled",
  };
}

export async function acceptOfferService(
  repository,
  userId,
  offerId,
  activeClock = clock,
) {
  const offers = getOffers(repository.domainStore);
  const offer = offers.get(offerId);
  if (!offer) throw new DomainError("NOT_FOUND", "Waitlist offer not found");
  if (offer.userId !== userId) throw new DomainError("FORBIDDEN", "This offer belongs to another user");
  if (offer.status !== "offered") {
    throw new DomainError("INVALID_STATE", "This waitlist offer has already been claimed");
  }
  const event = await repository.getEvent(offer.eventId);
  if (offer.status !== "offered") {
    throw new DomainError("INVALID_STATE", "This waitlist offer has already been claimed");
  }
  if (activeClock.now().getTime() >= new Date(offer.expiresAt).getTime()) {
    await expireAndOffer({
      repository,
      eventId: offer.eventId,
      tierId: offer.tierId,
      offerMs: DEFAULT_OFFER_MS,
      clock: activeClock,
    });
    throw new DomainError("OFFER_EXPIRED", "The waitlist offer has expired");
  }
  const tier = event?.tiers.get(offer.tierId);
  if (!event || !tier || !event.published || offer.quantity < 1) {
    throw new DomainError("BOOKING_EXPIRED", "This ticket offer is no longer available");
  }

  offer.status = "claiming";
  const entry = repository.domainStore.waitlistEntries?.get(offer.entryId);
  if (entry) entry.status = "CLAIMING";
  const quantity = offer.quantity;
  let booking;
  try {
    booking = createBookingDraft(repository.domainStore, {
      eventId: offer.eventId,
      tierId: offer.tierId,
      quantity,
      customerName: userId,
    });
    booking.userId = userId;
    booking.amountCents = booking.priceCents;
    booking.status = "pending";
    booking.createdAt = activeClock.now().toISOString();
    booking.expiresAt = new Date(
      activeClock.now().getTime() + HOLD_TIME_MS,
    ).toISOString();
    booking.seatsAlreadyHeld = true;
    await repository.saveBooking(booking);
  } catch (error) {
    offer.status = "offered";
    if (entry) entry.status = "OFFERED";
    throw error;
  }

  delete booking.seatsAlreadyHeld;
  offer.status = "accepted";
  offer.bookingReference = booking.reference;
  if (entry) entry.status = "ACCEPTED";
  await repository.saveWaitlistOffer?.(offer);
  if (entry) await repository.saveWaitlistEntry?.(entry);
  tier.available += offer.quantity - quantity;
  await createNotification(repository, {
    userId,
    type: "waitlist_offer_claimed",
    title: "Offer claimed",
    message: quantity === 1
      ? "Your ticket is reserved. Complete payment within 15 minutes."
      : `Your ${quantity} tickets are reserved. Complete payment within 15 minutes.`,
    href: "/tickets.html",
  });
  await createNotification(repository, {
    userId: event.organizerId,
    type: "waitlist_booking_created",
    title: "Waitlist offer claimed",
    message: `A waitlisted ticket for ${event.title ?? event.name} was claimed and is awaiting payment.`,
    href: "/organizer.html",
  });
  await expireAndOffer({
    repository,
    eventId: offer.eventId,
    tierId: offer.tierId,
    offerMs: DEFAULT_OFFER_MS,
    clock: activeClock,
  });
  return booking;
}

export const joinWaitlist = joinWaitlistService;
export const acceptWaitlistOffer = acceptOfferService;
