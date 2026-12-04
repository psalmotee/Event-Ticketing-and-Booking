import { newId } from "../domain/ids.js";

export async function createNotification(
  repository,
  { userId, type, title, message, href },
) {
  if (!userId || typeof repository.addNotification !== "function") return;
  await repository.addNotification({
    id: newId(),
    userId,
    type,
    title,
    message,
    href,
    createdAt: new Date().toISOString(),
  });
}
