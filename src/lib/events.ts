import { EventEmitter } from "events";
import type { Notification } from "@prisma/client";

const emitter = new EventEmitter();
emitter.setMaxListeners(100);

export function emitNotification(userId: string, notification: Notification) {
  emitter.emit(`notification:${userId}`, notification);
}

export function onNotification(
  userId: string,
  handler: (notification: Notification) => void
): () => void {
  const channel = `notification:${userId}`;
  emitter.on(channel, handler);
  return () => {
    emitter.off(channel, handler);
  };
}
