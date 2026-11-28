import {
  addTier,
  createEvent,
  listEventSummaries,
  publishEvent,
} from '../domain/inventory.js';
import { searchEvents } from '../domain/eventSearch.js';
import { DomainError } from '../domain/errors.js';

function requireRepository(repository) {
  if (!repository?.domainStore) throw new TypeError('A repository is required');
}

export async function createEventService(repository, details, organizerId) {
  requireRepository(repository);
  const event = createEvent(repository.domainStore, details);
  if (organizerId !== undefined) event.organizerId = organizerId;
  await repository.saveEvent(event);
  return event;
}

function assertEventOwner(event, organizerId) {
  if (organizerId !== undefined && event.organizerId !== organizerId) {
    throw new DomainError('FORBIDDEN', 'You can only change your own events');
  }
}

export async function addTierService(repository, eventId, details, organizerId) {
  requireRepository(repository);
  const event = await repository.getEvent(eventId);
  if (!event) {
    throw new DomainError('NOT_FOUND', `Event not found: ${eventId}`);
  }
  assertEventOwner(event, organizerId);
  const tier = addTier(repository.domainStore, eventId, details);
  await repository.saveTier(tier);
  return tier;
}

export async function publishEventService(repository, eventId, organizerId) {
  requireRepository(repository);
  const existingEvent = await repository.getEvent(eventId);
  if (!existingEvent) {
    throw new DomainError('NOT_FOUND', `Event not found: ${eventId}`);
  }
  assertEventOwner(existingEvent, organizerId);
  const event = publishEvent(repository.domainStore, eventId);
  await repository.saveEvent(event);
  return event;
}

export async function searchEventService(repository, criteria = {}, sortBy = 'date') {
  requireRepository(repository);
  const summaries = listEventSummaries(repository.domainStore);
  return searchEvents(summaries, criteria, sortBy);
}
