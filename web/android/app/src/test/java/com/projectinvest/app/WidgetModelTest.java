package com.projectinvest.app;

import static org.junit.Assert.assertEquals;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/** The widget's Java model gives the TypeScript model's numbers, text and layout (web/src/widget/widget.fixture.json). */
public class WidgetModelTest {
    static JSONObject fixture() throws Exception {
        Path p = Paths.get("..", "..", "src", "widget", "widget.fixture.json");
        if (!Files.exists(p)) p = Paths.get("web", "src", "widget", "widget.fixture.json");
        return new JSONObject(new String(Files.readAllBytes(p), StandardCharsets.UTF_8));
    }
    /** Same JSON value: numbers within 1e-9 (key order and int/double spelling aside). */
    static void same(String where, Object a, Object b) throws Exception {
        if (a instanceof Number && b instanceof Number) { assertEquals(where, ((Number) a).doubleValue(), ((Number) b).doubleValue(), 1e-9); return; }
        if (a instanceof JSONObject && b instanceof JSONObject) {
            JSONObject x = (JSONObject) a, y = (JSONObject) b;
            assertEquals(where + " keys", x.length(), y.length());
            for (Iterator<String> it = x.keys(); it.hasNext(); ) { String k = it.next(); same(where + "." + k, x.get(k), y.opt(k)); }
            return;
        }
        if (a instanceof JSONArray && b instanceof JSONArray) {
            JSONArray x = (JSONArray) a, y = (JSONArray) b;
            assertEquals(where + " length", x.length(), y.length());
            for (int i = 0; i < x.length(); i++) same(where + "[" + i + "]", x.get(i), y.get(i));
            return;
        }
        assertEquals(where, String.valueOf(a), String.valueOf(b));
    }

