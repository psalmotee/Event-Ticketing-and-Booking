import {
  acceptWaitlistOffer,
  cancelWaitlist,
  listMyWaitlist,
} from "../api.js";
import { clearSession, loadCurrentUser } from "../session.js";
import { el } from "../ui.js";

const container = document.querySelector("#waitlist");
const sortControl = document.querySelector("#waitlist-sort");
const status = el("p", { role: "status", "aria-live": "polite" });
let knownOffers = new Set();
let hasLoadedWaitlist = false;
let waitlistEntries = [];
let refreshTimer;
let countdownTimer;

function requestedQuantity(entry) {
  const quantity = Number(entry.requestedQuantity ?? entry.quantity ?? 1);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1;
}

function waitlistCard(entry) {
  const offer = entry.status === "offered";
  const waiting = entry.status === "waiting";
  const requested = requestedQuantity(entry);
  const offered = Number.isSafeInteger(entry.offerQuantity) && entry.offerQuantity > 0
    ? entry.offerQuantity
    : requested;
  const card = el("article", { className: "waitlist-card" }, [
    el("p", { className: "eyebrow", textContent: entry.eventTitle }),
    el("h2", { textContent: entry.tierName }),
    el("p", {
      className: "ticket-status",
      textContent: offer
        ? "Tickets offered — you’re next in line"
        : entry.status === "accepted"
          ? "Offer claimed"
          : entry.status === "expired"
            ? "Offer expired"
            : `Waitlist position: ${entry.queuePosition ?? "updating"}`,
    }),
    el("p", {
      className: "muted",
      textContent: offer
        ? `${offered} ticket${offered === 1 ? "" : "s"} available to claim · you requested up to ${requested}`
        : `You requested up to ${requested} ticket${requested === 1 ? "" : "s"}`,
    }),
    entry.eventCity || entry.eventVenue
      ? el("p", {
        className: "muted",
        textContent: [entry.eventCity, entry.eventVenue].filter(Boolean).join(" · "),
      })
      : null,
    entry.eventDate
      ? el("p", {
        className: "muted",
        textContent: new Intl.DateTimeFormat("en-NG", {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(entry.eventDate)),
      })
      : null,
    offer && entry.expiresAt
      ? el("p", {
        className: "countdown",
        role: "timer",
        dataset: {
          countdownExpires: entry.expiresAt,
          countdownKind: "offer",
        },
      })
      : null,
  ]);
  if (offer && entry.offerId) {
    const claim = el("button", {
      className: "button",
      type: "button",
    }, `Claim ${offered} ticket${offered === 1 ? "" : "s"}`);
    claim.addEventListener("click", async () => {
      card.querySelectorAll("button").forEach((button) => { button.disabled = true; });
      claim.textContent = "Claiming...";
      try {
        await acceptWaitlistOffer(entry.offerId);
      } catch (error) {
        status.className = "error";
        status.textContent = error.message;
        card.querySelectorAll("button").forEach((button) => { button.disabled = false; });
        claim.textContent = `Claim ${offered} ticket${offered === 1 ? "" : "s"}`;
        return;
      }
      claim.textContent = "Offer claimed";
      status.className = "form-message success-message";
      status.replaceChildren(
        document.createTextNode("Offer claimed. Complete payment in "),
        el("a", { href: "/tickets.html", textContent: "My tickets" }),
        document.createTextNode("."),
      );
      await loadWaitlist().catch((error) => {
        status.className = "form-message success-message";
        status.append(document.createTextNode(` Could not refresh the waitlist: ${error.message}`));
      });
    });
    card.append(claim);
  }
  if ((waiting || offer) && entry.waitlistId) {
    const cancel = el("button", {
      className: "button button--secondary",
      type: "button",
    }, offer ? "Decline offer" : "Leave waitlist");
    cancel.addEventListener("click", async () => {
      card.querySelectorAll("button").forEach((button) => { button.disabled = true; });
      cancel.textContent = offer ? "Declining..." : "Leaving...";
      try {
        await cancelWaitlist(entry.waitlistId);
      } catch (error) {
        status.className = "error";
        status.textContent = error.message;
        card.querySelectorAll("button").forEach((button) => { button.disabled = false; });
        cancel.textContent = offer ? "Decline offer" : "Leave waitlist";
        return;
      }
      status.className = "form-message success-message";
      status.textContent = offer
        ? "Offer declined. The held tickets are available to the next person in line or the public."
        : "You left the waitlist.";
      await loadWaitlist().catch((error) => {
        status.className = "form-message success-message";
        status.append(document.createTextNode(` Could not refresh the waitlist: ${error.message}`));
      });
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
      countdown.textContent = "Offer expired. Checking for the next person in line.";
      continue;
    }
    const seconds = Math.ceil(remaining / 1000);
    const minutes = Math.floor(seconds / 60);
    countdown.textContent = `Claim offer within ${minutes}:${String(seconds % 60).padStart(2, "0")}`;
  }
}

function renderWaitlist(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError("The server returned an invalid waitlist");
  }
  const offerIds = new Set(
    entries.filter((entry) => entry.status === "offered").map((entry) => entry.offerId),
  );
  const newOffer = hasLoadedWaitlist && [...offerIds].some((id) => !knownOffers.has(id));
  knownOffers = offerIds;
  hasLoadedWaitlist = true;
  if (newOffer) {
    status.className = "form-message success-message";
    status.textContent = "Tickets are available from your waitlist. Claim them before the offer expires.";
  }
  container.replaceChildren(
    status,
    el("div", { className: "ticket-grid" }, entries.length
      ? sortEntries(entries).map(waitlistCard)
      : [el("p", {
        className: "empty-state",
        textContent: "You have not joined any waitlists.",
      })]),
  );
  updateCountdowns();
}

function sortEntries(entries) {
  const eventTime = (entry) => {
    const value = new Date(entry.eventDate).getTime();
    return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
  };
  const quantity = (entry) => requestedQuantity(entry);
  const position = (entry) => Number.isSafeInteger(entry.queuePosition)
    ? entry.queuePosition
    : Number.MAX_SAFE_INTEGER;
  return [...entries].sort((left, right) => {
    if (sortControl.value === "queuePosition") {
      return position(left) - position(right) || eventTime(left) - eventTime(right);
    }
    if (sortControl.value === "requestedQuantity") {
      return quantity(right) - quantity(left) || eventTime(left) - eventTime(right);
    }
    if (sortControl.value === "eventTitle") {
      return left.eventTitle.localeCompare(right.eventTitle)
        || left.tierName.localeCompare(right.tierName);
    }
    return eventTime(left) - eventTime(right)
      || left.eventTitle.localeCompare(right.eventTitle);
  });
}

async function loadWaitlist() {
  const entries = await listMyWaitlist();
  waitlistEntries = entries;
  renderWaitlist(waitlistEntries);
}

async function refreshWaitlist() {
  if (document.visibilityState === "hidden") return;
  try {
    await loadWaitlist();
  } catch (error) {
    status.className = "error";
    status.textContent = `Could not refresh waitlist offers: ${error.message}`;
  }
}

async function init() {
  sortControl.addEventListener("change", () => renderWaitlist(waitlistEntries));
  try {
    const user = await loadCurrentUser();
    if (!user) {
      location.assign(`/login.html?next=${encodeURIComponent("/waitlist.html")}`);
      return;
    }
    if (user.role !== "attendee") {
      container.replaceChildren(el("p", {
        className: "error",
        role: "alert",
        textContent: "Waitlists are only available to attendee accounts.",
      }));
      return;
    }
    await loadWaitlist();
    refreshTimer = window.setInterval(refreshWaitlist, 10_000);
    countdownTimer = window.setInterval(updateCountdowns, 1000);
    window.addEventListener("pagehide", () => {
      window.clearInterval(refreshTimer);
      window.clearInterval(countdownTimer);
    }, { once: true });
  } catch (error) {
    if (error.code === "UNAUTHENTICATED") {
      clearSession();
      location.assign(`/login.html?next=${encodeURIComponent("/waitlist.html")}`);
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
