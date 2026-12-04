import {
  cancelBooking,
  createBooking,
  getEvent,
  joinWaitlist,
  pay,
} from "../api.js";
import { getToken } from "../session.js";
import { el, formatPrice } from "../ui.js";

const app = document.querySelector("#app");
const eventId = new URLSearchParams(window.location.search).get("id");
const tierCardUpdates = new Map();
let currentEvent;
let checkoutInProgress = false;
let inventoryRefreshQueue = Promise.resolve();
let inventoryRefreshTimer;

function setCheckoutInProgress(inProgress) {
  checkoutInProgress = inProgress;
  for (const updateAvailability of tierCardUpdates.values()) {
    updateAvailability();
  }
}

function refreshEventInventory(event) {
  const refresh = inventoryRefreshQueue.then(async () => {
    const updatedEvent = await getEvent(event.id);
    Object.assign(event, updatedEvent);
    for (const updatedTier of updatedEvent.tiers) {
      const tier = event.tiers.find((item) => item.id === updatedTier.id);
      if (!tier) continue;
      Object.assign(tier, updatedTier);
      tierCardUpdates.get(tier.id)?.(tier.available);
    }
  });
  inventoryRefreshQueue = refresh.catch(() => {});
  return refresh;
}

function dateLabel(date) {
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date(date));
}

function tierCard(event, tier) {
  let joinedWaitlist = false;
  const quantity = el("input", {
    id: `quantity-${tier.id}`,
    name: `quantity-${tier.id}`,
    type: "number",
    min: "1",
    max: String(Math.min(5, tier.available)),
    value: "1",
  });
  const buy = el(
    "button",
    {
      type: "button",
      className: "button",
      disabled: false,
    },
    tier.available <= 0 ? "Join waitlist" : "Choose tickets",
  );
  const badge = el("span", { className: "tier-card__badge" });
  const seatCount = el("p", { className: "seat-count" });
  const card = el("article", { className: "tier-card" });

  function updateAvailability(available = tier.available) {
    tier.available = available;
    const soldOut = available <= 0;
    card.classList.toggle("tier-card--sold-out", soldOut);
    badge.textContent = soldOut ? "Unavailable" : "Available";
    seatCount.textContent = soldOut ? "Sold out" : `${available} seats remaining`;
    quantity.max = String(soldOut ? 5 : Math.min(5, available));
    quantity.disabled = joinedWaitlist;
    buy.disabled = joinedWaitlist || checkoutInProgress;
    buy.textContent = joinedWaitlist
      ? "Joined waitlist"
      : checkoutInProgress
        ? "Checkout in progress"
        : soldOut
          ? "Join waitlist"
          : "Choose tickets";
  }

  updateAvailability(tier.available);
  tierCardUpdates.set(tier.id, updateAvailability);

  buy.addEventListener("click", async () => {
    if (checkoutInProgress || joinedWaitlist) return;
    if (!getToken()) {
      location.assign(`/login.html?next=${encodeURIComponent(`/event.html?id=${event.id}`)}`);
      return;
    }
    const soldOut = tier.available <= 0;
    const selectedQuantity = Number(quantity.value);
    const maxQuantity = soldOut ? 5 : Math.min(5, tier.available);
    if (
      !Number.isInteger(selectedQuantity) ||
      selectedQuantity < 1 ||
      selectedQuantity > maxQuantity
    ) {
      quantity.setCustomValidity(
        `Choose between 1 and ${maxQuantity} tickets. Maximum 5 tickets per booking or waitlist request.`,
      );
      quantity.reportValidity();
      return;
    }
    quantity.setCustomValidity("");

    if (soldOut) {
      buy.disabled = true;
      buy.textContent = "Joining waitlist...";
      try {
        await joinWaitlist({
          eventId: event.id,
          tierId: tier.id,
          quantity: selectedQuantity,
        });
        joinedWaitlist = true;
        updateAvailability();
      } catch (error) {
        updateAvailability();
        document.querySelector("#checkout-error").replaceChildren(
          el("p", { className: "error", textContent: error.message }),
        );
      }
      return;
    }
    setCheckoutInProgress(true);
    buy.textContent = "Creating booking...";
    try {
      const booking = await createBooking({
        eventId: event.id,
        tierId: tier.id,
        quantity: selectedQuantity,
      });
      updateAvailability(Math.max(0, tier.available - selectedQuantity));
      void refreshEventInventory(event).catch((error) => {
        const status = document.querySelector("#checkout-error");
        status?.replaceChildren(el("p", { className: "error", textContent: error.message }));
      });
      renderCheckout(event, tier, booking);
    } catch (error) {
      setCheckoutInProgress(false);
      if (error.code === "SOLD_OUT") {
        await refreshEventInventory(event).catch((refreshError) => {
          document.querySelector("#checkout-error").replaceChildren(
            el("p", { className: "error", textContent: refreshError.message }),
          );
        });
      }
      document
        .querySelector("#checkout-error")
        .replaceChildren(
          el("p", { className: "error", textContent: error.message }),
        );
    }
  });

  card.append(
      el("div", { className: "tier-card__main" }, [
        badge,
        el("h3", { textContent: tier.name }),
        seatCount,
      ]),
      el("div", { className: "tier-card__purchase" }, [
        el("p", {
          className: "tier-card__price",
          textContent: formatPrice(tier.priceCents),
        }),
        el("div", { className: "tier-actions" }, [
          el("div", { className: "field field--compact" }, [
            el("label", { for: quantity.id }, "Qty"),
            quantity,
          ]),
          buy,
        ]),
      ]),
  );
  return card;
}

