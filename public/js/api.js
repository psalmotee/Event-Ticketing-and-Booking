import { getToken } from "./session.js";

async function request(path, { method = "GET", body, responseType = "json" } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const result = await response.json();
    const error = new Error(result?.error?.message ?? "The request failed");
    error.code = result?.error?.code ?? "REQUEST_FAILED";
    throw error;
  }
  if (response.status === 204) return undefined;
  return responseType === "blob" ? response.blob() : response.json();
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

export function updateTicketAttendee(reference, ticketId, attendeeDetails) {
  return request(
    `/api/bookings/${encodeURIComponent(reference)}/tickets/${encodeURIComponent(ticketId)}`,
    {
      method: "PATCH",
      body: attendeeDetails,
    },
  );
}

export function downloadTicketPdf(reference, ticketId) {
  return request(
    `/api/bookings/${encodeURIComponent(reference)}/tickets/${encodeURIComponent(ticketId)}/pdf`,
    { responseType: "blob" },
  );
}

export function createTicketShareLink(reference, ticketId) {
  return request(
    `/api/bookings/${encodeURIComponent(reference)}/tickets/${encodeURIComponent(ticketId)}/share-link`,
    { method: "POST" },
  );
}

export function listMyWaitlist() {
  return request("/api/waitlist");
}

export function cancelBooking(reference, quantity) {
  return request(`/api/bookings/${encodeURIComponent(reference)}/cancel`, {
    method: "POST",
    body: quantity === undefined ? {} : { quantity },
  });
}

export function previewRefund(reference) {
  return request(`/api/bookings/${encodeURIComponent(reference)}/refund-preview`);
}

export function joinWaitlist(details) {
  const requestedQuantity = details.requestedQuantity ?? details.quantity ?? 1;
  return request("/api/waitlist", {
    method: "POST",
    body: { ...details, quantity: requestedQuantity, requestedQuantity },
  });
}

export function cancelWaitlist(waitlistId) {
  return request(`/api/waitlist/${encodeURIComponent(waitlistId)}/cancel`, {
    method: "POST",
  });
}

export function listWaitlistOffers() {
  return request("/api/waitlist/offers");
}

export function acceptWaitlistOffer(offerId) {
  return request(`/api/waitlist/offers/${encodeURIComponent(offerId)}/accept`, {
    method: "POST",
  });
}

export function checkInTicket(code, eventId) {
  return request("/api/checkin", {
    method: "POST",
    body: { code, eventId },
  });
}

export function listStaffCheckins() {
  return request("/api/staff/checkins");
}

export function createEvent(details) {
  return request("/api/events", { method: "POST", body: details });
}

export function updateEvent(eventId, details) {
  return request(`/api/events/${encodeURIComponent(eventId)}`, {
    method: "PATCH",
    body: details,
  });
}

export function addTier(eventId, details) {
  return request(`/api/events/${encodeURIComponent(eventId)}/tiers`, {
    method: "POST",
    body: details,
  });
}

export function updateTier(eventId, tierId, details) {
  return request(
    `/api/events/${encodeURIComponent(eventId)}/tiers/${encodeURIComponent(tierId)}`,
    { method: "PATCH", body: details },
  );
}

export function publishEvent(eventId) {
  return request(`/api/events/${encodeURIComponent(eventId)}/publish`, {
    method: "POST",
  });
}

export function listMyEvents() {
  return request("/api/organizer/events");
}

export function listOrganizerBookings() {
  return request("/api/organizer/bookings");
}

export function listNotifications() {
  return request("/api/notifications");
}

export function markNotificationRead(notificationId) {
  return request(`/api/notifications/${encodeURIComponent(notificationId)}/read`, {
    method: "POST",
  });
}

export function markAllNotificationsRead() {
  return request("/api/notifications/read-all", { method: "POST" });
}
