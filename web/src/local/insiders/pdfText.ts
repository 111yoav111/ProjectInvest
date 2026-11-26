// PDF text on the phone, as table lines. pdf.js is loaded only when the Insiders tab first needs it,
// and reads one report at a time in its own worker so the screen stays responsive.
let lib: Promise<typeof import("pdfjs-dist")> | null = null;
let chain: Promise<unknown> = Promise.resolve();

async function pdfjs() {
  lib ??= (async () => {
    const m = await import("pdfjs-dist/legacy/build/pdf.mjs");
    // Bundled as a plain .js worker file: the Android app's local file server is sure to serve that
    // with a JavaScript type (a raw .mjs asset may not be).
    const PdfWorker = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker")).default;
    m.GlobalWorkerOptions.workerPort = new PdfWorker();
    return m as unknown as typeof import("pdfjs-dist");
  })();
  return lib;
}

type Item = { str?: string; transform?: number[] };

/** Text items of one page -> lines, in reading order. Lines follow the direction the text runs:
 *  most pages are upright; some forms (OGE 278-T) are set sideways. */
export function itemsToLines(items: Item[]): string[] {
  const its = items.filter((it) => it.str && it.str.trim() && it.transform);
  const side = its.filter((it) => Math.abs(it.transform![1]) > Math.abs(it.transform![0]));
  const rot = side.length > its.length / 2 ? Math.sign(side[0].transform![1]) : 0;
  const rows = new Map<number, { x: number; s: string }[]>();
  for (const it of its) {
    const ex = it.transform![4], ey = it.transform![5];
    const line = Math.round(rot === 0 ? ey : rot * ex), pos = rot === 0 ? ex : rot * ey;
    let key: number | undefined;
    for (const k of rows.keys()) if (Math.abs(k - line) <= 2) { key = k; break; }
    if (key === undefined) { key = line; rows.set(key, []); }
    rows.get(key)!.push({ x: pos, s: it.str! });
  }
  const order = [...rows.keys()].sort((a, b) => (rot === 0 ? b - a : a - b));
  return order.map((k) => rows.get(k)!.sort((a, b) => a.x - b.x).map((i) => i.s.trim()).join(" "));
}

/** The lines of a PDF. One document at a time (memory), released as soon as it is read. */
export function pdfLines(bytes: Uint8Array): Promise<string[]> {
  const job = chain.then(async () => {
    const m = await pdfjs();
    // (pdf.js 5.7+ never evaluates code from a PDF, so the old isEvalSupported: false switch is gone with it)
    // Text only, from PDFs off the internet: no fonts loaded into the page, no XFA forms, no image decoding.
    const task = m.getDocument({ data: bytes, verbosity: 0, disableFontFace: true, enableXfa: false,
                                 isImageDecoderSupported: false, isOffscreenCanvasSupported: false });
    const doc = await task.promise;
    try {
      const out: string[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        out.push(...itemsToLines((await page.getTextContent()).items as Item[]));
        page.cleanup();
      }
      return out;
    } finally { await task.destroy(); }
  });
  chain = job.catch(() => undefined);
  return job;
}
