import { el } from "../ui.js";

const form = document.querySelector("#checkin-form");
const result = document.querySelector("#checkin-result");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  result.replaceChildren(el("p", { textContent: "Checking..." }));
  const response = await fetch("/api/checkin", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-user-role": "staff",
    },
    body: JSON.stringify({
      code: document.querySelector("#code").value.trim(),
      eventId: document.querySelector("#event-id").value.trim() || undefined,
    }),
  });
  const body = await response.json();
  if (!response.ok) {
    const details = body.error.details?.checkedInAt;
    result.replaceChildren(
      el("p", { className: "error", textContent: details
        ? `${body.error.message}. First used: ${details}`
        : body.error.message }),
    );
    return;
  }
  result.replaceChildren(
    el("p", { className: "success", textContent: `Admitted booking ${body.reference}` }),
  );
});
