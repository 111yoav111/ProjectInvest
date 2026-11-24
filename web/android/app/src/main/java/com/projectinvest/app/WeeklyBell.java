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

import java.util.Calendar;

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
    private WeeklyBell() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    private static PendingIntent intent(Context c) {
        return PendingIntent.getBroadcast(c, 4712, new Intent(c, Receiver.class).setAction(ACTION), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
    /** The next chosen weekday (0 = Sunday) and hour after `now`, in the phone's own time (so it follows clock changes). */
    static long nextAt(int day, int hour, long now) {
        Calendar k = Calendar.getInstance();
        k.setTimeInMillis(now);
        k.set(Calendar.HOUR_OF_DAY, hour); k.set(Calendar.MINUTE, 0); k.set(Calendar.SECOND, 0); k.set(Calendar.MILLISECOND, 0);
        k.add(Calendar.DAY_OF_YEAR, ((day + 1) - k.get(Calendar.DAY_OF_WEEK) + 7) % 7);
        if (k.getTimeInMillis() <= now) k.add(Calendar.DAY_OF_YEAR, 7);
        return k.getTimeInMillis();
    }
    /** Sets the alarm for the next chosen moment, or clears it. */
    static void schedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        SharedPreferences p = prefs(c);
        if (!p.getBoolean("on", false)) { am.cancel(intent(c)); return; }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, nextAt(p.getInt("day", 5), p.getInt("hour", 17), System.currentTimeMillis()), intent(c));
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
            Integer day = call.getInt("day"), hour = call.getInt("hour");
            prefs(c).edit().putBoolean("on", Boolean.TRUE.equals(call.getBoolean("on", false)))
                .putInt("day", day != null ? day : 5).putInt("hour", hour != null ? hour : 17).apply();
            schedule(c);
            call.resolve();
        }
    }
}
