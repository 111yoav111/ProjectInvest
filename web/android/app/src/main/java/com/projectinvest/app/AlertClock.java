package com.projectinvest.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.Operation;
import androidx.work.OutOfQuotaPolicy;
import androidx.work.WorkInfo;
import androidx.work.WorkManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Calendar;
import java.util.List;
import java.util.TimeZone;
import java.util.concurrent.TimeUnit;

import io.ionic.backgroundrunner.plugin.RunnerWorker;

/**
 * Alerts on time, also while the phone sleeps. Android holds ordinary background work (WorkManager) back in deep
 * sleep (Doze) and runs it in bursts when the phone wakes: alerts came late and several at once. Instead, a light
 * "allow while idle" alarm wakes the app every 15 minutes (every 10 during US market hours in breaking-news mode; 30
 * at night and at weekends) for one check of the same background script, and sets the next alarm. Android allows
 * such an alarm at most every ~9 minutes in deep sleep, so it cannot run away. With the app exempt from battery
 * optimization (the user allows it once), the alarm is exact and the check has the network in deep sleep. The hourly
 * WorkManager run stays as a backup; the script skips a check within 8 minutes of the last one, and its memory keeps
 * anything from being missed or repeated.
 */
public final class AlertClock {
    static final String PREFS = "pi_alert_clock";
    static final String ACTION = "com.projectinvest.app.ALERT_CHECK";
    static final String CHANNEL = "pi-alerts";
    // the same alerts with their text hidden on a secure lock screen ("Contents hidden" until unlocked). Android only
    // honours a lock-screen setting given when a channel is made, so this is its own channel (watch.ts channelFor).
    static final String CHANNEL_PRIVATE = "pi-alerts-private";
    // capacitor.config.ts > BackgroundRunner
    static final String LABEL = "com.projectinvest.app.alerts", SRC = "runners/background.js", EVENT = "check";
    static final String WORK = LABEL + ".clock";

