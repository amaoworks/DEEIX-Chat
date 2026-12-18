export function notificationStorageKey(accountID: string) {
  return `deeix.internal-messaging.notifications.v1:${accountID}`;
}

export function notificationsOptedIn(accountID?: string) {
  if (!accountID) return false;
  try {
    return window.localStorage.getItem(notificationStorageKey(accountID)) === "true";
  } catch {
    return false;
  }
}

export function saveNotificationPreference(accountID: string, enabled: boolean) {
  try {
    window.localStorage.setItem(notificationStorageKey(accountID), String(enabled));
    return enabled;
  } catch {
    return false;
  }
}
