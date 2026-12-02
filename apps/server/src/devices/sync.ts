import { getAllUsers, getUser } from "./commands.js";
import type { DeviceSession } from "./session.js";
import type { DeviceStore, SavedDeviceUser } from "./store.js";

function deviceId(session: DeviceSession): number {
  if (!session.device) throw new Error("session has no device");
  return session.device.id;
}

/** Download every user from the device and replace our saved copy. */
export async function syncDeviceUsers(session: DeviceSession, store: DeviceStore): Promise<SavedDeviceUser[]> {
  const users = await getAllUsers(session);
  await store.replaceDeviceUsers(deviceId(session), users);
  return store.listDeviceUsers(deviceId(session));
}

/** Re-read one user from the device after a change, so our copy shows what the device really holds. */
export async function refreshDeviceUser(session: DeviceSession, store: DeviceStore, userId: string): Promise<void> {
  const user = await getUser(session, userId);
  if (user) await store.upsertDeviceUser(deviceId(session), user);
  else await store.removeDeviceUser(deviceId(session), userId);
}
