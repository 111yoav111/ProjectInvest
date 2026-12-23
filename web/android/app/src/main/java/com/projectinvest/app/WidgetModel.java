package com.projectinvest.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;

/**
 * The home-screen widget's numbers, text and layout: a line-by-line port of web/src/widget/model.ts (change both
 * together; WidgetModelTest checks this file against web/src/widget/widget.fixture.json). No Android classes here.
 */
public final class WidgetModel {
    private WidgetModel() {}

    // ------------------------------------------------------------ config
    public static final class Block {
        public String id = "", kind = "", ticker = null, text = null;
        public boolean half = false;
        public int n = 3;
        public List<String> symbols = new ArrayList<>();
    }
    public static final class Theme {
        public String bg = "#0a0a0c", bg2 = null, glow = "#3987e5", ink = "light";
        public double alpha = 0.92, radius = 22;
    }
    public static final class Config {
        public List<Block> blocks = new ArrayList<>();
        public Theme theme = new Theme();
        public boolean hide = false;
    }
    private static String hex(JSONObject o, String k, String f) {
        String v = o.optString(k, "");
        return v.matches("^#[0-9a-fA-F]{6}$") ? v.toLowerCase(Locale.ROOT) : f;
    }
    /** The config the app stored (already checked there); anything odd falls back to the app's look. */
    public static Config config(String json) {
        Config c = new Config();
        if (json == null || json.isEmpty()) return defaultConfig();
        try {
            JSONObject o = new JSONObject(json);
            c.hide = o.optBoolean("hide", false);
            JSONObject t = o.optJSONObject("theme");
            if (t != null) {
                c.theme.bg = hex(t, "bg", c.theme.bg); c.theme.bg2 = hex(t, "bg2", null); c.theme.glow = hex(t, "glow", null);
                double a = t.optDouble("alpha", 0.92);
                if (Double.isNaN(a) || a == 0) a = 0.92;            // as model.ts: Number(alpha) || default
                c.theme.alpha = Math.min(1, Math.max(0.15, a));
                c.theme.radius = Math.min(32, Math.max(0, Math.round(t.optDouble("radius", 22))));
                c.theme.ink = "dark".equals(t.optString("ink")) ? "dark" : "light";
            }
            JSONArray bs = o.optJSONArray("blocks");
            for (int i = 0; bs != null && i < bs.length() && c.blocks.size() < 12; i++) {
                JSONObject b = bs.optJSONObject(i);
                if (b == null) continue;
                Block x = new Block();
                x.id = b.optString("id"); x.kind = b.optString("kind"); x.half = b.optBoolean("half", false);
                if (units(x) < 0) continue;
                x.ticker = b.has("ticker") ? b.optString("ticker") : null;
                x.text = b.has("text") ? b.optString("text") : null;
                x.n = Math.min(4, Math.max(2, b.optInt("n", 3)));
                JSONArray ss = b.optJSONArray("symbols");
                for (int k = 0; ss != null && k < ss.length() && k < 3; k++) x.symbols.add(ss.optString(k));
                c.blocks.add(x);
            }
        } catch (JSONException e) { return defaultConfig(); }
        return c;
    }
    public static Config defaultConfig() {
        Config c = new Config();
        String[] kinds = {"value", "day", "line", "movers", "time"};
        for (int i = 0; i < kinds.length; i++) { Block b = new Block(); b.id = "b" + (i + 1); b.kind = kinds[i]; c.blocks.add(b); }
        return c;
    }

    // ------------------------------------------------------------ numbers
    /** One symbol's day from Yahoo's chart (prices in major units). */
    public static final class Chart {
        public double p; public Double pc; public long[] t = new long[0]; public Double[] c = new Double[0];
    }
    static final int BUCKET = 900, MAX_LINE = 120, MAX_QLINE = 40;

