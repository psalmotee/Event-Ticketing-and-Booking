import {
  acceptWaitlistOffer,
  cancelBooking,
  listEvents,
  listMyBookings,
  listWaitlistOffers,
  previewRefund,
} from "../api.js";
import { clearSession, loadCurrentUser } from "../session.js";
import { el, formatPrice } from "../ui.js";

const section = document.querySelector("#tickets");

function loginRedirect() {
  location.assign(`/login.html?next=${encodeURIComponent("/tickets.html")}`);
}

function renderBookings(bookings, events) {
  if (bookings.length === 0) {
    section.replaceChildren(el("p", { className: "empty-state", textContent: "You have no bookings yet." }));
    return;
  }
  section.replaceChildren(...bookings.map((booking) => {
    const event = events.find((item) => item.id === booking.eventId);
    const tier = event?.tiers.find((item) => item.id === booking.tierId);
    const actions = [];
    if (booking.status === "pending" || booking.status === "paid") {
      const cancel = el("button", { className: "button button--secondary", type: "button" }, "Cancel booking");
      cancel.addEventListener("click", async () => {
        let refundCents = 0;
        if (booking.status === "paid") {
          try {
            refundCents = (await previewRefund(booking.reference)).refundCents;
          } catch (error) {
            section.prepend(el("p", { className: "error", role: "alert", textContent: error.message }));
            return;
          }
        }
        if (!window.confirm(`Cancel this booking? Refund: ${formatPrice(refundCents)}.`)) return;
        cancel.disabled = true;
        cancel.textContent = "Cancelling...";
        try {
          await cancelBooking(booking.reference);
          await refresh();
        } catch (error) {
          section.prepend(el("p", { className: "error", role: "alert", textContent: error.message }));
          cancel.disabled = false;
          cancel.textContent = "Cancel booking";
        }
      });
      actions.push(cancel);
    }
    return el("article", { className: "booking-card" }, [
      el("div", {}, [
        el("p", { className: "eyebrow", textContent: `Booking ${booking.reference}` }),
        el("h2", { textContent: event?.title ?? event?.name ?? "Event details unavailable" }),
        el("p", { className: "muted", textContent: `${booking.quantity} × ${tier?.name ?? "Ticket"} · ${booking.status}` }),
        el("p", { className: "muted", textContent: formatPrice(booking.amountCents) }),
      ]),
      ...actions,
    ]);
  }));
}

function renderOffers(offers) {
  const active = offers.filter((offer) => offer.status === "offered");
  if (active.length === 0) return;
  const cards = active.map((offer) => {
    const countdown = el("p", { className: "muted", textContent: "Calculating..." });
    const accept = el("button", { className: "button", type: "button" }, "Accept");
    accept.addEventListener("click", async () => {
      accept.disabled = true;
      try {
        await acceptWaitlistOffer(offer.id);
        await refresh();
      } catch (error) {
        accept.disabled = false;
        section.prepend(el("p", { className: "error", role: "alert", textContent: error.message }));
      }
    });
    const timer = setInterval(() => {
      const remaining = new Date(offer.expiresAt).getTime() - Date.now();
      if (remaining <= 0) {
        clearInterval(timer);
        countdown.textContent = "Offer expired";
        accept.disabled = true;
      } else {
        countdown.textContent = `Expires in ${Math.ceil(remaining / 1000)} seconds`;
      }
    }, 1000);
    return el("article", { className: "booking-card" }, [
      el("h2", { textContent: "Waitlist offer" }),
      countdown,
      accept,
    ]);
  });
  section.prepend(el("section", { className: "offers" }, cards));
}

async function refresh() {
  section.replaceChildren(el("p", { className: "loading", textContent: "Loading your tickets..." }));
  try {
    const [bookings, events, offers] = await Promise.all([
      listMyBookings(),
      listEvents(),
      listWaitlistOffers(),
    ]);
    renderBookings(bookings, events);
    renderOffers(offers);
  } catch (error) {
    section.replaceChildren(
      el("p", { className: "error", role: "alert", textContent: error.message }),
      el("a", { className: "button", href: "/login.html" }, "Log in"),
    );
  }
}

async function init() {
  try {
    const user = await loadCurrentUser();
    if (!user) {
      loginRedirect();
      return;
    }
    if (user.role !== "attendee") {
      section.replaceChildren(el("p", { className: "error", role: "alert", textContent: "This page is for attendee accounts." }));
      return;
    }
    await refresh();
  } catch (error) {
    clearSession();
    section.replaceChildren(
      el("p", { className: "error", role: "alert", textContent: error.message }),
      el("a", { className: "button", href: "/login.html" }, "Log in"),
    );
  }
}

init();
