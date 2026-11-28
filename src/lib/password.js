import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 64;

export async function hashPassword(password) {
  if (typeof password !== "string") throw new TypeError("Password must be a string");
  const salt = randomBytes(16);
  const derivedKey = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("base64url")}$${derivedKey.toString("base64url")}`;
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== "string" || typeof storedHash !== "string") return false;
  const [algorithm, saltText, keyText, extra] = storedHash.split("$");
  if (algorithm !== "scrypt" || !saltText || !keyText || extra !== undefined) return false;

  let salt;
  let expectedKey;
  try {
    salt = Buffer.from(saltText, "base64url");
    expectedKey = Buffer.from(keyText, "base64url");
  } catch {
    return false;
  }
  if (salt.length !== 16 || expectedKey.length !== KEY_LENGTH) return false;

  const actualKey = await scrypt(password, salt, KEY_LENGTH);
  return timingSafeEqual(actualKey, expectedKey);
}