    static List<Double> thin(List<Double> xs, int max) {
        if (xs.size() <= max) return xs;
        int step = (int) Math.ceil(xs.size() / (double) max);
        List<Double> out = new ArrayList<>();
        for (int i = 0; i < xs.size(); i += step) out.add(xs.get(i));
        if (!out.get(out.size() - 1).equals(xs.get(xs.size() - 1))) out.add(xs.get(xs.size() - 1));
        return out;
    }
    static double r2(double x) { return Math.round(x * 100) / 100.0; }
    private static Double optD(JSONObject o, String k) { return o.isNull(k) || !o.has(k) ? null : o.optDouble(k); }

    private static String nyDay(long sec) {
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.US);
        f.setTimeZone(java.util.TimeZone.getTimeZone("America/New_York"));
        return f.format(new java.util.Date(sec * 1000));
    }
    /**
     * A symbol Yahoo did not answer for this time: its last good price (`good`: {symbol: {p, pc, day}}), not the one from
     * when the app was last open. A price from an earlier day than the others adds nothing to today's move. Returns the
     * new `good`, with what was read now.
     */
    public static JSONObject fillLast(Map<String, Chart> charts, JSONObject good, Iterable<String> syms) throws JSONException {
        String today = "";
        JSONObject out = new JSONObject();
        for (Map.Entry<String, Chart> e : charts.entrySet()) {
            Chart c = e.getValue();
            String day = c.t.length > 0 ? nyDay(c.t[c.t.length - 1]) : "";
            if (!e.getKey().contains("-") && day.compareTo(today) > 0) today = day;      // not crypto: it trades at weekends too
            out.put(e.getKey(), new JSONObject().put("p", c.p).put("pc", c.pc != null ? (Object) c.pc : JSONObject.NULL).put("day", day));
        }
        for (String s : syms) {
            JSONObject g = good != null ? good.optJSONObject(s) : null;
            if (charts.containsKey(s) || g == null) continue;
            Chart c = new Chart();
            c.p = g.getDouble("p");
            c.pc = g.optString("day").compareTo(today) < 0 ? (Double) c.p : optD(g, "pc");
            charts.put(s, c);
            out.put(s, g);
        }
        return out;
    }

    /** The widget's numbers (WidgetData) from the spec the app stored and each symbol's day. */
    public static JSONObject compute(JSONObject spec, Map<String, Chart> charts, long now) throws JSONException {
        double cash = spec.optDouble("cash", 0), value = cash, prev = cash, gain = 0, cost = 0;
        int known = 0;
        JSONArray hs = spec.optJSONArray("holdings");
        if (hs == null) hs = new JSONArray();
        List<String> ts = new ArrayList<>(); List<Double> vs = new ArrayList<>();
        TreeSet<Long> buckets = new TreeSet<>();
        for (int i = 0; i < hs.length(); i++) {
            JSONObject h = hs.getJSONObject(i);
            String t = h.getString("t");
            Chart c = charts.get(t);
            double hp = h.getDouble("p"); Double hpc = optD(h, "pc");
            double p = c != null ? c.p : hp, pc = c != null ? (c.pc != null ? c.pc : p) : (hpc != null ? hpc : hp);
            double sh = h.getDouble("sh"), fx = h.getDouble("fx"), v = sh * p * fx;
            // adj: today's buys from their buy price. It belongs to the session the app saw: once Android reads a new
            // previous close, those shares count from it too.
            boolean newDay = c != null && c.pc != null && (hpc == null || Math.abs(c.pc - hpc) > 5e-4 * hpc);
            value += v; prev += sh * pc * fx + (newDay ? 0 : h.optDouble("adj", 0)); ts.add(t); vs.add(v);
            Double hc = optD(h, "cost");
            if (hc != null) { gain += v - hc; cost += hc; known++; }
            if (c != null) for (long x : c.t) buckets.add(Math.floorDiv(x, BUCKET) * BUCKET);
        }
        List<Double> line = new ArrayList<>();
        line.add(r2(prev));
        for (long g : buckets) {
            double v = cash;
            for (int i = 0; i < hs.length(); i++) {
                JSONObject h = hs.getJSONObject(i);
                Chart c = charts.get(h.getString("t"));
                double hp = h.getDouble("p"); Double hpc = optD(h, "pc");
                double last = c != null ? (c.pc != null ? c.pc : c.p) : (hpc != null ? hpc : hp);
                if (c != null) for (int k = 0; k < c.t.length && Math.floorDiv(c.t[k], BUCKET) * BUCKET <= g; k++) { Double x = c.c[k]; if (x != null) last = x; }
                v += h.getDouble("sh") * last * h.getDouble("fx");
            }
            line.add(r2(v));
        }
        line.add(r2(value));
        JSONObject quotes = new JSONObject();
        LinkedHashSet<String> syms = new LinkedHashSet<>(ts);
        JSONArray ex = spec.optJSONArray("extra");
        for (int i = 0; ex != null && i < ex.length(); i++) syms.add(ex.getString(i));
        JSONObject xq = spec.optJSONObject("xq");             // the app's own prices for the extra symbols
        for (String s : syms) {
            Chart c = charts.get(s);
            JSONObject h = null;
            for (int i = 0; i < hs.length(); i++) if (hs.getJSONObject(i).getString("t").equals(s)) { h = hs.getJSONObject(i); break; }
            JSONObject x = xq != null ? xq.optJSONObject(s) : null;
            if (c == null && h == null && x == null) continue;
            double p = c != null ? c.p : h != null ? h.getDouble("p") : x.getDouble("p");
            Double pc = c != null ? c.pc : h != null ? optD(h, "pc") : optD(x, "pc");
            List<Double> ql = new ArrayList<>();
            ql.add(pc != null ? pc : p);
            if (c != null) for (Double v : c.c) if (v != null) ql.add(v);
            ql.add(p);
            JSONObject q = new JSONObject();
            q.put("p", p);
            q.put("pct", pc != null && pc != 0 ? (Object) r2(((p - pc) / pc) * 100) : JSONObject.NULL);
            q.put("line", new JSONArray(thin(ql, MAX_QLINE)));
            quotes.put(s, q);
        }
        double invested = 0;
        for (double v : vs) invested += v;
        List<Integer> order = new ArrayList<>();
        for (int i = 0; i < vs.size(); i++) if (vs.get(i) > 0) order.add(i);
        Collections.sort(order, (a, b) -> {
            int k = Double.compare(vs.get(b), vs.get(a));
            return k != 0 ? k : ts.get(a).compareTo(ts.get(b));
        });
        JSONArray weights = new JSONArray();
        if (invested > 0) for (int i : order) weights.put(new JSONObject().put("t", ts.get(i)).put("w", r2((vs.get(i) / invested) * 100)));
        JSONObject d = new JSONObject();
        d.put("at", now); d.put("base", spec.optString("base", "USD"));
        d.put("value", r2(value)); d.put("day", r2(value - prev));
        d.put("dayPct", prev > 0 ? (Object) r2(((value - prev) / prev) * 100) : JSONObject.NULL);
        d.put("gain", known > 0 ? (Object) r2(gain) : JSONObject.NULL);
        d.put("gainPct", known > 0 && cost > 0 ? (Object) r2((gain / cost) * 100) : JSONObject.NULL);
        d.put("line", new JSONArray(thin(line, MAX_LINE)));
        d.put("quotes", quotes); d.put("weights", weights);
        return d;
    }

    // ------------------------------------------------------------ text
    private static final Map<String, String> SYM = new HashMap<>();
    static {
        String[][] s = {{"USD", "$"}, {"EUR", "€"}, {"GBP", "£"}, {"ILS", "₪"}, {"JPY", "¥"}, {"INR", "₹"}, {"CNY", "¥"}, {"KRW", "₩"},
            {"CAD", "C$"}, {"AUD", "A$"}, {"HKD", "HK$"}, {"CHF", "CHF "}};
        for (String[] x : s) SYM.put(x[0], x[1]);
    }
    static String group(double n) {
        String s = String.valueOf(Math.round(Math.abs(n)));
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < s.length(); i++) { if (i > 0 && (s.length() - i) % 3 == 0) out.append(','); out.append(s.charAt(i)); }
        return out.toString();
    }
    /** As JavaScript's toFixed: the double's exact value, halves rounded up (String.format rounds its decimal text instead). */
    static String fixed(double x, int d) { return new BigDecimal(x).setScale(d, RoundingMode.HALF_UP).toPlainString(); }
    public static String money(double n, String cur, boolean shortForm, boolean sign) {
        double a = Math.abs(n);
        String sym = SYM.containsKey(cur) ? SYM.get(cur) : cur + " ", pre = n < 0 ? "-" : sign ? "+" : "", body;
        if (shortForm && a >= 1e9) body = fixed(a / 1e9, 2) + "B";
        else if (shortForm && a >= 1e6) body = fixed(a / 1e6, 2) + "M";
        else if (shortForm && a >= 1e4) body = fixed(a / 1e3, 1) + "K";
        else if (a < 100 && a != Math.round(a)) body = fixed(a, 2);
        else body = group(a);
        return pre + sym + body;
    }
    public static String pct(Double n) {
        if (n == null) return "—";
        return (n > 0 ? "+" : n < 0 ? "-" : "") + fixed(Math.abs(n), 2) + "%";
    }
    public static String priceText(double p) { return Math.abs(p) >= 1000 ? group(p) : fixed(p, 2); }
    static final String[][] MARKETS = {{"^GSPC", "S&P 500"}, {"^IXIC", "Nasdaq"}, {"^DJI", "Dow"}, {"^RUT", "Russell"}, {"^VIX", "VIX"},
        {"BTC-USD", "Bitcoin"}, {"GC=F", "Gold"}, {"CL=F", "Oil"}, {"EURUSD=X", "EUR/USD"}};
    public static String marketName(String s) { for (String[] m : MARKETS) if (m[0].equals(s)) return m[1]; return s; }

    // ------------------------------------------------------------ layout
    /** A block's height in units; -1 for a kind this version does not know (left out). */
    public static double units(Block b) {
        switch (b.kind) {
            case "value": return 2.2;
            case "day": case "gain": case "label": return 1.2;
            case "line": return 2.4;
            case "movers": return 0.95 * b.n + 0.1;
            case "stock": return 1.6;
            case "markets": return 1.5;
            case "pie": return 3.2;
            case "time": return 0.8;
            default: return -1;
        }
    }
    public static final class Placed { public int i, col; public double x, y, w, h; }
    public static final class Layout { public double u; public List<Placed> items = new ArrayList<>(); public int hidden, cols; double[] used; }

    public static Layout layout(Config c, double w, double h, double s) {
        double pad = 14 * s, gap = 8 * s;
        List<int[]> rowsI = new ArrayList<>(); List<Double> rowsU = new ArrayList<>();
        for (int i = 0; i < c.blocks.size(); i++) {
            Block b = c.blocks.get(i), n = i + 1 < c.blocks.size() ? c.blocks.get(i + 1) : null;
            if (b.half && n != null && n.half) { rowsI.add(new int[]{i, i + 1}); rowsU.add(Math.max(units(b), units(n))); i++; }
            else { rowsI.add(new int[]{i}); rowsU.add(units(b)); }
        }
        int cols = w > 1.6 * h && rowsI.size() > 1 ? 2 : 1;
        double colW = (w - 2 * pad - gap * (cols - 1)) / cols, ah = h - 2 * pad, total = 0;
        for (double u : rowsU) total += u;
        double minU = 15 * s, maxU = 30 * s;
        // the unit that fills the columns; smaller (to the minimum) before leaving any block out
        double u = total > 0 ? (cols * ah - gap * Math.max(0, rowsI.size() - cols)) / total : maxU;
        u = Math.min(maxU, Math.max(minU, u));
        Layout L = place(rowsI, rowsU, u, cols, colW, ah, pad, gap);
        while (L.hidden > 0 && u > minU) { u = Math.max(minU, u * 0.95); L = place(rowsI, rowsU, u, cols, colW, ah, pad, gap); }
        for (Placed it : L.items) it.y += Math.max(0, (ah - L.used[it.col]) / 2);
        for (Placed it : L.items) { it.x = r2(it.x); it.y = r2(it.y); it.w = r2(it.w); it.h = r2(it.h); }
        L.u = u; L.cols = cols;
        return L;
    }
    private static Layout place(List<int[]> rowsI, List<Double> rowsU, double u, int cols, double colW, double ah, double pad, double gap) {
        Layout L = new Layout();
        double[] used = new double[cols];
        int col = 0; double y = 0; boolean done = false;
        for (int r = 0; r < rowsI.size(); r++) {
            int[] ri = rowsI.get(r);
            double rh = rowsU.get(r) * u;
            if (!done && y > 0 && y + gap + rh > ah + 0.5) {
                used[col] = y;
                if (col + 1 < cols) { col++; y = 0; } else done = true;
            }
            if (done || rh > ah + 0.5) { L.hidden += ri.length; done = true; continue; }
            double top = y > 0 ? y + gap : 0, x0 = pad + col * (colW + gap);
            if (ri.length == 2) {
                double hw = (colW - gap) / 2;
                L.items.add(placed(ri[0], col, x0, pad + top, hw, rh));
                L.items.add(placed(ri[1], col, x0 + hw + gap, pad + top, hw, rh));
            } else L.items.add(placed(ri[0], col, x0, pad + top, colW, rh));
            y = top + rh;
        }
        used[col] = y;
        L.used = used;
        return L;
    }
    private static Placed placed(int i, int col, double x, double y, double w, double h) {
        Placed p = new Placed(); p.i = i; p.col = col; p.x = x; p.y = y; p.w = w; p.h = h; return p;
    }

    // ------------------------------------------------------------ Yahoo's chart answer
    private static final Map<String, Double> MINOR = new LinkedHashMap<>();
    static { MINOR.put("ILA", 100.0); MINOR.put("GBp", 100.0); MINOR.put("GBX", 100.0); MINOR.put("ZAc", 100.0); }
    /** One symbol's day from Yahoo's v8 chart JSON (agorot, pence and cents divided into the major unit), or null. */
    public static Chart chart(String body) {
        try {
            JSONObject r = new JSONObject(body).getJSONObject("chart").getJSONArray("result").getJSONObject(0), m = r.getJSONObject("meta");
            Double div = MINOR.get(m.optString("currency", ""));
            double k = div != null ? div : 1;
            Chart c = new Chart();
            JSONArray t = r.optJSONArray("timestamp");
            JSONObject ind = r.optJSONObject("indicators");
            JSONArray q = ind != null ? ind.optJSONArray("quote") : null;
            JSONArray cl = q != null && q.length() > 0 ? q.getJSONObject(0).optJSONArray("close") : null;
            Double lastClose = null;
            if (t != null && cl != null) {
                int n = Math.min(t.length(), cl.length());
                c.t = new long[n]; c.c = new Double[n];
                for (int i = 0; i < n; i++) { c.t[i] = t.getLong(i); c.c[i] = cl.isNull(i) ? null : cl.getDouble(i) / k; if (c.c[i] != null) lastClose = c.c[i]; }
            }
            // as the app (yahoo.ts): the regular price, else the last close; the previous close first, then the chart's
            Double p = optD(m, "regularMarketPrice");
            if (p == null && lastClose == null) return null;
            c.p = p != null ? p / k : lastClose;
            Double pc = optD(m, "previousClose");
            if (pc == null) pc = optD(m, "chartPreviousClose");
            c.pc = pc != null ? pc / k : null;
            return c;
        } catch (JSONException e) { return null; }
    }
}
