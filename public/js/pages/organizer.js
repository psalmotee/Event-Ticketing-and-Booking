import {
  addTier,
  createEvent,
  listMyEvents,
  publishEvent,
} from "../api.js";
import { clearSession, loadCurrentUser } from "../session.js";
import { el, formatPrice } from "../ui.js";

const dashboard = document.querySelector("#dashboard");
let events = [];

function loginRedirect() {
  location.assign(`/login.html?next=${encodeURIComponent("/organizer.html")}`);
}

function field(labelText, input) {
  return el("label", { className: "field" }, [
    el("span", { textContent: labelText }),
    input,
  ]);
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

function renderEventList() {
  const eventList = dashboard.querySelector("[data-events]");
  eventList.replaceChildren(...events.map((event) => {
    const tiers = event.tiers ?? [];
    const publish = el("button", {
      className: "button button--secondary",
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
    return el("article", { className: "booking-card" }, [
      el("div", {}, [
        el("p", { className: "eyebrow", textContent: event.city ?? "" }),
        el("h2", { textContent: event.title ?? event.name }),
        el("p", { className: "muted", textContent: `${tiers.length} ticket tier${tiers.length === 1 ? "" : "s"}` }),
      ]),
      publish,
    ]);
  }));
  updateEventSelect();
}

function updateEventSelect() {
  const select = dashboard.querySelector("#tier-event");
  if (!select) return;
  const selected = select.value;
  select.replaceChildren(
    el("option", { value: "", textContent: "Choose an event" }),
    ...events.map((event) => el("option", {
      value: event.id,
      textContent: event.title ?? event.name,
    })),
  );
  if (events.some((event) => event.id === selected)) select.value = selected;
}

function renderDashboard() {
  const eventForm = el("form", { className: "form-panel", id: "event-form" }, [
    el("h2", { textContent: "Create an event" }),
    field("Event title", el("input", { name: "title", required: true })),
    field("City", el("input", { name: "city", required: true })),
    field("Venue", el("input", { name: "venue", required: true })),
    field("Date and time", el("input", { name: "date", type: "datetime-local", required: true })),
    el("button", { className: "button", type: "submit" }, "Create event"),
  ]);
  const eventSelect = el("select", { id: "tier-event", name: "eventId", required: true }, [
    el("option", { value: "", textContent: "Choose an event" }),
  ]);
  const tierForm = el("form", { className: "form-panel", id: "tier-form" }, [
    el("h2", { textContent: "Add a ticket tier" }),
    field("Event", eventSelect),
    field("Tier name", el("input", { name: "name", required: true })),
    field("Price (in cents)", el("input", { name: "priceCents", type: "number", min: "0", step: "1", required: true })),
    field("Capacity", el("input", { name: "capacity", type: "number", min: "1", step: "1", required: true })),
    el("button", { className: "button", type: "submit" }, "Add tier"),
  ]);
  const status = el("div", { dataset: { status: "" }, "aria-live": "polite" });
  dashboard.replaceChildren(
    status,
    el("div", { className: "account-grid" }, [eventForm, tierForm]),
    el("section", { className: "organizer-events" }, [
      el("h2", { textContent: "Your events" }),
      el("div", { dataset: { events: "" } }),
    ]),
  );
  renderEventList();

  eventForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = eventForm.querySelector("button");
    button.disabled = true;
    button.textContent = "Creating...";
    try {
      const details = Object.fromEntries(new FormData(eventForm));
      details.date = new Date(details.date).toISOString();
      const created = await createEvent(details);
      events.unshift(created);
      renderEventList();
      eventForm.reset();
      report("Event created. Add a ticket tier before publishing.");
    } catch (error) {
      report(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = "Create event";
    }
  });

  tierForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = tierForm.querySelector("button");
    button.disabled = true;
    button.textContent = "Adding...";
    try {
      const values = Object.fromEntries(new FormData(tierForm));
      const tier = await addTier(values.eventId, {
        name: values.name,
        priceCents: Number(values.priceCents),
        capacity: Number(values.capacity),
      });
      const selectedEvent = events.find((item) => item.id === values.eventId);
      selectedEvent.tiers ??= [];
      selectedEvent.tiers.push(tier);
      tierForm.reset();
      renderEventList();
      report(`${tier.name} added at ${formatPrice(tier.priceCents)} per ticket.`);
    } catch (error) {
      report(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = "Add tier";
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
    events = await listMyEvents();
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
