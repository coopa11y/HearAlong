export function readDeviceValue(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function saveDeviceValue(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Playback still works if persistence is unavailable. */
  }
}
