package com.projectinvest.app;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** Draws the home-screen widget into a bitmap: a line-by-line port of web/src/widget/draw.ts (change both together). */
final class WidgetDraw {
    private WidgetDraw() {}
    static final long STALE_MS = 2 * 3600_000L;

    static final class Ink { int text, muted, up, down, faint; }
    /** Relative brightness of a color (0 black .. 1 white). */
    static double lum(String hex) {
        int n = parse(hex, 0xff000000);
        return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
    }
    /** Text colors; light text on a bright, colorful background gets pale green and red, which stay readable there. */
    static Ink inkOf(String ink, String bg, String bg2) {
        Ink k = new Ink();
        if ("dark".equals(ink)) { k.text = 0xff15151a; k.muted = 0x9415151a; k.up = 0xff0a8a2a; k.down = 0xffd03b3b; k.faint = 0x2415151a; }
        else {
            k.text = 0xfff4f4f2; k.muted = 0x9ef4f4f2; k.faint = 0x29f4f4f2;
            boolean bright = bg != null && Math.max(lum(bg), bg2 != null ? lum(bg2) : 0) > 0.3;
            k.up = bright ? 0xffc4ffd6 : 0xff2bd46a; k.down = bright ? 0xffffd1d1 : 0xffff6b6b;
        }
        return k;
    }
    // format.ts SERIES and seriesColor(): the app's validated palette, then lighter and darker steps
    private static final int[] SERIES = {0x3987e5, 0xd95926, 0x199e70, 0xc98500, 0xd55181, 0x008300, 0x9085e9, 0xe66767};
    static int seriesColor(int i) {
        int base = SERIES[i % SERIES.length], round = i / SERIES.length;
        if (round == 0) return 0xff000000 | base;
        double[][] steps = {{255, 0.38}, {0, 0.32}, {255, 0.6}, {0, 0.5}};
        double[] st = steps[(round - 1) % steps.length];
        int r = (base >> 16) & 255, g = (base >> 8) & 255, b = base & 255;
        r = (int) Math.round(r + (st[0] - r) * st[1]); g = (int) Math.round(g + (st[0] - g) * st[1]); b = (int) Math.round(b + (st[0] - b) * st[1]);
        return Color.rgb(r, g, b);
    }
    static int parse(String hex, int fallback) { try { return Color.parseColor(hex); } catch (Exception e) { return fallback; } }
    static int withAlpha(int color, double a) { return (color & 0x00ffffff) | ((int) Math.round(a * 255) << 24); }

