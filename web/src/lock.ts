// Optional app lock: fingerprint/face, with the phone's own PIN/pattern as fallback.
// Off by default; the user turns it on in Settings > This phone.
import { BiometricAuth } from "@aparajita/capacitor-biometric-auth";
import { isNative } from "./device";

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