    private AlertClock() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    static boolean exempt(Context c) {
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName());
    }

    /** The alerts' own channels: shown at once (heads-up) with the normal notification sound, not the alarm one. */
    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL) == null) nm.createNotificationChannel(alertChannel(CHANNEL, "Stock alerts", false));
        if (nm.getNotificationChannel(CHANNEL_PRIVATE) == null)
            nm.createNotificationChannel(alertChannel(CHANNEL_PRIVATE, "Stock alerts (hidden on lock screen)", true));
    }

    private static NotificationChannel alertChannel(String id, String name, boolean hidden) {
        NotificationChannel ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Insiders, officials and major news about your stocks and the market");
        ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
            new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        if (hidden) ch.setLockscreenVisibility(android.app.Notification.VISIBILITY_PRIVATE);
        return ch;
    }

    private static Calendar ny() { return Calendar.getInstance(TimeZone.getTimeZone("America/New_York")); }
    /** US market hours (New York, weekdays 9:00-17:00): breaking-news mode checks more often then. */
    static boolean marketHours() {
        Calendar n = ny();
        int d = n.get(Calendar.DAY_OF_WEEK), h = n.get(Calendar.HOUR_OF_DAY);
        return d != Calendar.SATURDAY && d != Calendar.SUNDAY && h >= 9 && h < 17;
    }
    static boolean weekendNY() { int d = ny().get(Calendar.DAY_OF_WEEK); return d == Calendar.SATURDAY || d == Calendar.SUNDAY; }
    static boolean nightHere() { int h = Calendar.getInstance().get(Calendar.HOUR_OF_DAY); return h < 6; }

    /** Minutes to the next check: less often when little happens (night here, weekends in New York), to save battery. */
    static long nextMinutes(Context c) {
        if (prefs(c).getBoolean("fast", false) && marketHours()) return 10;
        if (nightHere() || weekendNY()) return 30;
        return 15;
    }

    private static PendingIntent intent(Context c, int flags) {
        Intent i = new Intent(c, AlertClockReceiver.class).setAction(ACTION);
        return PendingIntent.getBroadcast(c, 4711, i, flags | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Sets the next wake-up from now (or cancels it when alerts are off). */
    static void schedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = intent(c, PendingIntent.FLAG_UPDATE_CURRENT);
        if (!prefs(c).getBoolean("on", false)) { am.cancel(pi); prefs(c).edit().remove("nextAt").apply(); return; }
        long want = nextMinutes(c) * 60_000L, now = SystemClock.elapsedRealtime();
        // exact when Android allows it without a special permission (an app allowed to run in the background)
        boolean exact = exempt(c) && (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms());
        long at = now + (exact ? want : Math.round(want / 1.375));      // an inexact alarm lands in [d, 1.75 d]: aim so it centres on the interval
        try {
            if (exact) am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
            else am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
        } catch (SecurityException e) {
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
        }
        prefs(c).edit().putLong("nextAt", at).apply();
    }

    /** The phone's time zone now (minutes from UTC), for quiet hours: the script has no zone of its own (watch.ts hereNow). */
    static void zone(Context c) {
        SharedPreferences kv = c.getSharedPreferences(LABEL, Context.MODE_PRIVATE);
        String now = String.valueOf(TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000);
        if (!now.equals(kv.getString("tzNow", ""))) kv.edit().putString("tzNow", now).commit();     // before the check reads it
    }

    /** Arms the clock if it should run and no alarm is pending (after a force-stop, a reboot, an app update). */
    static void ensure(Context c) {
        ensureChannel(c);
        zone(c);
        if (!prefs(c).getBoolean("on", false)) return;
        long nextAt = prefs(c).getLong("nextAt", 0), now = SystemClock.elapsedRealtime();
        boolean pending = intent(c, PendingIntent.FLAG_NO_CREATE) != null;
        if (!pending || nextAt <= now || nextAt > now + nextMinutes(c) * 60_000L * 2) schedule(c);
    }

    /** One check now: the same background script, as expedited work (runs at once, also in the alarm's window). */
    static Operation runCheck(Context c) {
        Data data = new Data.Builder().putString("label", LABEL).putString("src", SRC).putString("event", EVENT).build();
        OneTimeWorkRequest.Builder b = new OneTimeWorkRequest.Builder(RunnerWorker.class)
            .setInputData(data)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build());
        // expedited work needs a foreground notification below Android 12: there it runs as ordinary work
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST);
        prefs(c).edit().putLong("lastWake", System.currentTimeMillis()).apply();
        return WorkManager.getInstance(c).enqueueUniqueWork(WORK, ExistingWorkPolicy.KEEP, b.build());
    }

    /** Is a check from an earlier alarm still waiting (for the network, or for Android)? Then a new one is not added. */
    static boolean waiting(Context c) {
        try {
            List<WorkInfo> ws = WorkManager.getInstance(c).getWorkInfosForUniqueWork(WORK).get(3, TimeUnit.SECONDS);
            for (WorkInfo w : ws) if (w.getState() == WorkInfo.State.ENQUEUED) return true;
        } catch (Exception ignored) { /* unknown: enqueue (KEEP does no harm) */ }
        return false;
    }

    /**
     * The alarm, a restart and an app update all land here. The next alarm is set first (so nothing can break the
     * chain), then the check is handed to WorkManager while the alarm still keeps the phone awake (goAsync).
     */
    public static class AlertClockReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            final String a = i.getAction();
            final PendingResult pr = goAsync();
            new Thread(() -> {
                try {
                    ensureChannel(c);
                    zone(c);
                    if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(a) && !prefs(c).contains("on")) adoptFromRunner(c);
                    schedule(c);
                    if (ACTION.equals(a) && prefs(c).getBoolean("on", false) && !waiting(c)) runCheck(c).getResult().get(8, TimeUnit.SECONDS);
                    if (ACTION.equals(a)) HomeWidget.maybe(c, false);     // the widget's numbers, when old enough (no extra wake-up)
                } catch (Exception ignored) {
                    /* the next alarm is set; the next check tries again */
                } finally { pr.finish(); }
            }).start();
        }
    }

    /** An update from a build without the clock: turn it on if the background script's settings have alerts on. */
    static void adoptFromRunner(Context c) {
        SharedPreferences kv = c.getSharedPreferences(LABEL, Context.MODE_PRIVATE);
        String cfg = kv.getString("config", ""), mcfg = kv.getString("mconfig", "");
        boolean on = (cfg != null && cfg.contains("\"enabled\":true")) || (mcfg != null && mcfg.contains("\"on\":true"));
        prefs(c).edit().putBoolean("on", on).apply();
    }

    /** The app's side: turn it on or off, breaking-news mode, the battery exemption. */
    @CapacitorPlugin(name = "AlertClock")
    public static class AlertClockPlugin extends Plugin {
        @Override
        public void load() { ensure(getContext()); }

        @PluginMethod
        public void configure(PluginCall call) {
            Context c = getContext();
            boolean on = Boolean.TRUE.equals(call.getBoolean("on", false)), fast = Boolean.TRUE.equals(call.getBoolean("fast", false));
            boolean changed = on != prefs(c).getBoolean("on", false) || fast != prefs(c).getBoolean("fast", false) || !prefs(c).contains("on");
            prefs(c).edit().putBoolean("on", on).putBoolean("fast", fast).apply();
            // opening the app must not push the next check back: the alarm is set again only when something changed
            if (changed) schedule(c); else ensure(c);
            status(call);
        }

        @PluginMethod
        public void status(PluginCall call) {
            Context c = getContext();
            JSObject r = new JSObject();
            r.put("on", prefs(c).getBoolean("on", false));
            r.put("fast", prefs(c).getBoolean("fast", false));
            r.put("exempt", exempt(c));
            r.put("needsExemption", Build.VERSION.SDK_INT < Build.VERSION_CODES.S && !exempt(c));
            r.put("lastWake", prefs(c).getLong("lastWake", 0));
            r.put("minutes", nextMinutes(c));
            r.put("allowed", NotificationManagerCompat.from(c).areNotificationsEnabled());
            call.resolve(r);
        }

        /** Android's page with this app's notification switch (it does not ask again once the user said no). */
        @PluginMethod
        public void openNotificationSettings(PluginCall call) {
            Context c = getContext();
            Intent i = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, c.getPackageName())
                : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { c.startActivity(i); call.resolve(); }
            catch (Exception e) { call.reject("Open the phone's settings > Apps > ProjectInvest > Notifications."); }
        }

        /** Android's own dialog: "Let ProjectInvest always run in the background?" (the user says yes or no). */
        @SuppressLint("BatteryLife")
        @PluginMethod
        public void askExemption(PluginCall call) {
            Context c = getContext();
            if (!exempt(c)) {
                Activity act = getActivity();
                Context from = act != null ? act : c;
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.getPackageName()));
                if (act == null) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try { from.startActivity(i); }
                catch (Exception e) {                    // some phones hide that dialog: open the battery settings list instead
                    try {
                        Intent l = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                        if (act == null) l.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        from.startActivity(l);
                    } catch (Exception ignored) { /* nothing to open on this phone */ }
                }
            }
            call.resolve();
        }
    }
}
