import { newId } from "../domain/ids.js";
import { clock } from "../lib/clock.js";

export const DEFAULT_OFFER_MS = 15 * 60 * 1000;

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
      tier.available += offer.quantity;
      offers.set(offerId, offer);
    }
  }
  if (!tier || tier.available <= 0) return [];

  const waitlist = getWaitlist(store, eventId, tierId);
  while (waitlist.length) {
    const entry = waitlist[0];
    const activeOffer = [...offers.values()].find(
      (offer) => offer.entryId === entry.id && offer.status === "offered",
    );
    if (activeOffer) return [activeOffer];
    waitlist.shift();
    if (entry.status === "WAITING") {
      const heldQuantity = tier.available;
      tier.available = 0;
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
      entry.status = "OFFERED";
      return [offer];
    }
  }
  return [];
}

export const offerNextWaitlistPerson = expireAndOffer;
export const expireWaitlistOffers = expireAndOffer;

