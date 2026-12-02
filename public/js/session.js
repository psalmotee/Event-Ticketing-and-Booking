const TOKEN_KEY = "ticketing.token";
const USER_KEY = "ticketing.user";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function getStoredUser() {
  const value = localStorage.getItem(USER_KEY);
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    clearSession();
    return null;
  }
}

export function saveSession({ token, user }) {
  if (typeof token !== "string" || !user?.id) {
    throw new TypeError("The server returned an invalid session");
  }
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

async function authRequest(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result?.error?.message ?? "The request failed");
    error.code = result?.error?.code ?? "REQUEST_FAILED";
    throw error;
  }
  saveSession(result);
  return result.user;
}

export function signup(details) {
  return authRequest("/api/auth/signup", details);
}

export function login(credentials) {
  return authRequest("/api/auth/login", credentials);
}

export async function loadCurrentUser() {
  const token = getToken();
  if (!token) return null;
  const response = await fetch("/api/auth/me", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) clearSession();
    const error = new Error(result?.error?.message ?? "Could not load your account");
    error.code = result?.error?.code ?? "REQUEST_FAILED";
    throw error;
  }
  localStorage.setItem(USER_KEY, JSON.stringify(result.user));
  return result.user;
}
