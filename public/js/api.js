import { getToken } from "./session.js";

async function request(path, { method = "GET", body } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = response.status === 204 ? undefined : await response.json();
  if (!response.ok) {
    const error = new Error(result?.error?.message ?? "The request failed");
    error.code = result?.error?.code ?? "REQUEST_FAILED";
    throw error;
  }
  return result;
}

export async function listEvents(criteria = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(criteria)) {
    if (value !== undefined && value !== "") {
      query.set(key === "sortBy" ? "sort" : key, String(value));
    }
  }
  return request(`/api/events${query.size ? `?${query}` : ""}`);
}

export async function getEvent(eventId) {
  const events = await listEvents();
  const event = events.find((item) => item.id === eventId);
  if (!event) {
    const error = new Error("Event not found");
    error.code = "NOT_FOUND";
    throw error;
  }
  return event;
}

export function createBooking(details) {
  return request("/api/bookings", { method: "POST", body: details });
}

export function pay(bookingOrReference, payment = {}) {
  const reference = typeof bookingOrReference === "string"
    ? bookingOrReference
    : bookingOrReference.reference;
  const cardNumber = String(payment.cardNumber ?? "").replace(/\s/g, "");
  return request(`/api/bookings/${encodeURIComponent(reference)}/pay`, {
    method: "POST",
    body: { decline: payment.decline === true || cardNumber.endsWith("0002") },
  });
}

export function listMyBookings() {
  return request("/api/bookings");
}

export function cancelBooking(reference) {
  return request(`/api/bookings/${encodeURIComponent(reference)}/cancel`, {
    method: "POST",
  });
}

export function previewRefund(reference) {
  return request(`/api/bookings/${encodeURIComponent(reference)}/refund-preview`);
}

export function joinWaitlist(details) {
  return request("/api/waitlist", { method: "POST", body: details });
}

export function listWaitlistOffers() {
  return request("/api/waitlist/offers");
}

export function acceptWaitlistOffer(offerId) {
  return request(`/api/waitlist/offers/${encodeURIComponent(offerId)}/accept`, {
    method: "POST",
  });
}

export function createEvent(details) {
  return request("/api/events", { method: "POST", body: details });
}

export function addTier(eventId, details) {
  return request(`/api/events/${encodeURIComponent(eventId)}/tiers`, {
    method: "POST",
    body: details,
  });
}

export function publishEvent(eventId) {
  return request(`/api/events/${encodeURIComponent(eventId)}/publish`, {
    method: "POST",
  });
}

export function listMyEvents() {
  return request("/api/organizer/events");
}
