// Moving a portfolio by QR code: the PC shows its transfer code (PIT1:…) as QR codes, the phone scans them.
// A small code fits in one QR code and is shown as itself. A larger one is cut into parts the PC shows in turn:
//   PIQ1:<id>:<i>/<n>:<piece>
// <id> ties the parts of one code together (a new export gets a new id), so parts of an older code are ignored.
// The phone collects parts in any order (it may miss one on a pass; the PC keeps cycling) and joins them.

export const PART_PREFIX = "PIQ1:";
/** Characters per QR code: small enough that a phone reads it off a screen at a glance. */
export const PART_SIZE = 450;
const MAX_PARTS = 400;                       // 180 KB of code: more than any portfolio backup

/** A short id for a code: FNV-1a over its characters, in base 36. */
export function codeId(code: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) { h ^= code.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/** The texts to show as QR codes, in order. */
export function qrParts(code: string, size = PART_SIZE): string[] {
  if (code.length <= size) return [code];
  const n = Math.ceil(code.length / size);
  if (n > MAX_PARTS) throw new Error("This portfolio is too large to move by QR code: use the transfer code instead.");
  const id = codeId(code);
  return Array.from({ length: n }, (_, i) => `${PART_PREFIX}${id}:${i + 1}/${n}:${code.slice(i * size, (i + 1) * size)}`);
}

export type Scan = { have: number; total: number; code: string | null };

/** Collects scanned texts until a whole transfer code is in. Feed it every text the camera reads. */
export class QrCollector {
  private id = "";
  private parts: (string | undefined)[] = [];
  private done: string | null = null;

  /** Returns the progress, or null when the text is not ProjectInvest's (another QR code in view). */
  add(text: string): Scan | null {
    if (this.done) return this.state();
    const t = text.trim();
    if (t.startsWith("PIT1:")) { this.done = t; return this.state(); }
    const m = /^PIQ1:([0-9a-z]{1,8}):(\d{1,3})\/(\d{1,3}):([A-Za-z0-9_:-]*)$/.exec(t);
    if (!m) return null;
    const [, id, is, ns, piece] = m;
    const i = Number(is), n = Number(ns);
    if (n < 1 || n > MAX_PARTS || i < 1 || i > n) return null;
    if (id !== this.id || n !== this.parts.length) { this.id = id; this.parts = new Array(n).fill(undefined); }   // a new code: start over
    this.parts[i - 1] = piece;
    if (this.parts.every((p) => p !== undefined)) {
      const code = this.parts.join("");
      if (codeId(code) === this.id) this.done = code;
      else { this.parts = new Array(n).fill(undefined); }                 // a misread part: collect again
    }
    return this.state();
  }

  state(): Scan {
    if (this.done) return { have: 1, total: 1, code: this.done };
    return { have: this.parts.filter((p) => p !== undefined).length, total: this.parts.length, code: null };
  }
}
