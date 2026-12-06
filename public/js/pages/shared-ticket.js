import { el } from "../ui.js";

const container = document.querySelector("#shared-ticket");

function formatEventDate(value) {
  if (!value) return "Date to be announced";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date to be announced";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "full",
    timeStyle: "short",
  }).format(date);
}

function renderTicket(ticket) {
  const card = el("article", {
    className: "shared-ticket",
    "aria-labelledby": "shared-ticket-title",
  }, [
    el("p", { className: "eyebrow", textContent: "Admit one" }),
    el("h2", {
      id: "shared-ticket-title",
      textContent: ticket.eventName,
    }),
    el("dl", { className: "shared-ticket__details" }, [
      el("dt", { textContent: "Date" }),
      el("dd", { textContent: formatEventDate(ticket.eventDate) }),
      el("dt", { textContent: "Venue" }),
      el("dd", { textContent: ticket.eventVenue || "Venue to be announced" }),
      el("dt", { textContent: "Ticket type" }),
      el("dd", { textContent: ticket.ticketType }),
      ...(ticket.attendeeName
        ? [
          el("dt", { textContent: "Attendee" }),
          el("dd", { textContent: ticket.attendeeName }),
        ]
        : []),
    ]),
    el("p", {
      className: `ticket-status ticket-status--${ticket.checkInStatus}`,
      textContent: ticket.checkInStatus === "checked_in"
        ? "Already checked in"
        : "Ready for check-in",
    }),
    el("img", {
      className: "ticket-card__qr shared-ticket__qr",
      src: ticket.ticketQr,
      alt: `Ticket QR code for ${ticket.eventName}, ${ticket.ticketType}`,
      width: "220",
      height: "220",
    }),
    el("p", {
      className: "ticket-code-label",
      textContent: "Ticket code",
    }),
    el("code", {
      className: "ticket-code",
      textContent: ticket.ticketCode,
    }),
    el("p", {
      className: "shared-ticket__notice",
      textContent: "This ticket can be presented by whoever holds it. Keep the QR code and ticket code private.",
    }),
  ]);
  container.replaceChildren(card);
}

async function loadTicket() {
  const token = new URLSearchParams(location.search).get("token");
  if (!token) {
    throw new Error("This ticket link is incomplete.");
  }
  const response = await fetch(`/api/public/tickets/${encodeURIComponent(token)}`, {
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result?.error?.message ?? "This ticket link is unavailable.");
  }
  renderTicket(result);
}

loadTicket().catch((error) => {
  container.replaceChildren(el("section", { className: "shared-ticket-error" }, [
    el("h2", { textContent: "Ticket unavailable" }),
    el("p", { role: "alert", textContent: error.message }),
    el("p", {
      className: "muted",
      textContent: "Ask the ticket holder to share a current ticket link.",
    }),
  ]));
});
