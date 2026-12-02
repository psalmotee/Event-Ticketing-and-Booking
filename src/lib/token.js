import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "../domain/errors.js";

const TOKEN_LIFETIME_SECONDS = 60 * 60;

function getSecret(secret) {
  const value = secret ?? process.env.JWT_SECRET;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("JWT_SECRET environment variable is required");
  }
  return value;
}

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signature(input, secret) {
  return createHmac("sha256", secret).update(input).digest();
}

export function signToken(user, {
  secret,
  expiresInSeconds = TOKEN_LIFETIME_SECONDS,
  now = Math.floor(Date.now() / 1000),
} = {}) {
  const key = getSecret(secret);
  if (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds <= 0) {
    throw new TypeError("expiresInSeconds must be a positive integer");
  }
  const header = encodeJson({ alg: "HS256", typ: "JWT" });
  const payload = encodeJson({
    sub: user.id,
    email: user.email,
    role: user.role,
    iat: now,
    exp: now + expiresInSeconds,
  });
  const content = `${header}.${payload}`;
  return `${content}.${signature(content, key).toString("base64url")}`;
}

export function verifyToken(token, { secret, now = Math.floor(Date.now() / 1000) } = {}) {
  try {
    const key = getSecret(secret);
    if (typeof token !== "string") throw new Error("Malformed token");
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
      throw new Error("Malformed token");
    }
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    if (header?.alg !== "HS256") throw new Error("Unsupported token algorithm");
    const expectedSignature = signature(`${headerPart}.${payloadPart}`, key);
    const actualSignature = Buffer.from(signaturePart, "base64url");
    if (
      actualSignature.length !== expectedSignature.length
      || !timingSafeEqual(actualSignature, expectedSignature)
    ) {
      throw new Error("Invalid token signature");
    }
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    if (
      typeof payload.sub !== "string"
      || typeof payload.email !== "string"
      || !["attendee", "organizer", "staff"].includes(payload.role)
      || !Number.isSafeInteger(payload.exp)
      || payload.exp <= now
    ) {
      throw new Error("Invalid or expired token");
    }
    return { id: payload.sub, email: payload.email, role: payload.role };
  } catch {
    throw new DomainError("UNAUTHENTICATED", "A valid bearer token is required");
  }
}
