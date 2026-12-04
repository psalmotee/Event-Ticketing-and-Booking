import { el } from "../ui.js";
import { getToken, login, signup } from "../session.js";

const nextPath = new URLSearchParams(location.search).get("next");
const safeNextPath = nextPath?.startsWith("/") && !nextPath.startsWith("//")
  ? nextPath
  : null;

function destination(user) {
  if (safeNextPath) return safeNextPath;
  if (user.role === "organizer") return "/organizer.html";
  if (user.role === "staff") return "/checkin.html";
  return "/tickets.html";
}

for (const form of document.querySelectorAll("form")) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const errorNode = form.querySelector('[role="alert"]');
    const originalText = button.textContent;
    errorNode.textContent = "";
    button.disabled = true;
    button.textContent = "Please wait...";
    const details = Object.fromEntries(new FormData(form));
    try {
      const user = form.id === "signup-form"
        ? await signup(details)
        : await login(details);
      location.assign(destination(user));
    } catch (error) {
      errorNode.textContent = error.message;
      button.disabled = false;
      button.textContent = originalText;
    }
  });
}

if (getToken()) {
  const message = document.querySelector("#page-message");
  message.textContent = "You are already signed in. Continue to your account page when ready.";
}
