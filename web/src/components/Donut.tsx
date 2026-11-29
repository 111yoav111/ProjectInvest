import React, { useMemo, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { CASH, money, pct, seriesColor } from "../format";

export type Slice = { key: string; label: string; sub?: string; value: number; order?: number };

/** Part-to-whole donut. Colors follow the entity (stable per key), not its rank. */
export function Donut({ slices, currency, centerLabel, onSelect, onCenter, vtName }: {
  slices: Slice[]; currency: string; centerLabel: string; onSelect?: (key: string) => void;
  onCenter?: () => void;              // the hole opens the whole portfolio
  vtName?: string;                    // view-transition-name, to morph into the page it opens
}) {
  const pickable = (k: string) => !!onSelect && k !== "Cash" && k !== "Unknown";
  const [hot, setHot] = useState<string | null>(null);

  const data = useMemo(() => {
    const items = slices.filter((s) => s.value > 0);
    const cash = items.filter((s) => s.key === "Cash");
    // Every holding gets its own slice (no "Other"): you see all of your stocks.
    const shown = items.filter((s) => s.key !== "Cash").sort((a, b) => b.value - a.value);
    // Color by a stable order (e.g. when the holding was added), so a price
    // move that swaps two ranks doesn't repaint them.
    const stable = [...shown].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.key.localeCompare(b.key));
    const colorOf = new Map(stable.map((s, i) => [s.key, seriesColor(i)]));
    const out = shown.map((s) => ({ ...s, color: colorOf.get(s.key)! }));
    for (const c of cash) out.push({ ...c, color: CASH });
    return out;
  }, [slices]);

  const total = data.reduce((a, d) => a + d.value, 0);
  const hotItem = data.find((d) => d.key === hot);

  if (!data.length) return <div className="empty small">Nothing to chart yet.</div>;

  return (
    <div className="donut-wrap">
      <div className="donut-box" role="img" style={vtName ? { viewTransitionName: vtName } as React.CSSProperties : undefined}
           aria-label={`${centerLabel}: ${data.slice(0, 6).map((d) => `${d.label} ${total ? Math.round((d.value / total) * 100) : 0}%`).join(", ")}${data.length > 6 ? `, and ${data.length - 6} more` : ""}`}>
        <ResponsiveContainer>
          <PieChart accessibilityLayer={false} tabIndex={-1}>
            <Pie data={data} dataKey="value" nameKey="label" innerRadius="66%" outerRadius="96%" rootTabIndex={-1}
                 startAngle={90} endAngle={-270} paddingAngle={data.length > 1 ? 1.2 : 0} cornerRadius={4}
                 stroke="var(--surface)" strokeWidth={2} isAnimationActive={false}
                 onMouseEnter={(_, i) => setHot(data[i].key)} onMouseLeave={() => setHot(null)}
                 onClick={(_, i) => { const k = data[i]?.key; if (k && pickable(k)) onSelect!(k); }}
                 style={{ cursor: onSelect ? "pointer" : undefined }}>
              {data.map((d) => (
                <Cell key={d.key} fill={d.color} opacity={hot && hot !== d.key ? 0.35 : 1} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        {onCenter && <button type="button" className="donut-hole" onClick={onCenter} aria-label="Open your portfolio" title="Open your portfolio" />}
        <div className="donut-center">
          {hotItem ? (
            <>
              <div className="small">{hotItem.label}</div>
              <div className="big">{money(hotItem.value, currency, true)}</div>
              <div className="muted small">{pct(hotItem.value / total, false, 1)}</div>
            </>
          ) : (
            <>
              <div className="small">{centerLabel}</div>
              <div className="big">{money(total, currency, true)}</div>
            </>
          )}
        </div>
      </div>
      <ul className="legend" aria-label="Allocation">
        {data.map((d) => (
          <li key={d.key} className={`${hot === d.key ? "hot" : ""} ${pickable(d.key) ? "pick" : ""}`} onMouseEnter={() => setHot(d.key)}
              onClick={pickable(d.key) ? () => onSelect!(d.key) : undefined}
              role={pickable(d.key) ? "button" : undefined} tabIndex={pickable(d.key) ? 0 : undefined}
              onKeyDown={pickable(d.key) ? (e) => { if (e.key === "Enter") onSelect!(d.key); else if (e.key === " ") e.preventDefault(); } : undefined}
              onKeyUp={pickable(d.key) ? (e) => { if (e.key === " ") onSelect!(d.key); } : undefined}
              onMouseLeave={() => setHot(null)} title={d.sub}>
            <span className="sw" style={{ background: d.color }} />
            <span className="nm">{d.label}{d.sub && <small>{d.sub}</small>}</span>
            <span className="v">{money(d.value, currency, true)}</span>
            <span className="w">{pct(d.value / total, false, 1)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
