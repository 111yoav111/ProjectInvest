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
import android.content.res.Configuration;
import android.os.Bundle;
import android.widget.RemoteViews;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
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
 * weekends, and only while a widget is on the home screen (one short burst of small requests, then nothing). Its clock is
 * Android's batched background work (no wake-ups of its own) and the alerts' alarm when that is on.
 */
public final class HomeWidget {
    static final String PREFS = "pi_widget", WORK = "com.projectinvest.app.widget";
    static final long FRESH_MS = 25 * 60_000L, QUIET_MS = 3 * 3600_000L;
    static final double MAX_PX = 600_000;                             // pixels: well inside Android's widget bitmap limit
    private HomeWidget() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    static ComponentName component(Context c) { return new ComponentName(c, Provider.class); }
    static int[] ids(Context c) {
        try { return AppWidgetManager.getInstance(c).getAppWidgetIds(component(c)); } catch (Exception e) { return new int[0]; }
    }

    /** Draws one widget at its size on the home screen (`shrink` < 1: a smaller picture, after one failed). */
    static void render(Context c, AppWidgetManager m, int id, double shrink) {
        SharedPreferences p = prefs(c);
        WidgetModel.Config cfg = WidgetModel.config(p.getString("config", ""));
        JSONObject data = null;
        try { String d = p.getString("data", ""); if (!d.isEmpty()) data = new JSONObject(d); } catch (Exception ignored) { /* drawn without numbers */ }
        Bundle o = m.getAppWidgetOptions(id);
        // the launcher's size for the screen's current orientation (portrait: min width x max height; landscape: the other pair)
        boolean land = c.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        int wdp = o != null ? o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0) : 0;
        int hdp = o != null ? o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0) : 0;
        if (wdp <= 0) wdp = 250;
        if (hdp <= 0) hdp = 120;
        double s = c.getResources().getDisplayMetrics().density * shrink;
        double px = wdp * s * hdp * s;
        if (px > MAX_PX) s *= Math.sqrt(MAX_PX / px);                // Android limits a widget's bitmap memory
        Bitmap bmp = WidgetDraw.draw(cfg, data, (int) Math.round(wdp * s), (int) Math.round(hdp * s), s);
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_portfolio);
        rv.setImageViewBitmap(R.id.widget_img, bmp);
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        rv.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        m.updateAppWidget(id, rv);
    }
    static void renderAll(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        for (int id : ids(c)) renderSafe(c, m, id);
    }
    /** One widget; if drawing or sending the picture fails (memory), once more at half the size, never a blank widget. */
    static void renderSafe(Context c, AppWidgetManager m, int id) {
        try { render(c, m, id, 1); }
        catch (Throwable e) { try { render(c, m, id, 0.5); } catch (Throwable ignored) { /* the next update tries again */ } }
    }

    /** Are the numbers old enough to read again? (25 minutes on weekdays; 3 hours at night and at weekends, New York time) */
    static boolean stale(Context c) {
        if (ids(c).length == 0 || prefs(c).getString("spec", "").isEmpty()) return false;
        long age = System.currentTimeMillis() - prefs(c).getLong("fetchedAt", 0);
        Calendar ny = Calendar.getInstance(TimeZone.getTimeZone("America/New_York"));
        int d = ny.get(Calendar.DAY_OF_WEEK), h = ny.get(Calendar.HOUR_OF_DAY);
        boolean quiet = d == Calendar.SATURDAY || d == Calendar.SUNDAY || h < 2 || h >= 20;
        return age >= (quiet ? QUIET_MS : FRESH_MS);
    }
    private static Constraints net() { return new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(); }
    /** Asks for fresh numbers when they are old enough, or now (`force`: new holdings or symbols, replacing a run on the old ones). */
    static void maybe(Context c, boolean force) {
        if (ids(c).length == 0 || prefs(c).getString("spec", "").isEmpty() || (!force && !stale(c))) return;
        OneTimeWorkRequest w = new OneTimeWorkRequest.Builder(Refresh.class).setConstraints(net()).build();
        WorkManager.getInstance(c).enqueueUniqueWork(WORK, force ? ExistingWorkPolicy.REPLACE : ExistingWorkPolicy.KEEP, w);
    }
    /**
     * The widget's own clock while it is on the home screen: Android's batched background work every 30 minutes, run
     * when the phone is awake anyway (no wake-ups of its own); each run reads Yahoo only when the numbers are stale.
     */
    static void keepTicking(Context c) {
        PeriodicWorkRequest w = new PeriodicWorkRequest.Builder(Tick.class, 30, TimeUnit.MINUTES).setConstraints(net()).build();
        WorkManager.getInstance(c).enqueueUniquePeriodicWork(WORK + ".tick", ExistingPeriodicWorkPolicy.KEEP, w);
    }
    /** Off: no more background work, and the holdings and numbers it kept are deleted. */
    static void stop(Context c) {
        WorkManager.getInstance(c).cancelUniqueWork(WORK);
        WorkManager.getInstance(c).cancelUniqueWork(WORK + ".tick");
        prefs(c).edit().remove("spec").remove("data").remove("good").remove("key").remove("fetchedAt").remove("okAt").apply();
    }

    static final class HttpStatus extends Exception { final int code; HttpStatus(int code) { super("HTTP " + code); this.code = code; } }
    static String get(String url) throws Exception {
        HttpURLConnection k = (HttpURLConnection) new URL(url).openConnection();
        k.setConnectTimeout(6000); k.setReadTimeout(8000);
        k.setRequestProperty("Accept", "application/json");
        try {
            if (k.getResponseCode() != 200) throw new HttpStatus(k.getResponseCode());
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
            } catch (HttpStatus e) {
                if (e.code >= 400 && e.code < 500 && e.code != 429) return null;    // no such symbol: the other host says the same
            } catch (Exception ignored) { /* the other host */ }
        }
        return null;
    }
    /** Fresh numbers: every symbol's day (4 at a time), then the same math as the app. */
    static void refreshNow(Context c) throws Exception {
        SharedPreferences p = prefs(c);
        String specText = p.getString("spec", "{}");
        JSONObject spec = new JSONObject(specText);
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
        if (!specText.equals(p.getString("spec", ""))) return;      // turned off, or new holdings, while this one was reading
        if (!charts.isEmpty()) {
            JSONObject good = WidgetModel.fillLast(charts, new JSONObject(p.getString("good", "{}")), syms);
            JSONObject d = WidgetModel.compute(spec, charts, now);
            // a symbol with no answer this time keeps its last price (never a blank block)
            try {
                JSONObject old = new JSONObject(p.getString("data", "{}")).optJSONObject("quotes"), q = d.getJSONObject("quotes");
                for (String s : syms) if (!q.has(s) && old != null && old.has(s)) q.put(s, old.get(s));
            } catch (Exception ignored) { /* the new numbers only */ }
            p.edit().putString("good", good.toString()).putString("data", d.toString()).putLong("fetchedAt", now).putLong("okAt", now).apply();
        }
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

    /** The periodic run: fresh numbers only when they are stale. */
    public static class Tick extends Worker {
        public Tick(@NonNull Context c, @NonNull WorkerParameters p) { super(c, p); }
        @NonNull @Override
        public Result doWork() {
            Context c = getApplicationContext();
            if (ids(c).length == 0) { WorkManager.getInstance(c).cancelUniqueWork(WORK + ".tick"); return Result.success(); }
            try { if (stale(c)) refreshNow(c); } catch (Exception ignored) { /* drawn with the last numbers */ }
            return Result.success();
        }
    }

    public static class Provider extends AppWidgetProvider {
        @Override
        public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
            for (int id : ids) renderSafe(c, m, id);
            keepTicking(c);
            maybe(c, false);
        }
        @Override
        public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) { renderSafe(c, m, id); }
        @Override
        public void onEnabled(Context c) { keepTicking(c); maybe(c, true); }
        @Override
        public void onDisabled(Context c) { WorkManager.getInstance(c).cancelUniqueWork(WORK + ".tick"); }    // the last widget was removed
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
            // the app's numbers (no day line) replace the widget's own for new holdings, when it has none, or when its own
            // reads have not worked for a while (then the app's are the newest there are)
            boolean ownOld = System.currentTimeMillis() - p.getLong("okAt", 0) > 2 * FRESH_MS;
            if (data != null && (changed || ownOld || p.getString("data", "").isEmpty())) e.putString("data", data);
            e.apply();
            renderAll(c);
            if (ids(c).length > 0) keepTicking(c);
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
            if (!on) stop(c);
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
