// Optional app lock: fingerprint/face, with the phone's own PIN/pattern as fallback.
// Off by default; the user turns it on in Settings > Privacy & backup.
import { BiometricAuth } from "@aparajita/capacitor-biometric-auth";
import { registerPlugin } from "@capacitor/core";
import { isNative } from "./device";

// AppPrivacy.java: with the lock on, the recent-apps picture leaves the app out (the app also reads the setting at start).
const AppPrivacy = registerPlugin<{ setLocked(o: { on: boolean }): Promise<void> }>("AppPrivacy");

/** Tell Android the lock was turned on or off (best effort: an older app shell without the plugin just skips it). */
export async function guardRecents(on: boolean): Promise<void> {
  if (!isNative()) return;
  try { await AppPrivacy.setLocked({ on }); } catch { /* not in this build */ }
}

export async function lockAvailable(): Promise<{ ok: boolean; reason: string }> {
  if (!isNative()) return { ok: false, reason: "Only available in the Android app." };
  try {
    const r = await BiometricAuth.checkBiometry();
    if (r.isAvailable || r.deviceIsSecure) return { ok: true, reason: "" };
    return { ok: false, reason: r.reason || "Set a screen lock (PIN, pattern or fingerprint) on your phone first." };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** The app lock is on but the phone no longer has a screen lock (PIN, pattern, fingerprint): authenticate
 *  would fail every time and lock the user out for good. Returns why, or null when the lock can work
 *  (also when the check itself fails: then the normal unlock prompt decides). */
export async function lockUnusable(): Promise<string | null> {
  if (!isNative()) return null;
  try {
    const r = await BiometricAuth.checkBiometry();
    return r.isAvailable || r.deviceIsSecure ? null
      : "The app lock was turned off because this phone no longer has a screen lock (PIN, pattern or fingerprint). Set one, then turn the app lock on again in Settings > Privacy & backup.";
  } catch {
    return null;
  }
}

/** Resolves true when the user unlocked. */
export async function unlock(): Promise<boolean> {
  if (!isNative()) return true;
  try {
    await BiometricAuth.authenticate({
      reason: "Unlock ProjectInvest", androidTitle: "Unlock ProjectInvest",
      androidSubtitle: "Fingerprint or your phone PIN", allowDeviceCredential: true, cancelTitle: "Cancel",
    });
    return true;
  } catch {
    return false;
  }
}
