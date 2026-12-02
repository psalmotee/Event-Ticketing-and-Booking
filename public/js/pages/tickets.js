import { el } from "../ui.js";

const container = document.querySelector("#tickets");

async function loadTickets() {
  const response = await fetch("/api/bookings", { headers: { "x-user-id": localStorage.getItem("userId") ?? "" } });
  if (!response.ok) throw new Error("Could not load tickets");
  return response.json();
}

async function init() {
  try {
    const tickets = await loadTickets();
    if (!tickets.length) {
      container.replaceChildren(el("p", { textContent: "You have no paid tickets." }));
      return;
    }
    container.replaceChildren(...tickets.map((ticket) => {
      const canvas = el("canvas", {
        width: "160",
        height: "160",
        "aria-label": `QR code for booking ${ticket.reference}`,
      });
      QRCode.toCanvas(canvas, ticket.ticketToken);
      return el("article", { className: "ticket-card" }, [
        el("h2", { textContent: `Booking ${ticket.reference}` }),
        canvas,
      ]);
    }));
  } catch (error) {
    container.replaceChildren(el("p", { className: "error", textContent: error.message }));
  }
}

init();
