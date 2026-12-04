import { clearSession, getStoredUser } from "./session.js";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./api.js";

const header = document.querySelector(".site-header");
if (header) {
  const user = getStoredUser();
  const discoverLink = header.querySelector('.main-nav a[href="/index.html"]');
  if (discoverLink) {
    discoverLink.hidden = user?.role === "organizer" || user?.role === "staff";
  }
  const organizerLink = header.querySelector('.main-nav a[href="/organizer.html"]');
  if (organizerLink) organizerLink.hidden = user?.role !== "organizer";
  const ticketsLink = header.querySelector('.main-nav a[href="/tickets.html"]');
  if (ticketsLink) ticketsLink.hidden = user?.role !== "attendee";
  const waitlistLink = header.querySelector('.main-nav a[href="/waitlist.html"]');
  if (waitlistLink) waitlistLink.hidden = user?.role !== "attendee";
  const checkinLink = header.querySelector('.main-nav a[href="/checkin.html"]');
  if (checkinLink) checkinLink.hidden = user?.role !== "staff";

  const authSlot = header.querySelector("[data-header-auth]");
  if (authSlot && user) {
    const notificationArea = document.createElement("div");
    notificationArea.className = "notification-center";
    const notificationButton = document.createElement("button");
    notificationButton.className = "notification-toggle";
    notificationButton.type = "button";
    notificationButton.setAttribute("aria-expanded", "false");
    notificationButton.setAttribute("aria-label", "Notifications");
    const notificationPanel = document.createElement("section");
    notificationPanel.className = "notification-panel";
    notificationPanel.hidden = true;
    notificationPanel.setAttribute("aria-label", "Notifications");
    let notifications = [];

    function renderNotifications() {
      const unreadCount = notifications.filter((item) => !item.readAt).length;
      notificationButton.replaceChildren(
        document.createTextNode("Notifications"),
      );
      if (unreadCount) {
        const badge = document.createElement("span");
        badge.className = "notification-badge";
        badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
        notificationButton.append(badge);
      }

      const heading = document.createElement("div");
      heading.className = "notification-panel__header";
      const title = document.createElement("strong");
      title.textContent = "Notifications";
      heading.append(title);
      if (unreadCount) {
        const markAll = document.createElement("button");
        markAll.className = "notification-mark-all";
        markAll.type = "button";
        markAll.textContent = "Mark all read";
        markAll.addEventListener("click", async () => {
          try {
            await markAllNotificationsRead();
            notifications = notifications.map((item) => ({
              ...item,
              readAt: item.readAt ?? new Date().toISOString(),
            }));
            renderNotifications();
          } catch (error) {
            renderError(error);
          }
        });
        heading.append(markAll);
      }

      const list = document.createElement("div");
      list.className = "notification-list";
      if (notifications.length) {
        for (const notification of notifications) {
          const link = document.createElement("a");
          link.className = `notification-item${notification.readAt ? "" : " notification-item--unread"}`;
          link.href = notification.href;
          link.dataset.notificationId = notification.id;
          const itemTitle = document.createElement("strong");
          itemTitle.textContent = notification.title;
          const message = document.createElement("span");
          message.textContent = notification.message;
          const created = document.createElement("time");
          created.dateTime = notification.createdAt;
          created.textContent = new Intl.DateTimeFormat("en-NG", {
            dateStyle: "medium",
            timeStyle: "short",
          }).format(new Date(notification.createdAt));
          link.append(itemTitle, message, created);
          link.addEventListener("click", (event) => {
            if (notification.readAt) return;
            event.preventDefault();
            markNotificationRead(notification.id)
              .then(() => { location.assign(notification.href); })
              .catch(renderError);
          });
          list.append(link);
        }
      } else {
        const empty = document.createElement("p");
        empty.className = "notification-empty";
        empty.textContent = "You’re all caught up.";
        list.append(empty);
      }
      notificationPanel.replaceChildren(heading, list);
    }

    function renderError(error) {
      const message = document.createElement("p");
      message.className = "notification-error";
      message.textContent = `Could not load notifications: ${error.message}`;
      notificationPanel.append(message);
    }

    async function refreshNotifications() {
      try {
        const result = await listNotifications();
        if (!Array.isArray(result)) throw new TypeError("Invalid notifications response");
        notifications = result;
        renderNotifications();
      } catch (error) {
        renderError(error);
      }
    }

    notificationButton.addEventListener("click", () => {
      const open = notificationPanel.hidden;
      notificationPanel.hidden = !open;
      notificationButton.setAttribute("aria-expanded", String(open));
      if (open) refreshNotifications();
    });
    document.addEventListener("click", (event) => {
      if (!notificationArea.contains(event.target)) {
        notificationPanel.hidden = true;
        notificationButton.setAttribute("aria-expanded", "false");
      }
    });
    notificationArea.append(notificationButton, notificationPanel);

    const identity = document.createElement("div");
    identity.className = "header-user";

    const details = document.createElement("span");
    details.className = "header-user__identity";
    const name = document.createElement("strong");
    name.textContent = user.name || user.email;
    const role = document.createElement("span");
    role.className = "header-user__role";
    role.textContent = user.role;
    details.append(name, role);

    const logout = document.createElement("button");
    logout.className = "button button--secondary header-logout";
    logout.type = "button";
    logout.textContent = "Log out";
    logout.addEventListener("click", () => {
      clearSession();
      location.assign("/index.html");
    });

    identity.append(details, logout);
    authSlot.replaceChildren(notificationArea, identity);
    refreshNotifications();
    window.setInterval(() => {
      if (document.visibilityState === "visible") refreshNotifications();
    }, 30_000);
  } else if (authSlot && !header.hasAttribute("data-account-page")) {
    const loginLink = document.createElement("a");
    loginLink.className = "header-action";
    loginLink.href = "/login.html";
    loginLink.textContent = "Log in";
    authSlot.replaceChildren(loginLink);
  }
}
