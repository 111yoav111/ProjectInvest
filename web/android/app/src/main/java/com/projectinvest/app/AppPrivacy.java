package com.projectinvest.app;

import android.app.Activity;
import android.content.Context;
import android.os.Build;
import android.view.WindowManager;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * With the app lock on, the recent-apps picture of the app is left out, so the portfolio cannot be seen there while
 * the app is locked (the page's own cover comes too late for that picture). Android 13+: only that picture (screenshots
 * still work); older phones have no such switch, so there the whole window is kept out of pictures (FLAG_SECURE).
 */
public final class AppPrivacy {
    private AppPrivacy() {}

    /** The lock setting the app saved (Capacitor Preferences: "pi.device" in "CapacitorStorage"). */
    static boolean lockOn(Context c) {
        try {
            String d = c.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).getString("pi.device", null);
            return d != null && new JSONObject(d).optBoolean("lock", false);
        } catch (Exception e) {
            return false;
        }
    }

    static void apply(Activity a, boolean on) {
        if (a == null) return;
        if (Build.VERSION.SDK_INT >= 33) {
            a.setRecentsScreenshotEnabled(!on);
        } else if (on) {
            a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        } else {
            a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }

    @CapacitorPlugin(name = "AppPrivacy")
    public static class AppPrivacyPlugin extends Plugin {
        /** { on }: the app lock was turned on or off. */
        @PluginMethod
        public void setLocked(PluginCall call) {
            boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
            Activity a = getActivity();
            if (a == null) { call.resolve(); return; }
            a.runOnUiThread(() -> { apply(a, on); call.resolve(); });
        }
    }
}
