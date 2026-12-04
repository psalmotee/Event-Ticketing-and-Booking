import {
  addTier,
  createEvent,
  listMyEvents,
  listOrganizerBookings,
  publishEvent,
  updateEvent,
  updateTier,
} from "../api.js";
import { clearSession, loadCurrentUser } from "../session.js";
import { el, formatPrice } from "../ui.js";

const dashboard = document.querySelector("#dashboard");
let events = [];
let bookings = [];
let editingEventId = null;
let editingTier = null;
let selectedTierEventId = null;

function loginRedirect() {
  location.assign(`/login.html?next=${encodeURIComponent("/organizer.html")}`);
}

function field(labelText, input) {
  return el("label", { className: "field" }, [
    el("span", { textContent: labelText }),
    input,
  ]);
}

function localDateTimeValue(value) {
  const date = value instanceof Date ? value : new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function report(message, isError = false) {
  dashboard.querySelector("[data-status]").replaceChildren(
    el("p", {
      className: isError ? "error" : "success-message",
      role: isError ? "alert" : "status",
      textContent: message,
    }),
  );
}

function updatePricePreview() {
  const input = dashboard.querySelector('[name="priceNaira"]');
  const preview = dashboard.querySelector("[data-price-preview]");
  if (!input || !preview) return;
  const naira = Number(input.value);
  preview.textContent = `Attendees will see: ${
    Number.isFinite(naira) && naira >= 0
      ? `₦${naira.toLocaleString("en-NG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
      : "enter a valid price"
  }`;
}

function beginEventEdit(event) {
  const form = dashboard.querySelector("#event-form");
  editingEventId = event.id;
  form.elements.title.value = event.title ?? event.name;
  form.elements.city.value = event.city ?? "";
  form.elements.venue.value = event.venue ?? "";
  form.elements.date.value = localDateTimeValue(event.date);
  form.querySelector("[data-form-title]").textContent = "Edit event";
  form.querySelector('[type="submit"]').textContent = "Save event";
  form.querySelector("[data-form-error]").textContent = "";
  dashboard.querySelector("#event-modal").showModal();
}

function beginEventCreate() {
  const form = dashboard.querySelector("#event-form");
  editingEventId = null;
  form.reset();
  form.elements.date.min = localDateTimeValue(new Date());
  form.querySelector("[data-form-title]").textContent = "Create an event";
  form.querySelector('[type="submit"]').textContent = "Create event";
  form.querySelector("[data-form-error]").textContent = "";
  dashboard.querySelector("#event-modal").showModal();
}

function cancelEventEdit() {
  const form = dashboard.querySelector("#event-form");
  const modal = dashboard.querySelector("#event-modal");
  editingEventId = null;
  form.reset();
  form.elements.date.min = localDateTimeValue(new Date());
  form.querySelector("[data-form-title]").textContent = "Create an event";
  form.querySelector('[type="submit"]').textContent = "Create event";
  form.querySelector("[data-form-error]").textContent = "";
  if (modal.open) modal.close();
}

function beginTierCreate(event) {
  const form = dashboard.querySelector("#tier-form");
  editingTier = null;
  selectedTierEventId = event.id;
  form.reset();
  form.querySelector("[data-tier-event]").textContent = event.title ?? event.name;
  form.querySelector("[data-form-title]").textContent = "Add a ticket tier";
  form.querySelector('[type="submit"]').textContent = "Add tier";
  form.querySelector("[data-form-error]").textContent = "";
  updatePricePreview();
  dashboard.querySelector("#tier-modal").showModal();
}

function beginTierEdit(event, tier) {
  const form = dashboard.querySelector("#tier-form");
  editingTier = { eventId: event.id, tierId: tier.id };
  selectedTierEventId = event.id;
  form.querySelector("[data-tier-event]").textContent = event.title ?? event.name;
  form.querySelector("[data-form-title]").textContent = "Edit ticket tier";
  form.elements.name.value = tier.name;
  form.elements.priceNaira.value = (tier.priceCents / 100).toFixed(2);
  updatePricePreview();
  form.elements.capacity.value = String(tier.capacity);
  form.querySelector('[type="submit"]').textContent = "Save tier";
  form.querySelector("[data-form-error]").textContent = "";
  dashboard.querySelector("#tier-modal").showModal();
}

function cancelTierEdit() {
  const form = dashboard.querySelector("#tier-form");
  const modal = dashboard.querySelector("#tier-modal");
  editingTier = null;
  selectedTierEventId = null;
  form.reset();
  form.querySelector("[data-tier-event]").textContent = "";
  form.querySelector("[data-form-title]").textContent = "Add a ticket tier";
  form.querySelector('[type="submit"]').textContent = "Add tier";
  form.querySelector("[data-form-error]").textContent = "";
  updatePricePreview();
  if (modal.open) modal.close();
}

function renderTier(event, tier) {
  const edit = el("button", {
    className: "button button--secondary",
    type: "button",
  }, "Edit tier");
  edit.addEventListener("click", () => beginTierEdit(event, tier));
  return el("li", { className: "organizer-tier" }, [
    el("div", {}, [
      el("strong", { textContent: tier.name }),
      el("span", {
        className: "muted",
        textContent: `${formatPrice(tier.priceCents)} · ${tier.capacity} total · ${tier.capacity - tier.available} sold`,
      }),
    ]),
    edit,
  ]);
}

function renderBooking(booking) {
  return el("li", { className: "organizer-booking" }, [
    el("div", {}, [
      el("strong", { textContent: booking.attendeeName }),
      el("span", {
        className: "muted",
        textContent: `${booking.quantity} × ${booking.tierName} · ${booking.reference}`,
      }),
    ]),
    el("div", { className: "organizer-booking__summary" }, [
      el("span", { textContent: booking.status }),
      el("strong", { textContent: formatPrice(booking.amountCents) }),
    ]),
  ]);
}

function renderEvent(event) {
  const tiers = event.tiers ?? [];
  const eventBookings = bookings.filter((booking) => booking.eventId === event.id);
  const editEvent = el("button", {
    className: "button button--secondary",
    type: "button",
  }, "Edit event");
  editEvent.addEventListener("click", () => beginEventEdit(event));

  const publish = el("button", {
    className: "button",
    type: "button",
    disabled: event.published || tiers.length === 0,
  }, event.published ? "Published" : "Publish event");
  publish.addEventListener("click", async () => {
    publish.disabled = true;
    publish.textContent = "Publishing...";
    try {
      const updated = await publishEvent(event.id);
      Object.assign(event, updated);
      renderEventList();
      report(`${event.title ?? event.name} is published.`);
    } catch (error) {
      report(error.message, true);
      publish.disabled = false;
      publish.textContent = "Publish event";
    }
  });

  const bookingDetails = el("details", { className: "organizer-bookings" }, [
    el("summary", {}, `Bookings (${eventBookings.length})`),
    eventBookings.length
      ? el("ul", { className: "organizer-booking-list" }, eventBookings.map(renderBooking))
      : el("p", { className: "muted", textContent: "No bookings yet." }),
  ]);
  const addTier = el("button", {
    className: "button",
    type: "button",
  }, "Add tier");
  addTier.addEventListener("click", () => beginTierCreate(event));

  return el("article", { className: "organizer-event-card" }, [
    el("div", { className: "organizer-event-card__header" }, [
      el("div", {}, [
        el("p", { className: "eyebrow", textContent: event.city ?? "" }),
        el("h3", { textContent: event.title ?? event.name }),
        el("p", {
          className: "muted",
          textContent: event.date
            ? new Intl.DateTimeFormat("en-NG", {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(new Date(event.date))
            : "",
        }),
      ]),
      el("div", { className: "organizer-event-actions" }, [editEvent, publish]),
    ]),
    el("section", { className: "organizer-event-tiers" }, [
      el("div", { className: "organizer-event-tiers__header" }, [
        el("h4", { textContent: "Ticket tiers" }),
        addTier,
      ]),
      tiers.length
        ? el("ul", { className: "organizer-tier-list" }, tiers.map((tier) => renderTier(event, tier)))
        : el("p", { className: "muted", textContent: "No ticket tiers yet." }),
    ]),
    bookingDetails,
  ]);
}

function renderEventList() {
  const eventList = dashboard.querySelector("[data-events]");
  eventList.replaceChildren(...events.map(renderEvent));
}

function renderDashboard() {
  const eventDate = el("input", {
    name: "date",
    type: "datetime-local",
    min: localDateTimeValue(new Date()),
    required: true,
  });
  const eventForm = el("form", { className: "organizer-modal-form", id: "event-form" }, [
    el("h2", { id: "event-form-title", dataset: { formTitle: "" }, textContent: "Create an event" }),
    field("Event title", el("input", { name: "title", required: true })),
    field("City", el("input", { name: "city", required: true })),
    field("Venue", el("input", { name: "venue", required: true })),
    field("Date and time", eventDate),
    el("p", { className: "app-modal__error", role: "alert", dataset: { formError: "" } }),
    el("div", { className: "organizer-form-actions" }, [
      el("button", { className: "button", type: "submit" }, "Create event"),
      el("button", {
        className: "button button--secondary",
        type: "button",
      }, "Cancel"),
    ]),
  ]);
  const priceInput = el("input", {
    name: "priceNaira",
    type: "number",
    min: "0",
    step: "0.01",
    inputmode: "decimal",
    required: true,
  });
  const pricePreview = el("output", {
    className: "price-preview",
    dataset: { pricePreview: "" },
    textContent: "Attendees will see: ₦0",
  });
  const tierForm = el("form", { className: "organizer-modal-form", id: "tier-form" }, [
    el("h2", { id: "tier-form-title", dataset: { formTitle: "" }, textContent: "Add a ticket tier" }),
    el("p", { className: "app-modal__summary", dataset: { tierEvent: "" } }),
    field("Tier name", el("input", { name: "name", required: true })),
    field("Price (₦)", priceInput),
    pricePreview,
    field("Capacity", el("input", { name: "capacity", type: "number", min: "1", step: "1", required: true })),
    el("p", { className: "app-modal__error", role: "alert", dataset: { formError: "" } }),
    el("div", { className: "organizer-form-actions" }, [
      el("button", { className: "button", type: "submit" }, "Add tier"),
      el("button", {
        className: "button button--secondary",
        type: "button",
      }, "Cancel"),
    ]),
  ]);
  const status = el("div", { dataset: { status: "" }, "aria-live": "polite" });
  const createEventButton = el("button", {
    className: "button",
    type: "button",
  }, "Create event");
  createEventButton.addEventListener("click", beginEventCreate);
  const eventModal = el("dialog", {
    className: "app-modal organizer-modal",
    id: "event-modal",
    "aria-labelledby": "event-form-title",
  }, el("div", { className: "app-modal__panel" }, [eventForm]));
  const tierModal = el("dialog", {
    className: "app-modal organizer-modal",
    id: "tier-modal",
    "aria-labelledby": "tier-form-title",
  }, el("div", { className: "app-modal__panel" }, [tierForm]));
  dashboard.replaceChildren(
    status,
    el("div", { className: "organizer-dashboard-actions" }, [createEventButton]),
    el("section", { className: "organizer-events" }, [
      el("h2", { textContent: "Your events" }),
      el("div", { dataset: { events: "" } }),
    ]),
    eventModal,
    tierModal,
  );
  renderEventList();

  priceInput.addEventListener("input", updatePricePreview);
  eventForm.querySelector(".button--secondary").addEventListener("click", cancelEventEdit);
  tierForm.querySelector(".button--secondary").addEventListener("click", cancelTierEdit);
  eventModal.addEventListener("close", () => {
    if (editingEventId !== null) cancelEventEdit();
  });
  tierModal.addEventListener("close", () => {
    if (editingTier !== null || selectedTierEventId !== null) cancelTierEdit();
  });

  eventForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = eventForm.querySelector('[type="submit"]');
    const isEditing = editingEventId !== null;
    const eventId = editingEventId;
    eventForm.querySelector("[data-form-error]").textContent = "";
    button.disabled = true;
    button.textContent = isEditing ? "Saving..." : "Creating...";
    try {
      const details = Object.fromEntries(new FormData(eventForm));
      if (new Date(details.date).getTime() <= Date.now()) {
        throw new Error("Event date must be in the future.");
      }
      details.date = new Date(details.date).toISOString();
      const saved = isEditing
        ? await updateEvent(eventId, details)
        : await createEvent(details);
      if (isEditing) {
        Object.assign(events.find((item) => item.id === eventId), saved);
      } else {
        events.unshift(saved);
      }
      cancelEventEdit();
      renderEventList();
      report(isEditing ? "Event updated." : "Event created. Add a ticket tier before publishing.");
    } catch (error) {
      eventForm.querySelector("[data-form-error]").textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = isEditing ? "Save event" : "Create event";
    }
  });

  tierForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = tierForm.querySelector('[type="submit"]');
    const isEditing = editingTier !== null;
    const tierEdit = editingTier;
    tierForm.querySelector("[data-form-error]").textContent = "";
    button.disabled = true;
    button.textContent = isEditing ? "Saving..." : "Adding...";
    try {
      const values = Object.fromEntries(new FormData(tierForm));
      const eventId = tierEdit?.eventId ?? selectedTierEventId;
      if (!eventId) throw new Error("Choose an event before adding a ticket tier.");
      const priceNaira = Number(values.priceNaira);
      if (!/^\d+(?:\.\d{1,2})?$/.test(values.priceNaira)) {
        throw new Error("Enter a valid price in naira, with up to two decimal places.");
      }
      const priceCents = Math.round(priceNaira * 100);
      if (!Number.isSafeInteger(priceCents)) {
        throw new Error("Price is too large.");
      }
      const details = {
        name: values.name,
        priceCents,
        capacity: Number(values.capacity),
      };
      const selectedEvent = events.find((item) => item.id === eventId);
      if (!selectedEvent) throw new Error("The selected event could not be found.");
      const saved = isEditing
        ? await updateTier(eventId, tierEdit.tierId, details)
        : await addTier(eventId, details);
      selectedEvent.tiers ??= [];
      if (isEditing) {
        Object.assign(selectedEvent.tiers.find((item) => item.id === tierEdit.tierId), saved);
      } else {
        selectedEvent.tiers.push(saved);
      }
      cancelTierEdit();
      renderEventList();
      report(isEditing
        ? `${saved.name} updated.`
        : `${saved.name} added at ${formatPrice(saved.priceCents)} per ticket.`);
    } catch (error) {
      tierForm.querySelector("[data-form-error]").textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = isEditing ? "Save tier" : "Add tier";
    }
  });
}

async function init() {
  try {
    const user = await loadCurrentUser();
    if (!user) {
      loginRedirect();
      return;
    }
    if (user.role !== "organizer") {
      dashboard.replaceChildren(el("p", { className: "error", role: "alert", textContent: "This page is for organizer accounts." }));
      return;
    }
    [events, bookings] = await Promise.all([
      listMyEvents(),
      listOrganizerBookings(),
    ]);
    renderDashboard();
  } catch (error) {
    clearSession();
    dashboard.replaceChildren(
      el("p", { className: "error", role: "alert", textContent: error.message }),
      el("a", { className: "button", href: "/login.html" }, "Log in"),
    );
  }
}

init();