    @Test
    public void numbersMatchTheApp() throws Exception {
        JSONArray cases = fixture().getJSONArray("cases");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject k = cases.getJSONObject(i), cs = k.getJSONObject("charts");
            Map<String, WidgetModel.Chart> charts = new HashMap<>();
            for (Iterator<String> it = cs.keys(); it.hasNext(); ) {
                String s = it.next();
                JSONObject c = cs.getJSONObject(s);
                WidgetModel.Chart x = new WidgetModel.Chart();
                x.p = c.getDouble("p"); x.pc = c.isNull("pc") ? null : c.getDouble("pc");
                JSONArray t = c.getJSONArray("t"), cl = c.getJSONArray("c");
                x.t = new long[t.length()]; x.c = new Double[cl.length()];
                for (int j = 0; j < t.length(); j++) { x.t[j] = t.getLong(j); x.c[j] = cl.isNull(j) ? null : cl.getDouble(j); }
                charts.put(s, x);
            }
            same("case " + i, k.getJSONObject("data"), WidgetModel.compute(k.getJSONObject("spec"), charts, k.getLong("now")));
        }
    }

    @Test
    public void textMatchesTheApp() throws Exception {
        JSONObject f = fixture();
        JSONArray m = f.getJSONArray("money");
        for (int i = 0; i < m.length(); i++) {
            JSONObject x = m.getJSONObject(i);
            assertEquals(x.getString("out"), WidgetModel.money(x.getDouble("n"), x.getString("cur"), x.getBoolean("short"), x.getBoolean("sign")));
        }
        JSONArray pr = f.getJSONArray("price");
        for (int i = 0; i < pr.length(); i++) {
            JSONObject x = pr.getJSONObject(i);
            assertEquals(x.getString("out"), WidgetModel.priceText(x.getDouble("n")));
        }
        JSONArray p = f.getJSONArray("pct");
        for (int i = 0; i < p.length(); i++) {
            JSONObject x = p.getJSONObject(i);
            assertEquals(x.getString("out"), WidgetModel.pct(x.isNull("n") ? null : x.getDouble("n")));
        }
    }

    @Test
    public void layoutMatchesTheApp() throws Exception {
        JSONArray ls = fixture().getJSONArray("layouts");
        for (int i = 0; i < ls.length(); i++) {
            JSONObject k = ls.getJSONObject(i), want = k.getJSONObject("layout");
            WidgetModel.Layout got = WidgetModel.layout(WidgetModel.config(k.getJSONObject("config").toString()), k.getDouble("w"), k.getDouble("h"), k.getDouble("s"));
            String at = "layout " + i;
            assertEquals(at + " u", want.getDouble("u"), got.u, 1e-9);
            assertEquals(at + " hidden", want.getInt("hidden"), got.hidden);
            assertEquals(at + " cols", want.getInt("cols"), got.cols);
            JSONArray items = want.getJSONArray("items");
            assertEquals(at + " items", items.length(), got.items.size());
            for (int j = 0; j < items.length(); j++) {
                JSONObject a = items.getJSONObject(j);
                WidgetModel.Placed b = got.items.get(j);
                assertEquals(at, a.getInt("i"), b.i);
                assertEquals(at, a.getDouble("x"), b.x, 1e-9); assertEquals(at, a.getDouble("y"), b.y, 1e-9);
                assertEquals(at, a.getDouble("w"), b.w, 1e-9); assertEquals(at, a.getDouble("h"), b.h, 1e-9);
            }
        }
    }

    @Test
    public void readsYahoosChart() {
        String body = "{\"chart\":{\"result\":[{\"meta\":{\"currency\":\"GBp\",\"regularMarketPrice\":420.5,\"chartPreviousClose\":410},"
            + "\"timestamp\":[1,2],\"indicators\":{\"quote\":[{\"close\":[415,null]}]}}]}}";
        WidgetModel.Chart c = WidgetModel.chart(body);
        assertEquals(4.205, c.p, 1e-12); assertEquals(4.1, c.pc, 1e-12);
        assertEquals(4.15, c.c[0], 1e-12); assertEquals(null, c.c[1]);
        assertEquals(null, WidgetModel.chart("{\"chart\":{\"result\":null}}"));
    }

    static WidgetModel.Chart day(double p, double pc, long t) {
        WidgetModel.Chart c = new WidgetModel.Chart();
        c.p = p; c.pc = pc; c.t = new long[]{t}; c.c = new Double[]{p};
        return c;
    }
    /** A symbol that did not answer keeps its last good price, and an older day's move is not today's. */
    @Test
    public void aFailedSymbolKeepsItsLastPrice() throws Exception {
        JSONObject spec = new JSONObject("{\"base\":\"USD\",\"cash\":0,\"holdings\":[{\"t\":\"AAA\",\"sh\":100,\"fx\":1,\"p\":100,\"pc\":90},{\"t\":\"BBB\",\"sh\":10,\"fx\":1,\"p\":200,\"pc\":200}]}");
        java.util.List<String> syms = java.util.Arrays.asList("AAA", "BBB");
        long mon = 1765810800L, tue = mon + 86400;                     // 15:00 UTC, New York mornings
        Map<String, WidgetModel.Chart> a = new HashMap<>();
        a.put("AAA", day(120, 119, mon)); a.put("BBB", day(200, 200, mon));
        JSONObject good = WidgetModel.fillLast(a, new JSONObject(), syms);
        Map<String, WidgetModel.Chart> same = new HashMap<>();
        same.put("BBB", day(200, 200, mon));
        WidgetModel.fillLast(same, good, syms);
        JSONObject d = WidgetModel.compute(spec, same, 1);
        assertEquals(14000, d.getDouble("value"), 1e-9); assertEquals(100, d.getDouble("day"), 1e-9);
        Map<String, WidgetModel.Chart> next = new HashMap<>();
        next.put("BBB", day(201, 200, tue));
        good = WidgetModel.fillLast(next, good, syms);
        d = WidgetModel.compute(spec, next, 1);
        assertEquals(14010, d.getDouble("value"), 1e-9); assertEquals(10, d.getDouble("day"), 1e-9);
        assertEquals(120, good.getJSONObject("AAA").getDouble("p"), 1e-9);      // kept for the next time too
    }
}
