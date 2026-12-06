import PDFDocument from "pdfkit";

function formatEventDate(value) {
  if (!value) return "Date to be announced";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date(value));
}

export function createTicketPdf(ticket, qrCode) {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: "A4",
      margin: 48,
      compress: false,
    });
    const chunks = [];
    document.on("data", (chunk) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    document.font("Helvetica-Bold")
      .fontSize(22)
      .fillColor("#241b3d")
      .text(ticket.eventName, { width: 500 });
    document.moveDown(0.7);
    document.font("Helvetica")
      .fontSize(13)
      .fillColor("#514b61")
      .text(`Date: ${formatEventDate(ticket.eventDate)}`)
      .text(`Venue: ${ticket.eventVenue}`)
      .text(`Ticket type: ${ticket.ticketType}`)
      .text(`Attendee: ${ticket.attendeeName || "Not provided"}`);
    document.moveDown(0.8);
    document.font("Helvetica-Bold")
      .fontSize(12)
      .fillColor("#241b3d")
      .text("Ticket code:");
    document.font("Courier-Bold")
      .fontSize(16)
      .text(ticket.ticketCode);
    document.font("Helvetica")
      .fontSize(10)
      .fillColor("#514b61")
      .text(`Ticket status: ${ticket.status.replaceAll("_", " ")}`)
      .text(`Check-in: ${ticket.checkInStatus.replaceAll("_", " ")}`);
    document.moveDown(1);
    document.image(qrCode, {
      fit: [230, 230],
      align: "center",
    });
    document.moveDown(0.8);
    document.font("Helvetica")
      .fontSize(10)
      .fillColor("#514b61")
      .text("Present this QR code or ticket code at event entry.", {
        align: "center",
      });
    document.end();
  });
}
