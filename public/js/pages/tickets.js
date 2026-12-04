import {
  cancelBooking,
  listMyBookings,
  pay,
  previewRefund,
} from "../api.js";
import { clearSession, loadCurrentUser } from "../session.js";
import {
  el,
  formatPrice,
  showTicketCancellationModal,
} from "../ui.js";

const container = document.querySelector("#tickets");
const status = el("p", { role: "status", "aria-live": "polite" });
let countdownTimer;
let currentTicketFilter = "all";
let loadedTickets = [];

function ticketCard(ticket, onChanged) {
  const card = el("article", { className: "ticket-card" });
  card.dataset.bookingReference = ticket.reference;
  card.dataset.bookingStatus = ticket.status;
  const cancel = ["pending", "paid"].includes(ticket.status)
    ? el("button", {
      className: "button button--secondary",
      type: "button",
    }, ticket.status === "paid" ? "Cancel and request refund" : "Cancel booking")
    : null;

  card.append(
    el("p", { className: "eyebrow", textContent: ticket.eventTitle }),
    el("h2", { textContent: ticket.tierName }),
    el("p", {
      className: "ticket-card__details",
      textContent: `${ticket.quantity} ticket${ticket.quantity === 1 ? "" : "s"} · ${formatPrice(ticket.amountCents)}`,
    }),
    el("p", {
      className: `ticket-status ticket-status--${ticket.status}`,
      textContent: ticket.status.replaceAll("_", " "),
    }),
  );
  if (ticket.eventDate) {
    card.append(el("p", {
      className: "muted",
      textContent: new Intl.DateTimeFormat("en-NG", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(ticket.eventDate)),
    }));
  }
  if (ticket.status === "pending" && ticket.expiresAt) {
    card.append(el("p", {
      className: "countdown",
      role: "timer",
      dataset: {
        countdownExpires: ticket.expiresAt,
        countdownKind: "payment",
      },
    }));
    const paymentForm = el("form", { className: "ticket-payment-form" });
    const cardNumber = el("input", {
      name: "cardNumber",
      type: "text",
      inputmode: "numeric",
      pattern: "[0-9]+",
      maxlength: "19",
      autocomplete: "cc-number",
      placeholder: "Card number",
      title: "Enter card numbers only",
      "aria-label": "Card number",
      required: true,
    });
    cardNumber.addEventListener("input", () => {
      cardNumber.value = cardNumber.value.replace(/\D/g, "");
    });
    const cvv = el("input", {
      name: "cardSecurityCode",
      type: "password",
      inputmode: "numeric",
      autocomplete: "cc-csc",
      pattern: "[0-9]{3}",
      minlength: "3",
      maxlength: "3",
      title: "Enter the 3-digit test CVV",
      placeholder: "CVV",
      "aria-label": "3-digit CVV",
      required: true,
    });
    cvv.addEventListener("input", () => {
      cvv.value = cvv.value.replace(/\D/g, "").slice(0, 3);
    });
    const payButton = el("button", {
      className: "button",
      type: "submit",
    }, "Pay now");
    let paymentInProgress = false;
    paymentForm.append(
      el("p", {
        className: "payment-demo-notice",
        textContent: "Demo payment only. Use test details; card data and CVV are not stored or sent. No payment PIN is required.",
      }),
      cardNumber,
      cvv,
      payButton,
    );
    paymentForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (paymentInProgress) return;
      paymentInProgress = true;
      card.dataset.paymentInProgress = "true";
      payButton.disabled = true;
      payButton.textContent = "Processing...";
      try {
        await pay(ticket.reference, { cardNumber: cardNumber.value });
        status.className = "form-message success-message";
        status.textContent = "Payment confirmed. Your ticket is ready.";
        await onChanged();
      } catch (error) {
        paymentInProgress = false;
        card.dataset.paymentInProgress = "false";
        status.className = "error";
        status.textContent = error.message;
        payButton.disabled = false;
        payButton.textContent = "Try payment again";
      }
    });
    card.append(paymentForm);
  }
  if (ticket.ticketToken && ["paid", "checked_in", "CONFIRMED"].includes(ticket.status)) {
    if (ticket.ticketQr) {
      card.append(el("img", {
        className: "ticket-card__qr",
        src: ticket.ticketQr,
        alt: `Scannable ticket QR code for ${ticket.eventTitle}, ${ticket.tierName}`,
        width: "200",
        height: "200",
      }));
    }
    card.append(
      el("p", { className: "ticket-code-label", textContent: "Ticket code (for manual check-in)" }),
      el("code", { className: "ticket-code", textContent: ticket.ticketCode ?? ticket.reference }),
    );
  }
  if (cancel) {
    cancel.addEventListener("click", async () => {
      cancel.disabled = true;
      const originalLabel = cancel.textContent;
      cancel.textContent = "Checking refund...";
      try {
        const preview = ticket.status === "paid"
          ? await previewRefund(ticket.reference)
          : null;
        const selection = await showTicketCancellationModal({
          eventTitle: ticket.eventTitle,
          tierName: ticket.tierName,
          ticketQuantity: ticket.quantity,
          amountCents: ticket.amountCents,
          refundPercentage: preview?.refundPercentage,
        });
        if (!selection) return;

        cancel.textContent = "Cancelling...";
        const cancelled = await cancelBooking(ticket.reference, selection.quantity);
        status.className = "form-message success-message";
        const remaining = cancelled.remainingQuantity > 0
          ? ` ${cancelled.remainingQuantity} ticket${cancelled.remainingQuantity === 1 ? "" : "s"} remain on this booking.`
          : "";
        status.textContent = cancelled.refundCents === undefined
          ? `${selection.quantity} ticket${selection.quantity === 1 ? "" : "s"} cancelled.${remaining}`
          : cancelled.refundCents === 0
            ? `${selection.quantity} ticket${selection.quantity === 1 ? "" : "s"} cancelled. No refund was due under the event refund policy.${remaining}`
            : `${selection.quantity} ticket${selection.quantity === 1 ? "" : "s"} cancelled. Refund issued: ${formatPrice(cancelled.refundCents)}.${remaining}`;
        await onChanged();
      } catch (error) {
        status.className = "error";
        status.textContent = error.message;
      } finally {
        if (cancel.isConnected) {
          cancel.disabled = false;
          cancel.textContent = originalLabel;
        }
      }
    });
    card.append(cancel);
  }
  return card;
}