function renderCheckout(event, tier, booking) {
  const checkout = document.querySelector("#checkout");
  const paymentForm = el("form", { className: "payment-form" });
  const countdown = el("p", {
    className: "countdown",
    role: "timer",
    "aria-live": "polite",
  });
  const cancelButton = el("button", {
    type: "button",
    className: "button button--secondary",
  }, "Cancel payment");
  const cardNumber = el("input", {
    id: "card-number",
    name: "cardNumber",
    type: "text",
    inputmode: "numeric",
    autocomplete: "cc-number",
    pattern: "[0-9]+",
    maxlength: "19",
    placeholder: "4000000000000002 to decline",
    title: "Enter card numbers only",
    autocomplete: "cc-number",
    "aria-label": "Card number",
    required: true,
  });
  cardNumber.addEventListener("input", () => {
    cardNumber.value = cardNumber.value.replace(/\D/g, "");
  });
  const cardSecurityCode = el("input", {
    id: "card-security-code",
    name: "cardSecurityCode",
    type: "password",
    inputmode: "numeric",
    autocomplete: "cc-csc",
    pattern: "[0-9]{3}",
    minlength: "3",
    maxlength: "3",
    title: "Enter the 3-digit test CVV",
    "aria-label": "3-digit CVV",
    required: true,
  });
  cardSecurityCode.addEventListener("input", () => {
    cardSecurityCode.value = cardSecurityCode.value.replace(/\D/g, "").slice(0, 3);
  });
  const error = el("div", { id: "payment-error", role: "alert" });
  const payButton = el(
    "button",
    { type: "submit", className: "button" },
    "Pay now",
  );
  let countdownTimer;
  let expiryHandled = false;
  let paymentInProgress = false;

  function updateCountdown() {
    const expiresAt = new Date(booking.expiresAt).getTime();
    const remaining = expiresAt - Date.now();
    if (!Number.isFinite(expiresAt) || remaining <= 0) {
      if (paymentInProgress) {
        countdown.textContent = "Confirming payment status...";
        return;
      }
      countdown.textContent = "Your ticket hold has expired.";
      payButton.disabled = true;
      cancelButton.disabled = true;
      clearInterval(countdownTimer);
      if (!expiryHandled) {
        expiryHandled = true;
        paymentForm.querySelectorAll("input").forEach((input) => { input.disabled = true; });
        void (async () => {
          let message = "The payment window closed and the held seats have been released.";
          let cancellationConfirmed = false;
          try {
            await cancelBooking(booking.reference);
            cancellationConfirmed = true;
          } catch (cancelError) {
            if (cancelError.code === "ALREADY_CANCELLED") {
              cancellationConfirmed = true;
            } else {
              message = `The payment window closed. ${cancelError.message}`;
            }
          }
          try {
            await refreshEventInventory(event);
          } catch (refreshError) {
            message += ` Availability could not be refreshed: ${refreshError.message}`;
          }
          checkout.replaceChildren(
            el("h2", { textContent: "Booking expired" }),
            el("p", { textContent: message }),
          );
          if (cancellationConfirmed) setCheckoutInProgress(false);
        })();
      }
      return;
    }
    const seconds = Math.ceil(remaining / 1000);
    const minutes = Math.floor(seconds / 60);
    countdown.textContent = `Complete payment within ${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  }

  cancelButton.addEventListener("click", async () => {
    if (paymentInProgress) return;
    cancelButton.disabled = true;
    payButton.disabled = true;
    cancelButton.textContent = "Cancelling...";
    try {
      await cancelBooking(booking.reference);
      clearInterval(countdownTimer);
      await refreshEventInventory(event);
      checkout.replaceChildren(
        el("h2", { textContent: "Booking cancelled" }),
        el("p", { textContent: "The held seats are available again." }),
      );
      setCheckoutInProgress(false);
    } catch (cancelError) {
      error.replaceChildren(
        el("p", { className: "error", textContent: cancelError.message }),
      );
      cancelButton.disabled = false;
      payButton.disabled = false;
      cancelButton.textContent = "Cancel payment";
    }
  });

  paymentForm.append(
    el("p", {
      className: "payment-demo-notice",
      textContent: "Demo payment only. Use test details; card data and CVV are not stored or sent. No payment PIN is required.",
    }),
    el("div", { className: "field" }, [
      el("label", { for: "card-number" }, "Card number"),
      cardNumber,
    ]),
    el("div", { className: "field" }, [
      el("label", { for: "card-security-code" }, "CVV (3 digits)"),
      cardSecurityCode,
    ]),
    el("div", { className: "checkout-actions" }, [payButton, cancelButton]),
  );

  paymentForm.addEventListener("submit", async (submitEvent) => {
    submitEvent.preventDefault();
    if (paymentInProgress) return;
    paymentInProgress = true;
    error.replaceChildren();
    payButton.disabled = true;
    cancelButton.disabled = true;
    payButton.textContent = "Processing...";
    try {
      await pay(booking, { cardNumber: cardNumber.value });
      clearInterval(countdownTimer);
      setCheckoutInProgress(false);
      checkout.replaceChildren(
        el("h2", { textContent: "Payment confirmed" }),
        el("p", { textContent: `Your booking ${booking.reference} is paid.` }),
        el(
          "a",
          { className: "button", href: "/index.html" },
          "Browse more events",
        ),
      );
    } catch (paymentError) {
      paymentInProgress = false;
      if (paymentError.code === "BOOKING_EXPIRED") {
        clearInterval(countdownTimer);
        setCheckoutInProgress(false);
        checkout.replaceChildren(
          el("h2", { textContent: "Booking expired" }),
          el("p", { textContent: paymentError.message }),
        );
        await refreshEventInventory(event).catch((refreshError) => {
          error.replaceChildren(
            el("p", { className: "error", textContent: refreshError.message }),
          );
        });
        return;
      }
      error.replaceChildren(
        el("p", { className: "error", textContent: paymentError.message }),
      );
      payButton.disabled = false;
      cancelButton.disabled = false;
      payButton.textContent = "Try payment again";
    }
  });

  checkout.replaceChildren(
    el("h2", { textContent: "Checkout" }),
    el("p", {
      textContent: `${booking.quantity} × ${tier.name} — ${formatPrice(booking.amountCents)}`,
    }),
    el("p", { className: "muted", textContent: "Your booking is pending until payment is confirmed." }),
    countdown,
    paymentForm,
    error,
  );
  updateCountdown();
  countdownTimer = setInterval(updateCountdown, 1000);
  checkout.scrollIntoView({ behavior: "smooth" });
}

async function init() {
  if (!eventId) {
    app.replaceChildren(el("h1", { textContent: "Event not found" }));
    return;
  }
  app.replaceChildren(
    el("p", { className: "loading", textContent: "Loading event..." }),
  );
  try {
    const event = await getEvent(eventId);
    currentEvent = event;
    app.className = "page-shell event-page";
    app.replaceChildren(
      el("a", { className: "back-link", href: "/index.html" }, "← All events"),
      el("header", { className: "event-hero" }, [
        el("div", { className: "event-hero__visual", "aria-hidden": "true" }, [
          el("span", { className: "event-hero__orb event-hero__orb--one" }),
          el("span", { className: "event-hero__orb event-hero__orb--two" }),
        ]),
        el("div", { className: "event-hero__content" }, [
          el("p", { className: "eyebrow", textContent: event.city }),
          el("h1", { textContent: event.title }),
          el("div", { className: "event-facts" }, [
            el("p", {
              className: "event-fact",
              textContent: dateLabel(event.date),
            }),
            el("p", { className: "event-fact", textContent: event.venue }),
          ]),
        ]),
      ]),
      el("div", { className: "event-layout" }, [
        el("div", { className: "event-details" }, [
          el("section", { className: "about-event" }, [
            el("p", { className: "eyebrow", textContent: "About this event" }),
            el("h2", { textContent: "What to expect" }),
            el("p", { textContent: event.description ?? "Event details coming soon." }),
          ]),
          el("section", { className: "tiers" }, [
            el("div", { className: "section-heading" }, [
              el("p", { className: "eyebrow", textContent: "Tickets" }),
              el("h2", { textContent: "Choose your experience" }),
            ]),
            el("p", {
              className: "field-hint",
              textContent: "Request up to 5 tickets. Waitlist offers may include fewer if fewer seats become available.",
            }),
            el("div", { id: "checkout-error" }),
            ...event.tiers.map((tier) => tierCard(event, tier)),
          ]),
        ]),
        el(
          "aside",
          { id: "checkout", className: "checkout", "aria-live": "polite" },
          [
            el("p", { className: "eyebrow", textContent: "Secure checkout" }),
            el("h2", { textContent: "Your booking" }),
            el("p", {
              className: "muted",
              textContent: "Choose a ticket tier to continue.",
            }),
          ],
        ),
      ]),
    );
    inventoryRefreshTimer = window.setInterval(() => {
      if (document.visibilityState === "visible" && currentEvent) {
        refreshEventInventory(currentEvent).catch((error) => {
          document.querySelector("#checkout-error")?.replaceChildren(
            el("p", { className: "error", textContent: error.message }),
          );
        });
      }
    }, 15_000);
  } catch (error) {
    app.replaceChildren(
      el("h1", { textContent: "Event not found" }),
      el("p", { className: "error", textContent: error.message }),
      el("a", { className: "button", href: "/index.html" }, "Back to events"),
    );
  }
}

init();

window.addEventListener("pageshow", () => {
  if (!currentEvent) return;
  refreshEventInventory(currentEvent).catch((error) => {
    document.querySelector("#checkout-error")?.replaceChildren(
      el("p", { className: "error", textContent: error.message }),
    );
  });
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !currentEvent) return;
  refreshEventInventory(currentEvent).catch((error) => {
    document.querySelector("#checkout-error")?.replaceChildren(
      el("p", { className: "error", textContent: error.message }),
    );
  });
});

window.addEventListener("pagehide", () => window.clearInterval(inventoryRefreshTimer), {
  once: true,
});