    private static Paint textPaint(float size, boolean bold, int color) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        p.setTypeface(Typeface.create(Typeface.SANS_SERIF, bold ? Typeface.BOLD : Typeface.NORMAL));
        p.setTextSize(size); p.setColor(color);
        return p;
    }
    /** The first text that fits (shrinking to 75%), ellipsized as a last resort. Returns the drawn width. */
    static float text(Canvas g, String[] texts, double x, double y, double max, double size, boolean bold, int color, boolean right) {
        String t = null; double sz = size;
        for (String s : texts) if (textPaint((float) size, bold, color).measureText(s) <= max) { t = s; break; }
        if (t == null) {
            String last = texts[texts.length - 1];
            for (double s = size * 0.92; s >= size * 0.75; s *= 0.92)
                if (textPaint((float) s, bold, color).measureText(last) <= max) { t = last; sz = s; break; }
            if (t == null) {
                sz = size * 0.75;
                Paint p = textPaint((float) sz, bold, color);
                String c = last;
                while (c.length() > 1 && p.measureText(c + "…") > max) c = c.substring(0, c.length() - 1);
                t = c + "…";
            }
        }
        Paint p = textPaint((float) sz, bold, color);
        p.setTextAlign(right ? Paint.Align.RIGHT : Paint.Align.LEFT);
        g.drawText(t, (float) x, (float) y, p);
        return p.measureText(t);
    }
    private static void spark(Canvas g, List<Double> xs, double x, double y, double w, double h, int color, double s, boolean fill, int faint) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setStyle(Paint.Style.STROKE); p.setStrokeCap(Paint.Cap.ROUND); p.setStrokeJoin(Paint.Join.ROUND);
        if (xs.size() < 2) { p.setColor(faint); p.setStrokeWidth((float) (2 * s)); g.drawLine((float) x, (float) (y + h / 2), (float) (x + w), (float) (y + h / 2), p); return; }
        double lo = Collections.min(xs), hi = Collections.max(xs);
        if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
        final double flo = lo, fhi = hi;
        int n = xs.size();
        float[] px = new float[n], py = new float[n];
        for (int i = 0; i < n; i++) { px[i] = (float) (x + (i / (double) (n - 1)) * w); py[i] = (float) (y + h - ((xs.get(i) - flo) / (fhi - flo)) * h); }
        // yesterday's close, dashed
        Paint d = new Paint(Paint.ANTI_ALIAS_FLAG);
        d.setStyle(Paint.Style.STROKE); d.setColor(faint); d.setStrokeWidth((float) s);
        d.setPathEffect(new DashPathEffect(new float[]{(float) (3 * s), (float) (3 * s)}, 0));
        g.drawLine((float) x, py[0], (float) (x + w), py[0], d);
        Path line = new Path();
        line.moveTo(px[0], py[0]);
        for (int i = 1; i < n; i++) line.lineTo(px[i], py[i]);
        if (fill) {
            Path area = new Path(line);
            area.lineTo((float) (x + w), (float) (y + h)); area.lineTo((float) x, (float) (y + h)); area.close();
            Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
            f.setShader(new LinearGradient(0, (float) y, 0, (float) (y + h), withAlpha(color, 0.32), withAlpha(color, 0), Shader.TileMode.CLAMP));
            g.drawPath(area, f);
        }
        p.setColor(color); p.setStrokeWidth((float) (2 * s));
        g.drawPath(line, p);
    }
    private static int signColor(Ink ink, Double v) { return v == null ? ink.muted : v >= 0 ? ink.up : ink.down; }
    private static Double optD(JSONObject o, String k) { return o == null || !o.has(k) || o.isNull(k) ? null : o.optDouble(k); }
    private static List<Double> list(JSONArray a) {
        List<Double> out = new ArrayList<>();
        for (int i = 0; a != null && i < a.length(); i++) out.add(a.optDouble(i));
        return out;
    }
    static String clock(long at, long now) {
        Calendar d = Calendar.getInstance(), n = Calendar.getInstance();
        d.setTimeInMillis(at); n.setTimeInMillis(now);
        boolean today = d.get(Calendar.YEAR) == n.get(Calendar.YEAR) && d.get(Calendar.DAY_OF_YEAR) == n.get(Calendar.DAY_OF_YEAR);
        return new SimpleDateFormat(today ? "HH:mm" : "d MMM", Locale.getDefault()).format(new Date(at));
    }

    private static void block(Canvas g, WidgetModel.Block b, WidgetModel.Placed r, double u, double s, WidgetModel.Config c, JSONObject d, Ink ink) {
        double x = r.x, y = r.y, w = r.w, h = r.h;
        String cur = d != null ? d.optString("base", "USD") : "USD";
        JSONObject quotes = d != null ? d.optJSONObject("quotes") : null;
        switch (b.kind) {
            case "value": {
                // numbers older than 2 hours say when they are from
                long at = d != null ? d.optLong("at") : 0;
                String old = d != null && System.currentTimeMillis() - at > STALE_MS ? " · " + clock(at, System.currentTimeMillis()) : "";
                text(g, new String[]{"Portfolio" + old, "Portfolio"}, x, y + 0.55 * u, w, 0.48 * u, false, ink.muted, false);
                String[] v = d == null ? new String[]{"—"} : c.hide ? new String[]{"••••••"}
                    : new String[]{WidgetModel.money(d.optDouble("value"), cur, false, false), WidgetModel.money(d.optDouble("value"), cur, true, false)};
                text(g, v, x, y + 1.85 * u, w, 1.15 * u, true, ink.text, false);
                break;
            }
            case "day": case "gain": {
                boolean day = b.kind.equals("day");
                Double amt = optD(d, day ? "day" : "gain"), p = optD(d, day ? "dayPct" : "gainPct");
                text(g, new String[]{day ? "Today" : "All time"}, x, y + 0.45 * u, w, 0.46 * u, false, ink.muted, false);
                String pc = WidgetModel.pct(p);
                String[] t = amt == null ? new String[]{"—"} : c.hide ? new String[]{pc}
                    : new String[]{WidgetModel.money(amt, cur, false, true) + "  " + pc, WidgetModel.money(amt, cur, true, true) + "  " + pc, pc};
                text(g, t, x, y + 1.05 * u, w, 0.6 * u, true, signColor(ink, amt), false);
                break;
            }
            case "line": {
                List<Double> xs = list(d != null ? d.optJSONArray("line") : null);
                spark(g, xs, x, y + 0.1 * u, w, h - 0.2 * u, xs.size() > 1 && xs.get(xs.size() - 1) < xs.get(0) ? ink.down : ink.up, s, true, ink.faint);
                break;
            }
            case "movers": {
                JSONArray ws = d != null ? d.optJSONArray("weights") : null;
                List<Object[]> rows = new ArrayList<>();
                for (int i = 0; ws != null && i < ws.length(); i++) {
                    String t = ws.optJSONObject(i).optString("t");
                    JSONObject q = quotes != null ? quotes.optJSONObject(t) : null;
                    Double pc = optD(q, "pct");
                    if (pc != null) rows.add(new Object[]{t, pc});
                }
                Collections.sort(rows, (a, z) -> {
                    int k = Double.compare(Math.abs((Double) z[1]), Math.abs((Double) a[1]));
                    return k != 0 ? k : ((String) a[0]).compareTo((String) z[0]);
                });
                if (rows.isEmpty()) { text(g, new String[]{"No moves yet"}, x, y + 0.65 * u, w, 0.48 * u, false, ink.muted, false); break; }
                for (int k = 0; k < rows.size() && k < b.n; k++) {
                    String t = (String) rows.get(k)[0]; Double pc = (Double) rows.get(k)[1];
                    double by = y + k * 0.95 * u + 0.66 * u;
                    int col = signColor(ink, pc);
                    double pw = textPaint((float) (0.52 * u), true, col).measureText(WidgetModel.pct(pc)) + 0.5 * u;
                    Paint pill = new Paint(Paint.ANTI_ALIAS_FLAG);
                    pill.setColor(withAlpha(col, 0.18));
                    g.drawRoundRect(new RectF((float) (x + w - pw), (float) (by - 0.52 * u), (float) (x + w), (float) (by + 0.2 * u)), (float) (0.36 * u), (float) (0.36 * u), pill);
                    text(g, new String[]{WidgetModel.pct(pc)}, x + w - 0.25 * u, by, pw, 0.52 * u, true, col, true);
                    text(g, new String[]{t}, x, by, w - pw - 0.3 * u, 0.54 * u, true, ink.text, false);
                }
                break;
            }
            case "stock": {
                String t = b.ticker != null ? b.ticker : "";
                JSONObject q = quotes != null ? quotes.optJSONObject(t) : null;
                Double pc = optD(q, "pct");
                float pw = text(g, new String[]{q != null ? WidgetModel.pct(pc) : "—"}, x + w, y + 0.6 * u, w * 0.5, 0.54 * u, true, signColor(ink, pc), true);
                text(g, new String[]{t}, x, y + 0.6 * u, w - pw - 0.3 * u, 0.56 * u, true, ink.text, false);
                text(g, new String[]{q != null ? WidgetModel.priceText(q.optDouble("p")) : ""}, x, y + 1.35 * u, w * 0.5, 0.48 * u, false, ink.muted, false);
                if (q != null && w > 110 * s) spark(g, list(q.optJSONArray("line")), x + w * 0.48, y + 0.85 * u, w * 0.52, 0.6 * u, signColor(ink, pc), s, false, ink.faint);
                break;
            }
            case "markets": {
                int n = Math.min(3, b.symbols.size());
                double cw = n > 0 ? w / n : w;
                for (int k = 0; k < n; k++) {
                    String m = b.symbols.get(k);
                    JSONObject q = quotes != null ? quotes.optJSONObject(m) : null;
                    Double pc = optD(q, "pct");
                    double cx = x + k * cw;
                    text(g, new String[]{WidgetModel.marketName(m)}, cx, y + 0.55 * u, cw - 0.2 * u, 0.44 * u, false, ink.muted, false);
                    text(g, new String[]{q != null ? WidgetModel.pct(pc) : "—"}, cx, y + 1.25 * u, cw - 0.2 * u, 0.56 * u, true, signColor(ink, pc), false);
                }
                break;
            }
            case "pie": {
                JSONArray ws = d != null ? d.optJSONArray("weights") : null;
                int n = ws != null ? ws.length() : 0;
                double dia = Math.min(h, w * 0.45), cx = x + dia / 2, cy = y + h / 2, th = dia * 0.22, rr = dia / 2 - th / 2;
                RectF oval = new RectF((float) (cx - rr), (float) (cy - rr), (float) (cx + rr), (float) (cy + rr));
                Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
                ring.setStyle(Paint.Style.STROKE); ring.setStrokeWidth((float) th); ring.setStrokeCap(Paint.Cap.BUTT);
                if (n == 0) { ring.setColor(ink.faint); g.drawOval(oval, ring); }
                double a = -90;
                for (int i = 0; i < n; i++) {
                    double sweep = ws.optJSONObject(i).optDouble("w") / 100 * 360;
                    ring.setColor(seriesColor(i)); g.drawArc(oval, (float) a, (float) sweep, false, ring); a += sweep;
                }
                double lx = x + dia + 0.5 * u, lw = w - dia - 0.5 * u, rh = 0.7 * u;
                int top = Math.min(4, n);
                double y0 = cy - (top * rh) / 2 + 0.5 * u;
                Paint dot = new Paint(Paint.ANTI_ALIAS_FLAG);
                for (int i = 0; i < top; i++) {
                    JSONObject wi = ws.optJSONObject(i);
                    double ly = y0 + i * rh;
                    dot.setColor(seriesColor(i)); g.drawCircle((float) (lx + 0.15 * u), (float) (ly - 0.15 * u), (float) (0.15 * u), dot);
                    float pw = text(g, new String[]{Math.round(wi.optDouble("w")) + "%"}, lx + lw, ly, lw * 0.4, 0.44 * u, false, ink.muted, true);
                    text(g, new String[]{wi.optString("t")}, lx + 0.45 * u, ly, lw - pw - 0.6 * u, 0.46 * u, true, ink.text, false);
                }
                break;
            }
            case "label":
                text(g, new String[]{b.text != null && !b.text.isEmpty() ? b.text : "My portfolio"}, x, y + 0.82 * u, w, 0.62 * u, true, ink.text, false);
                break;
            case "time":
                text(g, new String[]{d != null ? "↻ " + clock(d.optLong("at"), System.currentTimeMillis()) : "↻ —"}, x, y + 0.55 * u, w, 0.44 * u, false, ink.muted, false);
                break;
            default: break;
        }
    }

    /** The whole widget, w x h px at s px per dp. */
    static Bitmap draw(WidgetModel.Config c, JSONObject d, int w, int h, double s) {
        Bitmap bmp = Bitmap.createBitmap(Math.max(1, w), Math.max(1, h), Bitmap.Config.ARGB_8888);
        Canvas g = new Canvas(bmp);
        WidgetModel.Theme t = c.theme;
        Ink ink = inkOf(t.ink, t.bg, t.bg2);
        Path clip = new Path();
        float rad = (float) Math.min(t.radius * s, Math.min(w, h) / 2.0);
        clip.addRoundRect(new RectF(0, 0, w, h), rad, rad, Path.Direction.CW);
        g.save(); g.clipPath(clip);
        int alpha = (int) Math.round(t.alpha * 255);
        Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
        int bg1 = parse(t.bg, 0xff0a0a0c);
        if (t.bg2 != null) bg.setShader(new LinearGradient(0, 0, w, h, bg1, parse(t.bg2, bg1), Shader.TileMode.CLAMP));
        else bg.setColor(bg1);
        bg.setAlpha(alpha);
        g.drawRect(0, 0, w, h, bg);
        if (t.glow != null) {
            Paint gl = new Paint(Paint.ANTI_ALIAS_FLAG);
            int gc = parse(t.glow, 0xff3987e5);
            gl.setShader(new RadialGradient(0, 0, (float) (Math.max(w, h) * 0.9), withAlpha(gc, 0.42), withAlpha(gc, 0), Shader.TileMode.CLAMP));
            gl.setAlpha(alpha);
            g.drawRect(0, 0, w, h, gl);
        }
        WidgetModel.Layout L = WidgetModel.layout(c, w, h, s);
        for (WidgetModel.Placed it : L.items) {
            g.save();
            g.clipRect((float) (it.x - 2 * s), (float) (it.y - 2 * s), (float) (it.x + it.w + 2 * s), (float) (it.y + it.h + 2 * s));
            try { block(g, c.blocks.get(it.i), it, L.u, s, c, d, ink); } catch (Exception ignored) { /* one bad block never blanks the widget */ }
            g.restore();
        }
        g.restore();
        return bmp;
    }
}
