import { DomainError } from "../domain/errors.js";
import { newId } from "../domain/ids.js";
import { clock } from "../lib/clock.js";
import {
  DEFAULT_OFFER_MS,
  expireAndOffer,
  getOffers,
  getWaitlist,
} from "./seatService.js";

export async function joinWaitlistService(
  repository,
  userId,
  { eventId, tierId } = {},
) {
  const event = await repository.getEvent(eventId);
  const tier = event?.tiers.get(tierId);
  if (!tier) throw new DomainError("NOT_FOUND", "Ticket tier not found");
  if (tier.available > 0) {
    throw new DomainError("NOT_SOLD_OUT", "The tier still has seats available");
  }
  const waitlist = getWaitlist(repository.domainStore, eventId, tierId);
  if (waitlist.some((entry) => entry.userId === userId)) {
    throw new DomainError("ALREADY_ON_WAITLIST", "You are already on the waitlist");
  }
  const entry = {
    id: newId(),
    eventId,
    tierId,
    userId,
    status: "WAITING",
  };
  waitlist.push(entry);
  return entry;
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
  if (offer.status !== "offered" || activeClock.now().getTime() >= new Date(offer.expiresAt).getTime()) {
    await expireAndOffer({
      repository,
      eventId: offer.eventId,
      tierId: offer.tierId,
      offerMs: DEFAULT_OFFER_MS,
      clock: activeClock,
    });
    throw new DomainError("OFFER_EXPIRED", "The waitlist offer has expired");
  }
  offer.status = "accepted";
  return offer;
}

export const joinWaitlist = joinWaitlistService;
export const acceptWaitlistOffer = acceptOfferService;
