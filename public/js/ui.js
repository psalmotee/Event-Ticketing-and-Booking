export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null) continue;
    if (key === "textContent") node.textContent = value;
    else if (key === "className") node.className = value;
    else if (key === "dataset") {
      for (const [name, dataValue] of Object.entries(value))
        node.dataset[name] = dataValue;
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (typeof value === "boolean") {
      if (value) node.setAttribute(key, "");
    } else {
      node.setAttribute(key, value);
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child == null) continue;
    node.append(
      child instanceof Node ? child : document.createTextNode(String(child)),
    );
  }
  return node;
}

export function formatPrice(priceCents) {
  if (!Number.isSafeInteger(priceCents) || priceCents < 0) {
    throw new TypeError("Price must be a non-negative whole number of cents");
  }
  const naira = priceCents / 100;
  return `₦${naira.toLocaleString("en-NG", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  })}`;
}

export function showTicketCancellationModal({
  eventTitle,
  tierName,
  ticketQuantity,
  amountCents,
  refundPercentage,
}) {
  return new Promise((resolve) => {
    let selectedQuantity = null;
    const title = el("h2", {
      id: "ticket-cancellation-title",
      textContent: "Cancel tickets?",
    });
    const quantityInput = el("input", {
      id: "ticket-cancellation-quantity",
      name: "quantity",
      type: "number",
      min: "1",
      max: String(ticketQuantity),
      step: "1",
      value: String(ticketQuantity),
      inputmode: "numeric",
      required: true,
    });
    const validationMessage = el("p", {
      className: "app-modal__error",
      role: "alert",
      "aria-live": "assertive",
    });
    const refundEstimate = el("p", {
      className: "app-modal__estimate",
      "aria-live": "polite",
    });
    const form = el("form", { className: "app-modal__form", novalidate: true });
    const dialog = el("dialog", {
      className: "app-modal",
      "aria-labelledby": title.id,
      "aria-describedby": "ticket-cancellation-summary",
    });
    const cancelButton = el("button", {
      type: "button",
      className: "button button--secondary",
    }, "Keep tickets");
    const confirmButton = el("button", {
      type: "submit",
      className: "button",
    }, "Cancel selected tickets");

    function updateRefundEstimate() {
      if (refundPercentage == null || amountCents == null) return;
      const quantity = quantityInput.valueAsNumber;
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > ticketQuantity) {
        refundEstimate.textContent = "Enter a valid ticket quantity to see the estimate.";
        return;
      }
      const cancelledAmountCents = Math.round(
        amountCents * quantity / ticketQuantity,
      );
      refundEstimate.textContent = `Estimated refund: ${formatPrice(
        Math.floor(cancelledAmountCents * refundPercentage / 100),
      )} (${refundPercentage}% under the event refund policy).`;
    }

    quantityInput.addEventListener("input", () => {
      quantityInput.removeAttribute("aria-invalid");
      validationMessage.textContent = "";
      updateRefundEstimate();
    });
    cancelButton.addEventListener("click", () => dialog.close("cancel"));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const quantity = quantityInput.valueAsNumber;
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > ticketQuantity) {
        quantityInput.setAttribute("aria-invalid", "true");
        validationMessage.textContent = `Enter a whole number between 1 and ${ticketQuantity}.`;
        quantityInput.focus();
        return;
      }
      selectedQuantity = quantity;
      dialog.close("confirm");
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close("cancel");
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(selectedQuantity === null ? null : { quantity: selectedQuantity });
    }, { once: true });

    form.append(
      el("p", {
        id: "ticket-cancellation-summary",
        className: "app-modal__summary",
        textContent: `${eventTitle} · ${tierName}`,
      }),
      el("p", {
        className: "app-modal__description",
        textContent: `Choose how many of your ${ticketQuantity} tickets to cancel.`,
      }),
      el("div", { className: "app-modal__field" }, [
        el("label", { for: quantityInput.id }, "Tickets to cancel"),
        quantityInput,
      ]),
      refundPercentage == null ? null : refundEstimate,
      validationMessage,
      el("div", { className: "app-modal__actions" }, [
        cancelButton,
        confirmButton,
      ]),
    );
    dialog.append(el("div", { className: "app-modal__panel" }, [title, form]));
    document.body.append(dialog);
    updateRefundEstimate();
    dialog.showModal();
    quantityInput.focus();
  });
}