function updateCountdowns() {
  for (const countdown of container.querySelectorAll("[data-countdown-expires]")) {
    const remaining = new Date(countdown.dataset.countdownExpires).getTime() - Date.now();
    if (!Number.isFinite(remaining)) {
      countdown.textContent = "Expiration time unavailable.";
      continue;
    }
    if (remaining <= 0) {
      if (
        countdown.dataset.countdownKind === "payment" &&
        countdown.closest(".ticket-card")?.dataset.paymentInProgress === "true"
      ) {
        countdown.textContent = "Confirming payment status...";
        continue;
      }
      countdown.textContent = countdown.dataset.countdownKind === "offer"
        ? "Offer expired. Checking for the next person in line."
        : "Payment time expired. The booking is being released.";
      if (countdown.dataset.countdownKind === "payment") {
        const card = countdown.closest(".ticket-card");
        card?.querySelectorAll(".ticket-payment-form input, .ticket-payment-form button")
          .forEach((input) => { input.disabled = true; });
        if (card && card.dataset.expiryHandled !== "true") {
          card.dataset.expiryHandled = "true";
          void cancelBooking(card.dataset.bookingReference)
            .then(loadTickets)
            .catch((error) => {
              if (error.code !== "ALREADY_CANCELLED") {
                status.className = "error";
                status.textContent = `The payment hold expired but cancellation could not be confirmed: ${error.message}`;
              }
            });
        }
      }
      continue;
    }
    const seconds = Math.ceil(remaining / 1000);
    const minutes = Math.floor(seconds / 60);
    const label = countdown.dataset.countdownKind === "offer"
      ? "Claim offer within"
      : "Complete payment within";
    countdown.textContent = `${label} ${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  }
}

function renderTicketCards() {
  const list = container.querySelector("[data-ticket-list]");
  if (!list) return;
  const filters = {
    all: () => true,
    booked: (ticket) => ["pending", "paid", "checked_in", "CONFIRMED"].includes(ticket.status),
    cancelled: (ticket) => ["cancelled", "CANCELLED"].includes(ticket.status),
    refunded: (ticket) => ["refunded", "REFUNDED"].includes(ticket.status),
  };
  const visibleTickets = loadedTickets.filter(filters[currentTicketFilter]);
  list.replaceChildren(
    ...(visibleTickets.length
      ? visibleTickets.map((ticket) => ticketCard(ticket, loadTickets))
      : [el("p", {
        className: "empty-state",
        textContent: currentTicketFilter === "all"
          ? "You have no bookings yet."
          : `No ${currentTicketFilter} tickets.`,
      })]),
  );
  for (const button of container.querySelectorAll("[data-ticket-filter]")) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.ticketFilter === currentTicketFilter),
    );
  }
}

async function loadTickets() {
  const tickets = await listMyBookings();
  if (!Array.isArray(tickets)) {
    throw new TypeError("The server returned an invalid ticket list");
  }
  loadedTickets = tickets;
  const ticketFilters = el("div", {
    className: "ticket-filters",
    role: "group",
    "aria-label": "Filter tickets",
  });
  for (const [filter, label] of [
    ["all", "All"],
    ["booked", "Booked"],
    ["cancelled", "Cancelled"],
    ["refunded", "Refunded"],
  ]) {
    const button = el("button", {
      className: "ticket-filter",
      type: "button",
      dataset: { ticketFilter: filter },
      "aria-pressed": String(filter === currentTicketFilter),
    }, label);
    button.addEventListener("click", () => {
      currentTicketFilter = filter;
      renderTicketCards();
    });
    ticketFilters.append(button);
  }
  container.replaceChildren(
    status,
    el("section", { className: "ticket-section" }, [
      el("h2", { textContent: "Your tickets" }),
      ticketFilters,
      el("div", {
        className: "ticket-grid",
        dataset: { ticketList: "" },
      }),
    ]),
  );
  renderTicketCards();
  updateCountdowns();
}

async function init() {
  try {
    const user = await loadCurrentUser();
    if (!user) {
      location.assign(`/login.html?next=${encodeURIComponent("/tickets.html")}`);
      return;
    }
    if (user.role !== "attendee") {
      container.replaceChildren(el("p", {
        className: "error",
        role: "alert",
        textContent: "My tickets is only available to attendee accounts.",
      }));
      return;
    }
    await loadTickets();
    countdownTimer = window.setInterval(updateCountdowns, 1000);
    window.addEventListener("pagehide", () => {
      window.clearInterval(countdownTimer);
    }, { once: true });
  } catch (error) {
    if (error.code === "UNAUTHENTICATED") {
      clearSession();
      location.assign(`/login.html?next=${encodeURIComponent("/tickets.html")}`);
      return;
    }
    container.replaceChildren(el("p", {
      className: "error",
      role: "alert",
      textContent: error.message,
    }));
  }
}

init();
