import {
  cancelBooking,
  createTicketShareLink,
  downloadTicketPdf,
  listMyBookings,
  pay,
  previewRefund,
  updateTicketAttendee,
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

function formatEventDate(date) {
  return date
    ? new Intl.DateTimeFormat("en-NG", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(date))
    : "Date and time to be announced";
}

function eventThumbnail(booking) {
  const date = booking.eventDate ? new Date(booking.eventDate) : null;
  const month = date && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-NG", { month: "short" }).format(date)
    : "DATE";
  const day = date && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-NG", { day: "2-digit" }).format(date)
    : "TBA";
  return el("div", {
    className: "booking-summary__thumbnail event-card__visual",
    role: "img",
    "aria-label": `${booking.eventTitle} event thumbnail`,
  }, [
    el("span", {
      className: "event-card__category",
      textContent: booking.eventVenue || "Event",
    }),
    el("div", { className: "event-card__date", "aria-hidden": "true" }, [
      el("span", { textContent: month }),
      el("strong", { textContent: day }),
    ]),
    el("div", { className: "event-card__art", "aria-hidden": "true" }, [
      el("span", { className: "event-card__orb event-card__orb--one" }),
      el("span", { className: "event-card__orb event-card__orb--two" }),
    ]),
  ]);
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const field = document.createElement("textarea");
  field.value = value;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("Copy is not supported by this browser");
}

function shareMessage(ticket) {
  const date = ticket.eventDate
    ? new Intl.DateTimeFormat("en-NG", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ticket.eventDate))
    : "Date to be announced";
  return [
    `Ticket for ${ticket.eventTitle}`,
    `Date: ${date}`,
    `Venue: ${ticket.eventVenue || "Venue to be announced"}`,
    `Ticket type: ${ticket.tierName}`,
    ...(ticket.attendeeName ? [`Attendee: ${ticket.attendeeName}`] : []),
    `Ticket code: ${ticket.ticketCode}`,
  ].join("\n");
}

function openTicketShareDialog(ticket, shareUrl) {
  const message = shareMessage(ticket);
  const messageWithLink = `${message}\nTicket link: ${shareUrl}`;
  const dialog = el("dialog", {
    className: "app-modal ticket-share-dialog",
    "aria-label": "Share ticket",
  });
  const title = el("h2", { textContent: "Share ticket" });
  const statusMessage = el("p", {
    className: "ticket-share-status",
    role: "status",
    "aria-live": "polite",
  });
  const options = el("div", {
    className: "ticket-share-options",
    role: "group",
    "aria-label": "Ticket sharing options",
  });
  const addLink = (label, href) => {
    options.append(el("a", {
      className: "button button--secondary",
      href,
      target: "_blank",
      rel: "noopener noreferrer",
    }, label));
  };
  const addCopyButton = (label, value, successMessage) => {
    const button = el("button", {
      className: "button button--secondary",
      type: "button",
    }, label);
    button.addEventListener("click", async () => {
      try {
        await copyText(value);
        statusMessage.textContent = successMessage;
      } catch (error) {
        statusMessage.textContent = error.message;
      }
    });
    options.append(button);
  };

  addLink("WhatsApp", `https://wa.me/?text=${encodeURIComponent(messageWithLink)}`);
  addLink(
    "Telegram",
    `https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(message)}`,
  );
  addLink(
    "Email",
    `mailto:?subject=${encodeURIComponent(`${ticket.eventTitle} ticket`)}&body=${encodeURIComponent(messageWithLink)}`,
  );
  addLink("SMS", `sms:?body=${encodeURIComponent(messageWithLink)}`);
  addCopyButton("Copy Ticket Code", ticket.ticketCode, "Ticket code copied.");
  addCopyButton("Copy Ticket Link", shareUrl, "Ticket link copied.");

  if (typeof navigator.share === "function") {
    const nativeShare = el("button", {
      className: "button button--secondary",
      type: "button",
    }, "Share with device");
    nativeShare.addEventListener("click", async () => {
      try {
        await navigator.share({
          title: `${ticket.eventTitle} ticket`,
          text: message,
          url: shareUrl,
        });
      } catch (error) {
        if (error.name !== "AbortError") statusMessage.textContent = error.message;
      }
    });
    options.append(nativeShare);
  }

  const close = el("button", {
    className: "button",
    type: "button",
  }, "Done");
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.append(el("div", { className: "app-modal__panel" }, [
    title,
    el("p", {
      className: "app-modal__description",
      textContent: "Anyone with this private link can present the ticket. The QR code and ticket code are on the ticket page.",
    }),
    options,
    statusMessage,
    el("div", { className: "app-modal__actions" }, [close]),
  ]));
  document.body.append(dialog);
  dialog.showModal();
}

