import { clearSession, getStoredUser } from "./session.js";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./api.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgIcon(paths, size = 20) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function createBellIcon() {
  return createSvgIcon(
    [
      "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9",
      "M10.3 21a1.94 1.94 0 0 0 3.4 0",
    ],
    19,
  );
}

function createMenuIcon() {
  return createSvgIcon(["M4 6h16", "M4 12h16", "M4 18h16"], 20);
}

function createCloseIcon() {
  return createSvgIcon(["M18 6 6 18", "M6 6l12 12"], 20);
}

function createLogoutHandler() {
  return () => {
    clearSession();
    location.assign("/index.html");
  };
}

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

  let closeNotifications = () => {};
  const authSlot = header.querySelector("[data-header-auth]");
  if (authSlot && user) {
    const notificationArea = document.createElement("div");
    notificationArea.className = "notification-center";
    const notificationButton = document.createElement("button");
    notificationButton.className = "notification-toggle";
    notificationButton.type = "button";
    notificationButton.setAttribute("aria-expanded", "false");
    notificationButton.setAttribute("aria-label", "Notifications");
    notificationButton.title = "Notifications";
    notificationButton.append(createBellIcon());

    const notificationPanel = document.createElement("section");
    notificationPanel.className = "notification-panel";
    notificationPanel.hidden = true;
    notificationPanel.setAttribute("aria-label", "Notifications");
    let notifications = [];

    function renderNotifications() {
      const unreadCount = notifications.filter((item) => !item.readAt).length;
      notificationButton.setAttribute(
        "aria-label",
        unreadCount
          ? `Notifications (${unreadCount} unread)`
          : "Notifications",
      );
      notificationButton.replaceChildren(createBellIcon());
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
              .then(() => {
                location.assign(notification.href);
              })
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
        if (!Array.isArray(result)) {
          throw new TypeError("Invalid notifications response");
        }
        notifications = result;
        renderNotifications();
      } catch (error) {
        renderError(error);
      }
    }

    closeNotifications = () => {
      notificationPanel.hidden = true;
      notificationButton.setAttribute("aria-expanded", "false");
    };

    notificationButton.addEventListener("click", () => {
      const open = notificationPanel.hidden;
      notificationPanel.hidden = !open;
      notificationButton.setAttribute("aria-expanded", String(open));
      if (open) refreshNotifications();
    });
    document.addEventListener("click", (event) => {
      if (!notificationArea.contains(event.target)) {
        closeNotifications();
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
    logout.addEventListener("click", createLogoutHandler());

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

  const visibleLinks = [...header.querySelectorAll(".main-nav a")].filter(
    (link) => !link.hidden,
  );
  const showMobileSidebar =
    visibleLinks.length > 0 ||
    Boolean(user) ||
    !header.hasAttribute("data-account-page");

  if (showMobileSidebar) {
    const menuButton = document.createElement("button");
    menuButton.className = "nav-menu-toggle";
    menuButton.type = "button";
    menuButton.setAttribute("aria-label", "Open navigation menu");
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-controls", "mobile-sidebar");
    menuButton.append(createMenuIcon());
    header.append(menuButton);

    const backdrop = document.createElement("div");
    backdrop.className = "mobile-sidebar-backdrop";
    backdrop.hidden = true;

    const sidebar = document.createElement("aside");
    sidebar.id = "mobile-sidebar";
    sidebar.className = "mobile-sidebar";
    sidebar.setAttribute("aria-label", "Navigation menu");
    sidebar.hidden = true;

    const sidebarHeader = document.createElement("div");
    sidebarHeader.className = "mobile-sidebar__header";
    const sidebarBrand = document.createElement("span");
    sidebarBrand.className = "mobile-sidebar__brand";
    const brandMark = document.createElement("span");
    brandMark.className = "brand-mark";
    brandMark.setAttribute("aria-hidden", "true");
    brandMark.textContent = "T";
    const brandText = document.createElement("strong");
    brandText.textContent = "Ticketing";
    sidebarBrand.append(brandMark, brandText);

    const closeButton = document.createElement("button");
    closeButton.className = "mobile-sidebar__close";
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "Close navigation menu");
    closeButton.append(createCloseIcon());
    sidebarHeader.append(sidebarBrand, closeButton);

    const sidebarNav = document.createElement("nav");
    sidebarNav.className = "mobile-sidebar__nav";
    sidebarNav.setAttribute("aria-label", "Mobile navigation");
    for (const sourceLink of visibleLinks) {
      const link = document.createElement("a");
      link.href = sourceLink.getAttribute("href");
      link.textContent = sourceLink.textContent;
      if (sourceLink.classList.contains("main-nav__active")) {
        link.className = "mobile-sidebar__active";
        link.setAttribute("aria-current", "page");
      }
      link.addEventListener("click", () => setSidebarOpen(false));
      sidebarNav.append(link);
    }

    const sidebarFooter = document.createElement("div");
    sidebarFooter.className = "mobile-sidebar__footer";
    if (user) {
      const sidebarUser = document.createElement("div");
      sidebarUser.className = "mobile-sidebar__user";
      const sidebarName = document.createElement("strong");
      sidebarName.textContent = user.name || user.email;
      const sidebarRole = document.createElement("span");
      sidebarRole.className = "header-user__role";
      sidebarRole.textContent = user.role;
      sidebarUser.append(sidebarName, sidebarRole);

      const sidebarLogout = document.createElement("button");
      sidebarLogout.className = "button button--secondary mobile-sidebar__logout";
      sidebarLogout.type = "button";
      sidebarLogout.textContent = "Log out";
      sidebarLogout.addEventListener("click", createLogoutHandler());
      sidebarFooter.append(sidebarUser, sidebarLogout);
    } else if (!header.hasAttribute("data-account-page")) {
      const sidebarLogin = document.createElement("a");
      sidebarLogin.className = "button mobile-sidebar__login";
      sidebarLogin.href = "/login.html";
      sidebarLogin.textContent = "Log in";
      sidebarFooter.append(sidebarLogin);
    }

    sidebar.append(sidebarHeader, sidebarNav);
    if (sidebarFooter.childElementCount > 0) {
      sidebar.append(sidebarFooter);
    }
    document.body.append(backdrop, sidebar);

    function setSidebarOpen(open) {
      if (open) closeNotifications();
      backdrop.hidden = !open;
      sidebar.hidden = !open;
      menuButton.setAttribute("aria-expanded", String(open));
      document.body.classList.toggle("sidebar-open", open);
      if (open) {
        closeButton.focus();
      } else if (sidebar.contains(document.activeElement)) {
        menuButton.focus();
      }
    }

    menuButton.addEventListener("click", () => {
      setSidebarOpen(sidebar.hidden);
    });
    closeButton.addEventListener("click", () => setSidebarOpen(false));
    backdrop.addEventListener("click", () => setSidebarOpen(false));
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      closeNotifications();
      if (!sidebar.hidden) setSidebarOpen(false);
    });
    window.matchMedia("(min-width: 761px)").addEventListener("change", (event) => {
      if (event.matches && !sidebar.hidden) setSidebarOpen(false);
    });
  }
}
