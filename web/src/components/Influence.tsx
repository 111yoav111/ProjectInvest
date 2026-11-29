// Government contracts and lobbying on the stock page. Each section appears only when the company has some:
// nothing is drawn (no space kept, no "no data") until its numbers arrive, and nothing at all when there are none.
import { useEffect, useState, type ReactNode } from "react";
import { api, type GovContracts, type LobbyingAnswer } from "../api";
import { extLink } from "../safe";

const usd = (v: number) => {
  const a = Math.abs(v);
  return a >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : a >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`;
};
const agency = (n: string) => n.replace(/^Department of (the )?/, "").replace("National Aeronautics and Space Administration", "NASA")
  .replace("General Services Administration", "GSA");
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** ⓘ that opens one plain sentence under the heading (a tap target, no floating box to position). */
function Why({ children, label }: { children: ReactNode; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="info-btn" aria-expanded={open} aria-label={label} onClick={() => setOpen((v) => !v)}>i</button>
      {open && <div className="inf-why small muted">{children}</div>}
    </>
  );
}

export function GovContractsCard({ ticker, name }: { ticker: string; name: string }) {
  const [c, setC] = useState<GovContracts | null>(null);
  useEffect(() => {
    let live = true;
    setC(null);
    api.stockContracts!(ticker, name).then((r) => { if (live) setC(r.contracts); }).catch(() => undefined);
    return () => { live = false; };
  }, [ticker, name]);
  if (!c) return null;
  const ys = c.years, max = ys ? Math.max(...ys.map((y) => y.amount), 1) : 1, last = ys?.[ys.length - 1];
  return (
    <div className="card inf-card">
      <div className="inf-head">
        <h2>Government contracts</h2>
        <Why label="What these contracts are">US federal contract money obligated to the company each fiscal year (October to September), from USAspending.gov. Amounts are those listed under the matched recipient; a year still being reported can grow (Defense publishes 90 days late).</Why>
      </div>
      {ys && last && (
        <>
          <div className="small"><b>{usd(last.amount)}</b> <span className="muted">in FY{last.fy}{last.still_reported ? ", still being reported" : ""}</span></div>
          <div className="inf-bars" role="img" aria-label={ys.map((y) => `FY${y.fy} ${usd(y.amount)}`).join(", ")}>
            {ys.map((y) => (
              <div key={y.fy} className="inf-bar" title={`FY${y.fy}: ${usd(y.amount)}`}>
                <i className={y.still_reported ? "soft" : ""} style={{ height: `${Math.max(2, (Math.max(0, y.amount) / max) * 100)}%` }} />
                <span className="muted">{String(y.fy).slice(2)}</span>
              </div>))}
          </div>
        </>
      )}
      {c.agencies.length > 0 && <div className="small inf-line"><span className="muted">Top agencies</span> {c.agencies.map((a) => agency(a.name)).join(" · ")}</div>}
      {c.largest && (
        <a className="small inf-line inf-award" {...extLink(c.largest.url)}>
          <span className="muted">Largest new award</span> <b>{usd(c.largest.amount)}</b>
          {c.largest.agency ? ` · ${agency(c.largest.agency)}` : ""}{c.largest.start ? ` · ${day(c.largest.start)}` : ""}
          {c.largest.what ? <span className="muted"> · {c.largest.what.toLowerCase()}</span> : null} ↗
        </a>)}
      <div className="muted small inf-foot">
        {c.matched.how === "name" ? "Matched by name: " : "Matched by parent UEI: "}
        <a {...extLink(c.matched.url)}>{c.matched.name}</a>{c.matched.how === "parent" ? ` (${c.matched.uei})` : ""}
        {c.matched.recipients > 1 ? ` + ${c.matched.recipients - 1} more record${c.matched.recipients > 2 ? "s" : ""} with this name` : ""} · USAspending.gov, {day(c.as_of)}
      </div>
    </div>
  );
}

export function LobbyingCard({ ticker, name }: { ticker: string; name: string }) {
  const [a, setA] = useState<LobbyingAnswer | null>(null);
  useEffect(() => {
    let live = true, timer = 0, tries = 0;
    setA(null);
    const tick = () => api.stockLobbying!(ticker, name).then((r) => {
      if (!live) return;
      setA(r);
      if (r.lobbying && r.partial && ++tries < 6) timer = window.setTimeout(tick, 5000);   // officials' reports still being read
    }).catch(() => undefined);
    tick();
    return () => { live = false; window.clearTimeout(timer); };
  }, [ticker, name]);
  const l = a?.lobbying;
  if (!a || !l) return null;
  return (
    <div className="card inf-card">
      <div className="inf-head">
        <p className="inf-lobby">
          <b>Lobbying:</b> {usd(l.total)} in the last 4 quarters
          {l.issues.length > 0 && <> · <span className="muted">top issues:</span> {l.issues.map((i) => i.label).join(", ")}</>}
          {l.bills.length > 0 && <> · <span className="muted">bills:</span> {l.bills.join(", ")}</>}
        </p>
        <Why label="What lobbying reports are">Companies must report what they spend lobbying Congress and the issues they lobby on. {l.period}; amounts are rounded to $10,000. Retrieved from LDA.gov on {day(l.retrieved)}. {l.disclaimer}</Why>
      </div>
      {a.overlap.length > 0 && (
        <div className="inf-overlap small">
          <div className="muted">Traded {ticker} and sit on a committee for these issues</div>
          {a.overlap.map((o) => (
            <div key={`${o.district}${o.name}`}>
              <b>{o.name}</b> <span className="muted">{o.district}</span>{" "}
              {[o.buys ? `bought ×${o.buys}` : "", o.sells ? `sold ×${o.sells}` : ""].filter(Boolean).join(", ")}
              <span className="muted"> · </span>{o.committees.join(", ")} <span className="muted">({o.issues.join(", ")})</span>
            </div>))}
          <div className="muted">Two facts side by side, not a link between them. Committee seats: House Clerk{a.committees_as_of ? `, ${a.committees_as_of}` : ""}.</div>
        </div>
      )}
      <div className="muted small inf-foot">
        Registered client: {l.document ? <a {...extLink(l.document)}>{l.client}</a> : l.client} · {l.reports} report{l.reports === 1 ? "" : "s"} · LDA.gov
      </div>
    </div>
  );
}
