package com.projectinvest.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.widget.RemoteViews;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * The home-screen widget (off until the user turns it on in the app). The app stores what to show (config) and the
 * holdings' shares and rates (spec); the widget draws itself from the last numbers (WidgetDraw) and refreshes them on
 * its own from Yahoo's public chart answers: at most every 25 minutes on weekdays, every 3 hours at night and at
 * weekends, and only while a widget is on the home screen (one short burst of small requests, then nothing).
 */
public final class HomeWidget {
    static final String PREFS = "pi_widget", WORK = "com.projectinvest.app.widget";
    static final long FRESH_MS = 25 * 60_000L, QUIET_MS = 3 * 3600_000L;
    private HomeWidget() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    static ComponentName component(Context c) { return new ComponentName(c, Provider.class); }
    static int[] ids(Context c) {
        try { return AppWidgetManager.getInstance(c).getAppWidgetIds(component(c)); } catch (Exception e) { return new int[0]; }
    }

    /** Draws one widget at its size on the home screen. */
    static void render(Context c, AppWidgetManager m, int id) {
        SharedPreferences p = prefs(c);
        WidgetModel.Config cfg = WidgetModel.config(p.getString("config", ""));
        JSONObject data = null;
        try { String d = p.getString("data", ""); if (!d.isEmpty()) data = new JSONObject(d); } catch (Exception ignored) { /* drawn without numbers */ }
        Bundle o = m.getAppWidgetOptions(id);
        int wdp = o != null ? o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0) : 0;
        int hdp = o != null ? o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0) : 0;
        if (wdp <= 0) wdp = 250;
        if (hdp <= 0) hdp = 120;
        double s = c.getResources().getDisplayMetrics().density;
        double px = wdp * s * hdp * s;
        if (px > 1_200_000) s *= Math.sqrt(1_200_000 / px);          // Android limits a widget's bitmap memory
        Bitmap bmp = WidgetDraw.draw(cfg, data, (int) Math.round(wdp * s), (int) Math.round(hdp * s), s);
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_portfolio);
        rv.setImageViewBitmap(R.id.widget_img, bmp);
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        rv.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        m.updateAppWidget(id, rv);
    }
    static void renderAll(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        for (int id : ids(c)) { try { render(c, m, id); } catch (Exception ignored) { /* the next update tries again */ } }
    }

    /** Asks for fresh numbers when they are old enough (or now, `force`), and only while a widget is shown. */
    static void maybe(Context c, boolean force) {
        if (ids(c).length == 0 || prefs(c).getString("spec", "").isEmpty()) return;
        long age = System.currentTimeMillis() - prefs(c).getLong("fetchedAt", 0);
        Calendar ny = Calendar.getInstance(TimeZone.getTimeZone("America/New_York"));
        int d = ny.get(Calendar.DAY_OF_WEEK), h = ny.get(Calendar.HOUR_OF_DAY);
        boolean quiet = d == Calendar.SATURDAY || d == Calendar.SUNDAY || h < 2 || h >= 20;
        if (!force && age < (quiet ? QUIET_MS : FRESH_MS)) return;
        OneTimeWorkRequest w = new OneTimeWorkRequest.Builder(Refresh.class)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build();
        WorkManager.getInstance(c).enqueueUniqueWork(WORK, ExistingWorkPolicy.KEEP, w);
    }

    static String get(String url) throws Exception {
        HttpURLConnection k = (HttpURLConnection) new URL(url).openConnection();
        k.setConnectTimeout(8000); k.setReadTimeout(10000);
        k.setRequestProperty("Accept", "application/json");
        try {
            if (k.getResponseCode() != 200) throw new Exception("HTTP " + k.getResponseCode());
            try (InputStream in = k.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                return out.toString("UTF-8");
            }
        } finally { k.disconnect(); }
    }
    static final String[] HOSTS = {"https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"};
    static WidgetModel.Chart chartOf(String sym) {
        for (String host : HOSTS) {
            try {
                String body = get(host + "/v8/finance/chart/" + URLEncoder.encode(sym, "UTF-8") + "?range=1d&interval=15m");
                WidgetModel.Chart c = WidgetModel.chart(body);
                if (c != null) return c;
            } catch (Exception ignored) { /* the other host */ }
        }
        return null;
    }
    /** Fresh numbers: every symbol's day (4 at a time), then the same math as the app. */
    static void refreshNow(Context c) throws Exception {
        SharedPreferences p = prefs(c);
        JSONObject spec = new JSONObject(p.getString("spec", "{}"));
        LinkedHashSet<String> syms = new LinkedHashSet<>();
        JSONArray hs = spec.optJSONArray("holdings"), ex = spec.optJSONArray("extra");
        for (int i = 0; hs != null && i < hs.length(); i++) syms.add(hs.getJSONObject(i).getString("t"));
        for (int i = 0; ex != null && i < ex.length(); i++) syms.add(ex.getString(i));
        Map<String, WidgetModel.Chart> charts = new ConcurrentHashMap<>();
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            List<String> list = new ArrayList<>(syms);
            for (String s : list) pool.submit(() -> { WidgetModel.Chart ch = chartOf(s); if (ch != null) charts.put(s, ch); });
            pool.shutdown();
            pool.awaitTermination(40, TimeUnit.SECONDS);
        } finally { pool.shutdownNow(); }
        long now = System.currentTimeMillis();
        if (!charts.isEmpty()) p.edit().putString("data", WidgetModel.compute(spec, charts, now).toString()).putLong("fetchedAt", now).apply();
        else p.edit().putLong("fetchedAt", now - FRESH_MS / 2).apply();     // offline: try again in a while, not at once
        renderAll(c);
    }

    public static class Refresh extends Worker {
        public Refresh(@NonNull Context c, @NonNull WorkerParameters p) { super(c, p); }
        @NonNull @Override
        public Result doWork() {
            try { refreshNow(getApplicationContext()); } catch (Exception ignored) { /* drawn with the last numbers */ }
            return Result.success();
        }
    }

    public static class Provider extends AppWidgetProvider {
        @Override
        public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
            for (int id : ids) { try { render(c, m, id); } catch (Exception ignored) { /* next time */ } }
            maybe(c, false);
        }
        @Override
        public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) {
            try { render(c, m, id); } catch (Exception ignored) { /* next time */ }
        }
        @Override
        public void onEnabled(Context c) { maybe(c, true); }
    }

    /** The app's side: what to show, turning the widget on, adding it to the home screen. */
    @CapacitorPlugin(name = "HomeWidget")
    public static class HomeWidgetPlugin extends Plugin {
        private JSObject state() {
            Context c = getContext();
            JSObject r = new JSObject();
            int st = c.getPackageManager().getComponentEnabledSetting(component(c));
            r.put("enabled", st == PackageManager.COMPONENT_ENABLED_STATE_ENABLED);
            r.put("count", ids(c).length);
            r.put("canPin", Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && AppWidgetManager.getInstance(c).isRequestPinAppWidgetSupported());
            r.put("data", prefs(c).getString("data", ""));
            r.put("fetchedAt", prefs(c).getLong("fetchedAt", 0));
            return r;
        }
        @PluginMethod
        public void status(PluginCall call) { call.resolve(state()); }

        /** config: what to show; spec: the holdings; data: the app's own numbers, drawn until fresh ones arrive. */
        @PluginMethod
        public void save(PluginCall call) {
            Context c = getContext();
            SharedPreferences p = prefs(c);
            String config = call.getString("config"), spec = call.getString("spec"), data = call.getString("data"), key = call.getString("key");
            SharedPreferences.Editor e = p.edit();
            // key: the holdings and symbols without their prices; only a new key asks Yahoo at once
            boolean changed = key != null && !key.equals(p.getString("key", ""));
            if (config != null) e.putString("config", config);
            if (spec != null) e.putString("spec", spec);
            if (key != null) e.putString("key", key);
            // the app's numbers replace the widget's own only when those are old (they have no day line yet)
            boolean old = System.currentTimeMillis() - p.getLong("fetchedAt", 0) > FRESH_MS;
            if (data != null && (changed || old || p.getString("data", "").isEmpty())) e.putString("data", data);
            e.apply();
            renderAll(c);
            maybe(c, changed);
            call.resolve(state());
        }
        @PluginMethod
        public void refresh(PluginCall call) { maybe(getContext(), true); call.resolve(state()); }

        @PluginMethod
        public void enable(PluginCall call) {
            Context c = getContext();
            boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
            c.getPackageManager().setComponentEnabledSetting(component(c),
                on ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            call.resolve(state());
        }
        /** Android's own "Add to home screen?" card (the user places it, or says no). */
        @PluginMethod
        public void pin(PluginCall call) {
            Context c = getContext();
            boolean ok = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AppWidgetManager m = AppWidgetManager.getInstance(c);
                if (m.isRequestPinAppWidgetSupported()) ok = m.requestPinAppWidget(component(c), null, null);
            }
            JSObject r = state();
            r.put("ok", ok);
            call.resolve(r);
        }
    }
}
