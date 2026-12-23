// The advisor's text, formatted: headings, lists, tables, **bold**, `code` and links. The model writes plain text, never
// HTML; a link opens only when `safeUrl` takes it, and always shows the site it goes to. Used by the three chats (PC).
import { Fragment, type ReactNode } from "react";
import { extLink, hostOf, safeUrl } from "../safe";
import "./richText.css";

export type Align = "left" | "right" | "center";
export type Block =
  | { k: "p" | "h"; text: string }
  | { k: "ul"; items: string[] }
  | { k: "ol"; items: string[]; start: number }
  | { k: "table"; head: string[]; rows: string[][]; align: Align[] }
  | { k: "hr" };

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
/** The line under a table's header (|---|:--:|---:|) as column alignments, or null when it is not one for `n` columns. */
function rule(line: string | undefined, n: number): Align[] | null {
  const c = line?.includes("-") ? cells(line) : [];
  return c.length === n && c.every((x) => /^:?-+:?$/.test(x)) ? c.map((x) => (x.endsWith(":") ? (x.startsWith(":") ? "center" : "right") : "left")) : null;
}
const item = (line: string) => /^\s*(?:[-*•]|(\d{1,3})[.)])\s+(\S.*)$/.exec(line);

/** Text -> blocks. Whatever is not clearly one of them stays a paragraph, as written. */
export function parseBlocks(text: string): Block[] {
  const lines = text.split(/\r?\n/), out: Block[] = [];
  let para: string[] = [];
  const flush = () => { const t = para.join("\n").trim(); if (t) out.push({ k: "p", text: t }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], h = /^#{1,6}\s+(\S.*)$/.exec(line), it = item(line);
    const head = line.includes("|") ? cells(line) : [], align = head.length > 1 ? rule(lines[i + 1], head.length) : null;
    if (align) {
      flush();
      const rows: string[][] = [];
      for (i++; lines[i + 1]?.includes("|"); i++) { const c = cells(lines[i + 1]); rows.push(head.map((_, j) => c[j] ?? "")); }
      out.push({ k: "table", head, rows, align });
    } else if (h) { flush(); out.push({ k: "h", text: h[1].replace(/\s+#+$/, "") }); }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flush(); out.push({ k: "hr" }); }
    else if (it) {
      flush();
      const last = out[out.length - 1], k = it[1] ? "ol" : "ul";
      if (last?.k === k) (last as { items: string[] }).items.push(it[2]);         // also after an empty line
      else out.push(it[1] ? { k: "ol", items: [it[2]], start: Number(it[1]) } : { k: "ul", items: [it[2]] });
    } else if (!para.length && /^\s+\S/.test(line) && lines[i - 1]?.trim() && ["ul", "ol"].includes(out[out.length - 1]?.k)) {
      const items = (out[out.length - 1] as { items: string[] }).items;             // an indented line goes on with its item
      items[items.length - 1] += ` ${line.trim()}`;
    } else if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return out;
}

const URL_ = String.raw`https?:\/\/(?:[^\s()<>|]|\([^\s()<>]*\))+`;
const INLINE = new RegExp(String.raw`(\*\*[^*\n]+\*\*|${"`"}[^${"`"}\n]+${"`"}|\[[^\]\n]+\]\(${URL_}\)|${URL_})`, "g");

/** One piece of a line: a link says where it goes; anything unsafe stays the text it was. */
export function parseLink(part: string): { label: string; url: string; after: string } | null {
  const m = /^\[([^\]\n]+)\]\((.+)\)$/.exec(part);
  if (m) return safeUrl(m[2]) ? { label: m[1], url: m[2], after: "" } : null;
  const url = part.replace(/[.,;:!?'"*\]]+$/, "");             // the sentence's own punctuation
  return safeUrl(url) ? { label: "", url, after: part.slice(url.length) } : null;
}

function inline(text: string, plain: (t: string) => ReactNode): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{plain(part)}</Fragment>;
    if (part.startsWith("**")) return <b key={i}>{inline(part.slice(2, -2), plain)}</b>;
    if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    const l = parseLink(part);
    if (!l) return <Fragment key={i}>{part}</Fragment>;
    const host = hostOf(l.url).replace(/^www\./, "");
    return <Fragment key={i}><a {...extLink(l.url)} title={l.url}>{l.label && l.label !== host ? <>{l.label} <small>({host})</small></> : host} ↗</a>{l.after}</Fragment>;
  });
}

/** `plain` draws the unformatted pieces (the chart session turns "#3" into a chip). */
export function RichText({ text, plain = (t) => t }: { text: string; plain?: (t: string) => ReactNode }) {
  const go = (t: string) => inline(t, plain);
  return <>{parseBlocks(text).map((b, i) => {
    switch (b.k) {
      case "h": return <div key={i} className="rt rt-h" role="heading" aria-level={3}>{go(b.text)}</div>;
      case "hr": return <hr key={i} className="rt" />;
      case "ul": return <ul key={i} className="rt">{b.items.map((x, j) => <li key={j}>{go(x)}</li>)}</ul>;
      case "ol": return <ol key={i} className="rt" start={b.start}>{b.items.map((x, j) => <li key={j}>{go(x)}</li>)}</ol>;
      case "table": return (
        <div key={i} className="rt table-wrap rt-table"><table>
          <thead><tr>{b.head.map((x, j) => <th key={j} scope="col" style={{ textAlign: b.align[j] }}>{go(x)}</th>)}</tr></thead>
          <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((x, n) => <td key={n} style={{ textAlign: b.align[n] }}>{go(x)}</td>)}</tr>)}</tbody>
        </table></div>);
      default: return <div key={i} className="rt">{go(b.text)}</div>;
    }
  })}</>;
}
