import { newId } from "../domain/ids.js";
import { clock } from "../lib/clock.js";
import { createNotification } from "./notificationService.js";

export const DEFAULT_OFFER_MS = 60 * 60 * 1000;

function stores(repository) {
  return repository.domainStore;
}

export function getWaitlist(store, eventId, tierId) {
  store.waitlists ??= new Map();
  const key = `${eventId}:${tierId}`;
  store.waitlists.get(key) ?? store.waitlists.set(key, []);
  return store.waitlists.get(key);
}

export function getOffers(store) {
  store.waitlistOffers ??= new Map();
  return store.waitlistOffers;
}

export async function releaseSeats({
  repository,
  eventId,
  tierId,
  quantity,
  offerMs = DEFAULT_OFFER_MS,
  activeClock = clock,
}) {
  const event = await repository.getEvent(eventId);
  const tier = event?.tiers.get(tierId);
  if (!tier) return [];
  if (!repository.atomicReservations) tier.available += quantity;
  const store = stores(repository);
  return expireAndOffer({ repository, eventId, tierId, offerMs, clock: activeClock });
}

export async function expireAndOffer({
  repository,
  eventId,
  tierId,
  offerMs = DEFAULT_OFFER_MS,
  clock: activeClock = clock,
}) {
  const store = stores(repository);
  const offers = getOffers(store);
  const event = await repository.getEvent(eventId);
  const tier = event?.tiers.get(tierId);
  if (!tier) return [];
  for (const [offerId, offer] of offers) {
    if (
      offer.eventId === eventId &&
      offer.tierId === tierId &&
      offer.status === "offered" &&
      activeClock.now().getTime() >= new Date(offer.expiresAt).getTime()
    ) {
      offer.status = "expired";
      if (repository.atomicReservations) {
        await repository.releaseWaitlistSeats(eventId, tierId, offer.quantity);
      } else {
        tier.available += offer.quantity;
      }
      const entry = store.waitlistEntries?.get(offer.entryId);
      if (entry) entry.status = "EXPIRED";
      offers.set(offerId, offer);
      await repository.saveWaitlistOffer?.(offer);
      if (entry) await repository.saveWaitlistEntry?.(entry);
      await createNotification(repository, {
        userId: offer.userId,
        type: "waitlist_offer_expired",
        title: "Waitlist offer expired",
        message: "The ticket offer expired and was passed to the next person in line.",
        href: "/waitlist.html",
      });
    }
  }
  if (!tier || tier.available <= 0) return [];

  const waitlist = getWaitlist(store, eventId, tierId);
  const createdOffers = [];
  while (waitlist.length && tier.available > 0) {
    const entry = waitlist[0];
    const activeOffer = [...offers.values()].find(
      (offer) => offer.entryId === entry.id && offer.status === "offered",
    );
    if (activeOffer) {
      createdOffers.push(activeOffer);
      waitlist.shift();
      continue;
    }
    if (entry.status !== "WAITING") {
      waitlist.shift();
      continue;
    }
    if (entry.status === "WAITING") {
      const requestedQuantity = entry.requestedQuantity ?? entry.quantity ?? 1;
      const heldQuantity = Math.min(requestedQuantity, tier.available);
      if (repository.atomicReservations) {
        const reserved = await repository.holdWaitlistSeats(
          eventId,
          tierId,
          heldQuantity,
        );
        if (!reserved) return createdOffers;
      } else {
        if (tier.available < heldQuantity) return createdOffers;
        tier.available -= heldQuantity;
      }
      waitlist.shift();
      const offer = {
        id: newId(),
        entryId: entry.id,
        userId: entry.userId,
        eventId,
        tierId,
        quantity: heldQuantity,
        status: "offered",
        offeredAt: activeClock.now().toISOString(),
        expiresAt: new Date(activeClock.now().getTime() + offerMs).toISOString(),
      };
      offers.set(offer.id, offer);
      createdOffers.push(offer);
      entry.status = "OFFERED";
      await repository.saveWaitlistEntry?.(entry);
      await repository.saveWaitlistOffer?.(offer);
      await createNotification(repository, {
        userId: entry.userId,
        type: "waitlist_offer",
        title: "A ticket is available",
        message: `An offer for ${heldQuantity} ticket${heldQuantity === 1 ? "" : "s"} is available. You requested up to ${requestedQuantity}; claim within one hour.`,
        href: "/waitlist.html",
      });
    }
  }
  return createdOffers;
}

export const offerNextWaitlistPerson = expireAndOffer;
export const expireWaitlistOffers = expireAndOffer;

