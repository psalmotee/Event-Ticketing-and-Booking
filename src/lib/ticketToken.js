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
  const reference = normalizeReference(value);
  if (typeof reference !== "string" || reference.trim() === "") {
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
  const payload = { reference: reference.trim(), iat };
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
      typeof payload.reference !== "string" ||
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
