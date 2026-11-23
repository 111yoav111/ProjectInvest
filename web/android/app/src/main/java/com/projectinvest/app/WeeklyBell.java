package com.projectinvest.app;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The weekly recap's notification (only when the user turned the recap and its notification on): one inexact alarm
 * a week, at the day and hour they chose. The recap itself is made in the app when it opens.
 */
public final class WeeklyBell {
    static final String PREFS = "pi_weekly", CHANNEL = "pi-weekly", ACTION = "com.projectinvest.app.WEEKLY";
    static final long WEEK = 7L * 24 * 3600_000L;
    private WeeklyBell() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    private static PendingIntent intent(Context c) {
        return PendingIntent.getBroadcast(c, 4712, new Intent(c, Receiver.class).setAction(ACTION), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
    /** Sets the alarm for `at` (ms), moved on by whole weeks if it has passed; or clears it. */
    static void schedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        if (!prefs(c).getBoolean("on", false)) { am.cancel(intent(c)); return; }
        long at = prefs(c).getLong("at", 0), now = System.currentTimeMillis();
        while (at <= now) at += WEEK;
        prefs(c).edit().putLong("at", at).apply();
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent(c));
    }
    static void post(Context c) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Weekly recap", NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, 4713, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_alert).setContentTitle("Your week is ready 📊").setContentText("One card: how your portfolio did")
            .setAutoCancel(true).setContentIntent(pi);
        try { nm.notify(4714, b.build()); } catch (SecurityException ignored) { /* notifications not allowed: the pop-up still comes */ }
    }

    public static class Receiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            if (ACTION.equals(i.getAction()) && prefs(c).getBoolean("on", false)) post(c);
            schedule(c);            // the next week (also after a restart or an update)
        }
    }

    @CapacitorPlugin(name = "WeeklyBell")
    public static class WeeklyBellPlugin extends Plugin {
        @PluginMethod
        public void set(PluginCall call) {
            Context c = getContext();
            Double at = call.getDouble("at");
            prefs(c).edit().putBoolean("on", Boolean.TRUE.equals(call.getBoolean("on", false))).putLong("at", at != null ? at.longValue() : 0).apply();
            schedule(c);
            call.resolve();
        }
    }
}
