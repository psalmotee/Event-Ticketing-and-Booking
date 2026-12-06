import { createHmac, timingSafeEqual } from "node:crypto";

function getSecret(explicitSecret, environment = process.env) {
  const secret = explicitSecret ?? environment.TICKET_SECRET;
  if (typeof secret !== "string" || secret.trim() === "") {
    throw new Error(
      "TICKET_SECRET is required and must be set to a private random value",
    );
  }
  return secret;
}

export function formatTicketCode(reference) {
  if (typeof reference !== "string" || reference.trim() === "") {
    throw new TypeError("A booking reference is required");
  }
  const compact = reference.trim().toUpperCase();
  return compact;
}

export function parseTicketCode(value) {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  const formatted = /^TKT-([A-Z0-9]{5})-([A-Z0-9]{5})-([0-9A-F]{8})-([0-9A-F]{8})$/.exec(code);
  if (formatted) {
    const reference = `${formatted[1]}${formatted[2]}`;
    const suppliedSignature = Buffer.from(`${formatted[3]}${formatted[4]}`, "hex");
    const expectedSignature = Buffer.from(
      createHmac("sha256", getSecret()).update(reference).digest("hex").slice(0, 16),
      "hex",
    );
    if (
      suppliedSignature.length === expectedSignature.length
      && timingSafeEqual(suppliedSignature, expectedSignature)
    ) {
      return reference;
    }
    return null;
  }
  if (/^[A-Z0-9]{10}$/.test(code)) return code;
  return /^[A-Z0-9-]{1,64}$/.test(code)
    ? code
    : null;
}

function base64UrlEncode(value) {
  return Buffer.from(value).toString("base64url");
}

function base64UrlDecode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid token encoding");
  return Buffer.from(value, "base64url");
}

function normalizeReference(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    return value.bookingReference ?? value.reference ?? value.ref;
  }
  return undefined;
}

export function signTicketToken(value, explicitSecret, issuedAt) {
  const ticketId = typeof value?.ticketId === "string"
    ? value.ticketId
    : undefined;
  const reference = normalizeReference(value);
  if (
    (!ticketId || ticketId.trim() === "")
    && (typeof reference !== "string" || reference.trim() === "")
  ) {
    throw new TypeError("A booking reference is required");
  }
  const iat =
    typeof issuedAt === "number"
      ? issuedAt
      : value?.issuedAt ?? value?.iat ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(iat) || iat < 0) {
    throw new TypeError("Issued-at time must be a non-negative integer");
  }
  const secret = getSecret(explicitSecret);
  const payload = ticketId
    ? { ticketId: ticketId.trim(), iat }
    : { reference: reference.trim(), iat };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = createHmac("sha256", secret)
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

export function verifyTicketToken(token, explicitSecret) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2 || parts.some((part) => part === "")) return null;

  let payloadBuffer;
  let suppliedSignature;
  let expectedSignature;
  try {
    payloadBuffer = base64UrlDecode(parts[0]);
    suppliedSignature = base64UrlDecode(parts[1]);
    const secret = getSecret(explicitSecret);
    expectedSignature = createHmac("sha256", secret)
      .update(parts[0])
      .digest();
  } catch {
    return null;
  }
  if (
    suppliedSignature.length !== expectedSignature.length ||
    !timingSafeEqual(suppliedSignature, expectedSignature)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(payloadBuffer.toString("utf8"));
    if (
      (typeof payload.reference !== "string" && typeof payload.ticketId !== "string") ||
      !Number.isSafeInteger(payload.iat) ||
      payload.iat < 0
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export const signTicket = signTicketToken;
export const verifyTicket = verifyTicketToken;
