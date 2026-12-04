import { DomainError } from "../domain/errors.js";
import { newId } from "../domain/ids.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { signToken } from "../lib/token.js";

const ROLES = new Set(["attendee", "organizer", "staff"]);

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

function normalizeSignup(details) {
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    throw new DomainError("VALIDATION", "Signup details must be an object");
  }
  const name = typeof details.name === "string" ? details.name.trim() : "";
  const email = typeof details.email === "string" ? details.email.trim().toLowerCase() : "";
  const password = details.password;
  const role = details.role ?? "attendee";
  if (!name || name.length > 100) {
    throw new DomainError("VALIDATION", "Name is required and must be 100 characters or fewer");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new DomainError("VALIDATION", "A valid email is required");
  }
  if (typeof password !== "string" || password.length < 8) {
    throw new DomainError("VALIDATION", "Password must be at least 8 characters");
  }
  if (!ROLES.has(role)) {
    throw new DomainError("VALIDATION", "Role must be attendee, organizer or staff");
  }
  return { name, email, password, role };
}

function credentialsError() {
  return new DomainError("INVALID_CREDENTIALS", "Invalid email or password");
}

export async function signupService(repository, details) {
  const { name, email, password, role } = normalizeSignup(details);
  if (await repository.getUserByEmail(email)) {
    throw new DomainError("EMAIL_TAKEN", "Email is already registered");
  }
  const user = {
    id: newId(),
    name,
    email,
    role,
    passwordHash: await hashPassword(password),
  };
  const token = signToken(user);
  try {
    await repository.createUser(user);
  } catch (error) {
    if (
      error?.code === "EMAIL_TAKEN"
      || (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT"))
    ) {
      throw new DomainError("EMAIL_TAKEN", "Email is already registered");
    }
    throw error;
  }
  return { user: publicUser(user), token };
}

export async function loginService(repository, details) {
  const email = typeof details?.email === "string" ? details.email.trim().toLowerCase() : "";
  const password = details?.password;
  if (!email || typeof password !== "string") throw credentialsError();
  const user = await repository.getUserByEmail(email);
  if (!user || !await verifyPassword(password, user.passwordHash)) {
    throw credentialsError();
  }
  return { user: publicUser(user), token: signToken(user) };
}

export async function currentUserService(repository, userId) {
  const user = await repository.getUserById(userId);
  if (!user) throw new DomainError("UNAUTHENTICATED", "A valid bearer token is required");
  return publicUser(user);
}
