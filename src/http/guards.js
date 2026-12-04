import { DomainError } from "../domain/errors.js";
import { verifyToken } from "../lib/token.js";

export function requireUser(request) {
  const authorization = request?.headers?.authorization;
  const match =
    typeof authorization === "string"
      ? /^Bearer ([^\s]+)$/i.exec(authorization)
      : null;
  if (!match) {
    throw new DomainError(
      "UNAUTHENTICATED",
      "A valid bearer token is required",
    );
  }
  return verifyToken(match[1]);
}

export function requireRole(user, ...roles) {
  if (!user || !roles.includes(user.role)) {
    throw new DomainError(
      "FORBIDDEN",
      "You do not have permission to perform this action",
    );
  }
  return user;
}
