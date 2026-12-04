import { checkInTicket, listStaffCheckins } from "../api.js";
import { clearSession, loadCurrentUser } from "../session.js";
import { el } from "../ui.js";

const form = document.querySelector("#checkin-form");
const result = document.querySelector("#checkin-result");
const checkins = document.querySelector("#checkin-list");
const checkinsStatus = document.querySelector("#checkin-list-status");
const scannerVideo = document.querySelector("#scanner-video");
const scannerStatus = document.querySelector("#scanner-status");
const startScannerButton = document.querySelector("#start-scanner");
const stopScannerButton = document.querySelector("#stop-scanner");
let cameraStream;
let barcodeDetector;
let scanTimer;
let scanning = false;
let detectionInProgress = false;

function stopScanner() {
  scanning = false;
  window.clearTimeout(scanTimer);
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = undefined;
  scannerVideo.srcObject = null;
  scannerVideo.hidden = true;
  stopScannerButton.hidden = true;
  startScannerButton.hidden = false;
}

async function scanFrame() {
  if (!scanning) return;
  if (scannerVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !detectionInProgress) {
    detectionInProgress = true;
    try {
      const [barcode] = await barcodeDetector.detect(scannerVideo);
      if (barcode?.rawValue) {
        document.querySelector("#code").value = barcode.rawValue;
        scannerStatus.textContent = "QR code scanned. Checking ticket in...";
        stopScanner();
        form.requestSubmit();
        return;
      }
    } catch (error) {
      stopScanner();
      scannerStatus.className = "form-message error";
      scannerStatus.textContent = `Could not read a QR code: ${error.message}`;
      return;
    } finally {
      detectionInProgress = false;
    }
  }
  scanTimer = window.setTimeout(scanFrame, 300);
}

startScannerButton.addEventListener("click", async () => {
  scannerStatus.className = "form-message";
  if (!("BarcodeDetector" in window)) {
    scannerStatus.textContent = "QR scanning is not supported in this browser. Enter the ticket code manually.";
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    scannerStatus.textContent = "Camera access requires a secure connection. Enter the ticket code manually.";
    return;
  }
  startScannerButton.disabled = true;
  try {
    barcodeDetector = new window.BarcodeDetector({ formats: ["qr_code"] });
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
    });
    scannerVideo.srcObject = cameraStream;
    scannerVideo.hidden = false;
    await scannerVideo.play();
    scanning = true;
    stopScannerButton.hidden = false;
    startScannerButton.hidden = true;
    scannerStatus.textContent = "Point the camera at the ticket QR code.";
    scanFrame();
  } catch (error) {
    stopScanner();
    scannerStatus.className = "form-message error";
    scannerStatus.textContent = `Could not start the camera: ${error.message}`;
  } finally {
    startScannerButton.disabled = false;
  }
});

stopScannerButton.addEventListener("click", () => {
  stopScanner();
  scannerStatus.textContent = "Camera stopped.";
});
window.addEventListener("pagehide", stopScanner);

function renderCheckins(rows) {
  if (!Array.isArray(rows)) {
    throw new TypeError("The server returned an invalid check-in list");
  }
  if (!rows.length) {
    checkins.replaceChildren(el("p", {
      className: "empty-state",
      textContent: "No tickets have been checked in yet.",
    }));
    return;
  }
  checkins.replaceChildren(...rows.map((entry) => el("article", {
    className: "checkin-record",
  }, [
    el("div", {}, [
      el("p", { className: "eyebrow", textContent: entry.eventTitle }),
      el("h3", { textContent: entry.attendeeName }),
      el("p", { className: "muted", textContent: entry.attendeeEmail ?? "" }),
    ]),
    el("div", { className: "checkin-record__details" }, [
      el("span", { textContent: `${entry.quantity} × ${entry.tierName}` }),
      el("code", {
        className: "ticket-code",
        textContent: entry.ticketCode,
      }),
      el("span", {
        textContent: entry.checkedInAt
          ? new Intl.DateTimeFormat("en-NG", {
            dateStyle: "medium",
            timeStyle: "short",
          }).format(new Date(entry.checkedInAt))
          : "",
      }),
    ]),
  ])));
}

async function loadCheckins() {
  checkinsStatus.textContent = "Loading check-ins...";
  try {
    renderCheckins(await listStaffCheckins());
    checkinsStatus.textContent = "";
  } catch (error) {
    checkinsStatus.textContent = error.message;
    checkinsStatus.className = "error";
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  button.textContent = "Checking ticket...";
  result.replaceChildren();
  try {
    const body = await checkInTicket(
      document.querySelector("#code").value.trim(),
      document.querySelector("#event-id").value.trim(),
    );
    result.replaceChildren(el("p", {
      className: "success-message",
      role: "status",
      textContent: `Admitted ticket ${body.ticketCode ?? body.reference}.`,
    }));
    form.reset();
    await loadCheckins();
  } catch (error) {
    result.replaceChildren(el("p", {
      className: "error",
      role: "alert",
      textContent: error.message,
    }));
  } finally {
    button.disabled = false;
    button.textContent = "Check in";
  }
});

async function init() {
  try {
    const user = await loadCurrentUser();
    if (!user) {
      location.assign(`/login.html?next=${encodeURIComponent("/checkin.html")}`);
      return;
    }
    if (user.role !== "staff") {
      form.hidden = true;
      checkinsStatus.textContent = "This page is for staff accounts.";
      checkinsStatus.className = "error";
      return;
    }
    await loadCheckins();
  } catch (error) {
    clearSession();
    result.replaceChildren(el("p", {
      className: "error",
      role: "alert",
      textContent: error.message,
    }));
    location.assign(`/login.html?next=${encodeURIComponent("/checkin.html")}`);
  }
}

init();