function ticketCard(ticket, onChanged, { showTicketDetails = true } = {}) {
  const card = el("article", {
    className: "ticket-card booking-summary-card",
  });
  card.dataset.bookingReference = ticket.reference;
  card.dataset.bookingStatus = ticket.status;
  const cancel = ["pending", "paid"].includes(ticket.status)
    ? el("button", {
      className: "button button--secondary booking-summary__cancel",
      type: "button",
    }, ticket.status === "paid" ? "Cancel and request refund" : "Cancel booking")
    : null;

  const tickets = ticket.tickets ?? [];
  const totalTickets = tickets.length || ticket.quantity;
  const checkedInCount = tickets.filter(
    (item) => item.checkInStatus === "checked_in",
  ).length;
  const summary = el("div", { className: "booking-summary__content" }, [
    el("p", { className: "eyebrow", textContent: ticket.eventVenue || "Event booking" }),
    el("h2", { textContent: ticket.eventTitle }),
    el("p", {
      className: "muted",
      textContent: formatEventDate(ticket.eventDate),
    }),
    el("p", {
      className: "muted",
      textContent: ticket.eventVenue || "Venue to be announced",
    }),
    el("dl", { className: "booking-summary__meta" }, [
      el("div", {}, [
        el("dt", { textContent: "Booking reference" }),
        el("dd", {}, el("code", { textContent: ticket.reference })),
      ]),
      el("div", {}, [
        el("dt", { textContent: "Tickets" }),
        el("dd", { textContent: String(totalTickets) }),
      ]),
      el("div", {}, [
        el("dt", { textContent: "Payment status" }),
        el("dd", {}, el("span", {
          className: `ticket-status ticket-status--${ticket.status}`,
          textContent: ticket.status.replaceAll("_", " "),
        })),
      ]),
      el("div", {}, [
        el("dt", { textContent: "Attendance" }),
        el("dd", { textContent: `${checkedInCount} of ${totalTickets} checked in` }),
      ]),
      el("div", {}, [
        el("dt", { textContent: "Total" }),
        el("dd", { textContent: formatPrice(ticket.amountCents) }),
      ]),
    ]),
  ]);
  card.append(
    eventThumbnail(ticket),
    summary,
  );
  if (!showTicketDetails) {
    card.append(el("a", {
      className: "button booking-summary__view",
      href: `/tickets.html?booking=${encodeURIComponent(ticket.reference)}`,
    }, "View Tickets"));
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
  if (showTicketDetails && tickets.length) {
    const ticketList = el("div", {
      className: "individual-ticket-list",
      "aria-label": "Individual tickets",
    });
    for (const [index, item] of tickets.entries()) {
      const compact = el("article", {
        className: "individual-ticket",
        dataset: { ticketId: item.id },
      });
      compact.append(
        el("h3", { textContent: `Ticket ${index + 1}` }),
        el("p", {
          className: "ticket-card__details",
          textContent: item.tierName,
        }),
        ...(item.attendeeName
          ? [el("p", {
            className: "muted",
            textContent: `Attendee: ${item.attendeeName}`,
          })]
          : []),
        el("code", {
          className: "ticket-code",
          textContent: item.ticketCode,
        }),
        el("p", {
          className: `ticket-status ticket-status--${item.status}`,
          textContent: `Ticket: ${item.status.replaceAll("_", " ")}`,
        }),
        el("p", {
          className: "ticket-status",
          textContent: `Check-in: ${item.checkInStatus === "checked_in" ? "Checked in" : "Not checked in"}`,
        }),
      );
      const details = el("article", {
        className: "ticket-detail-view",
        dataset: { ticketId: item.id },
      });
      details.append(
        el("h3", { textContent: `Ticket ${index + 1}` }),
        el("p", { className: "eyebrow", textContent: item.eventTitle }),
        el("p", { className: "ticket-card__details", textContent: item.tierName }),
      );
      if (item.attendeeName) {
        details.append(el("p", {
          className: "muted",
          textContent: `Attendee: ${item.attendeeName}`,
        }));
      }
      if (item.eventDate) {
        details.append(el("p", {
          className: "muted",
          textContent: formatEventDate(item.eventDate),
        }));
      }
      if (item.eventVenue) {
        details.append(el("p", {
          className: "muted",
          textContent: item.eventVenue,
        }));
      }
      details.append(
        el("p", {
          className: `ticket-status ticket-status--${item.status}`,
          textContent: `Ticket status: ${item.status.replaceAll("_", " ")}`,
        }),
        el("p", {
          className: "ticket-status",
          textContent: `Check-in: ${item.checkInStatus === "checked_in" ? "Checked in" : "Not checked in"}`,
        }),
        el("p", {
          className: "ticket-code-label",
          textContent: "Ticket code (for manual check-in)",
        }),
        el("code", {
          className: "ticket-code",
          textContent: item.ticketCode,
        }),
      );
      if (item.ticketQr) {
        details.append(el("img", {
          className: "ticket-card__qr",
          src: item.ticketQr,
          alt: `Scannable ticket QR code for ${item.eventTitle}, ${item.tierName}`,
          width: "200",
          height: "200",
        }));
      }

      const canEditAttendee = ["pending", "paid"].includes(item.status)
        && item.checkInStatus !== "checked_in";
      const attendeeForm = el("form", { className: "ticket-attendee-form" });
      const attendeeInput = el("input", {
        name: "attendeeName",
        type: "text",
        maxlength: "100",
        autocomplete: "off",
        "aria-label": `Optional attendee name for ticket ${index + 1}`,
        placeholder: "Optional attendee name",
        value: item.attendeeName ?? "",
        disabled: !canEditAttendee,
      });
      const attendeeEmailInput = el("input", {
        name: "attendeeEmail",
        type: "email",
        maxlength: "254",
        autocomplete: "email",
        "aria-label": `Optional attendee email for ticket ${index + 1}`,
        placeholder: "Optional attendee email",
        value: item.attendeeEmail ?? "",
        disabled: !canEditAttendee,
      });
      const attendeePhoneInput = el("input", {
        name: "attendeePhone",
        type: "tel",
        maxlength: "32",
        autocomplete: "tel",
        "aria-label": `Optional attendee phone number for ticket ${index + 1}`,
        placeholder: "Optional attendee phone",
        value: item.attendeePhone ?? "",
        disabled: !canEditAttendee,
      });
      const saveAttendee = el("button", {
        className: "button button--secondary",
        type: "submit",
        disabled: !canEditAttendee,
      }, canEditAttendee ? "Save attendee details" : "Attendee details locked");
      attendeeForm.append(
        el("label", { className: "ticket-attendee-field" }, [
          el("span", { textContent: "Attendee name" }),
          attendeeInput,
        ]),
        el("label", { className: "ticket-attendee-field" }, [
          el("span", { textContent: "Attendee email" }),
          attendeeEmailInput,
        ]),
        el("label", { className: "ticket-attendee-field" }, [
          el("span", { textContent: "Attendee phone" }),
          attendeePhoneInput,
        ]),
        saveAttendee,
      );
      attendeeForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        saveAttendee.disabled = true;
        try {
          await updateTicketAttendee(ticket.reference, item.id, {
            attendeeName: attendeeInput.value,
            attendeeEmail: attendeeEmailInput.value,
            attendeePhone: attendeePhoneInput.value,
          });
          status.className = "form-message success-message";
          status.textContent = "Attendee details saved.";
          await onChanged();
        } catch (error) {
          status.className = "error";
          status.textContent = error.message;
          saveAttendee.disabled = !canEditAttendee;
        }
      });
      details.append(attendeeForm);
      if (item.attendeeHistory?.length) {
        const describeAttendee = (name, email, phone) => (
          [name, email, phone].filter(Boolean).join(" · ") || "No attendee details"
        );
        details.append(el("details", { className: "ticket-attendee-history" }, [
          el("summary", {}, `Attendee change history (${item.attendeeHistory.length})`),
          ...item.attendeeHistory.map((change) => el("p", {
            textContent: `${new Intl.DateTimeFormat("en-NG", {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(new Date(change.changedAt))}: ${
              describeAttendee(change.previousName, change.previousEmail, change.previousPhone)
            } -> ${
              describeAttendee(change.newName, change.newEmail, change.newPhone)
            }`,
          })),
        ]));
      }
      const download = el("button", {
        className: "button button--secondary",
        type: "button",
      }, "Download Ticket");
      download.addEventListener("click", async () => {
        download.disabled = true;
        download.textContent = "Preparing PDF...";
        try {
          const pdf = await downloadTicketPdf(ticket.reference, item.id);
          const objectUrl = URL.createObjectURL(pdf);
          const anchor = document.createElement("a");
          anchor.href = objectUrl;
          anchor.download = `ticket-${item.ticketCode}.pdf`;
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
          window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        } catch (error) {
          status.className = "error";
          status.textContent = error.message;
        } finally {
          download.disabled = false;
          download.textContent = "Download Ticket";
        }
      });
      const actions = el("div", { className: "individual-ticket__actions" });
      actions.append(download);
      if (item.status === "paid") {
        const share = el("button", {
          className: "button",
          type: "button",
        }, "Share Ticket");
        share.addEventListener("click", async () => {
          share.disabled = true;
          share.textContent = "Preparing link...";
          try {
            const result = await createTicketShareLink(ticket.reference, item.id);
            const shareUrl = new URL("/shared-ticket.html", location.origin);
            shareUrl.searchParams.set("token", result.token);
            openTicketShareDialog({
              ...item,
              eventTitle: item.eventTitle ?? ticket.eventTitle,
              eventDate: item.eventDate ?? ticket.eventDate,
              eventVenue: item.eventVenue ?? ticket.eventVenue,
              tierName: item.tierName ?? ticket.tierName,
            }, shareUrl.toString());
          } catch (error) {
            status.className = "error";
            status.textContent = error.message;
          } finally {
            share.disabled = false;
            share.textContent = "Share Ticket";
          }
        });
        actions.append(share);
      }
      const dialog = el("dialog", {
        className: "app-modal ticket-detail-dialog",
        "aria-label": `Ticket ${index + 1} details`,
      });
      const closeDialog = el("button", {
        className: "button button--secondary",
        type: "button",
      }, "Close");
      closeDialog.addEventListener("click", () => dialog.close());
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
      });
      dialog.addEventListener("close", () => dialog.remove(), { once: true });
      dialog.append(el("div", { className: "app-modal__panel" }, [
        details,
        el("div", { className: "app-modal__actions" }, [closeDialog]),
      ]));
      const viewTicket = el("button", {
        className: "button button--secondary",
        type: "button",
      }, "View Ticket");
      viewTicket.addEventListener("click", () => {
        document.body.append(dialog);
        dialog.showModal();
      });
      actions.prepend(viewTicket);
      compact.append(actions);
      ticketList.append(compact);
    }
    card.append(ticketList);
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
  const heading = document.querySelector(".page-shell > h1");
  const bookingReference = new URLSearchParams(location.search).get("booking");
  if (bookingReference) {
    const booking = loadedTickets.find(
      (item) => item.reference === bookingReference,
    );
    if (!booking) {
      if (heading) heading.textContent = "Booking not found";
      document.title = "Booking not found | Ticketing";
      container.replaceChildren(
        status,
        el("p", {
          className: "error",
          role: "alert",
          textContent: "This booking could not be found in your account.",
        }),
        el("a", {
          className: "button button--secondary",
          href: "/tickets.html",
        }, "Back to My Tickets"),
      );
      return;
    }
    if (heading) heading.textContent = `Tickets for ${booking.eventTitle}`;
    document.title = `${booking.eventTitle} tickets | Ticketing`;
    container.replaceChildren(
      status,
      el("a", {
        className: "booking-tickets__back",
        href: "/tickets.html",
      }, "Back to My Tickets"),
      ticketCard(booking, loadTickets),
    );
    return;
  }
  if (heading) heading.textContent = "My tickets";
  document.title = "My tickets | Ticketing";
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
      ? visibleTickets.map((ticket) => ticketCard(
        ticket,
        loadTickets,
        { showTicketDetails: false },
      ))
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
      location.assign(`/login.html?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`);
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
      location.assign(`/login.html?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`);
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
