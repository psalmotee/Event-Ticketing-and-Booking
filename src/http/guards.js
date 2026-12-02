import { DomainError } from "../domain/errors.js";

export function requireUser(request) {
  const userId =
    request?.headers?.["x-user-id"] ??
    request?.headers?.["x-user"] ??
    request?.user?.id;
  if (typeof userId !== "string" || userId.trim() === "") {
    throw new DomainError("VALIDATION", "Authentication is required");
  }
  return userId.trim();
}

function authorizationRole(request) {
  const authorization = request?.headers?.authorization;
  if (typeof authorization !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) return undefined;
  try {
    const payload = JSON.parse(
      Buffer.from(match[1].split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    return payload.role;
  } catch {
    return undefined;
  }
}

export function requireRole(request, requiredRole) {
  if (typeof requiredRole !== "string") {
    throw new TypeError("A required role is required");
  }
  const role =
    request?.headers?.["x-user-role"] ??
    request?.headers?.["x-role"] ??
    request?.user?.role ??
    authorizationRole(request);
  if (role !== requiredRole) {
    throw new DomainError("FORBIDDEN", "Insufficient role");
  }
  return request;
}
