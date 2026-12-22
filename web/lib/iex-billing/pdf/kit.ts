// A small layout kit over pdf-lib for the ledger's documents: Noto Sans (with ₹ from its latin-ext file), text that
// aligns, wraps and fits, boxes, lines and pages with a footer. Works in Node (tests) and on the server.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';

export const A4 = { w: 595.28, h: 841.89 };
export type Weight = 400 | 600 | 700;
export type Align = 'left' | 'right' | 'center';

const hex = (h: string): RGB => rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);
/** The colours of Aayuda's statement (from the example Word file). */
export const C = {
  ink: hex('3A3A3A'), body: hex('4A4A4A'), muted: hex('8A8A8A'), faint: hex('B2B2B2'), accent: hex('EA8B5A'), accentDark: hex('C4622F'),
  head: hex('FFF1E7'), soft: hex('FFF8F3'), line: hex('F1DDD0'), rule: hex('E6E6E6'), white: rgb(1, 1, 1),
};

type Fonts = Record<Weight, PDFFont> & { ext400: PDFFont; ext700: PDFFont };
type Coverage = (cp: number) => boolean;

const FONT_DIR = () => path.join(process.cwd(), 'node_modules', '@fontsource', 'noto-sans', 'files');
let fontBytes: Promise<Record<string, Uint8Array>> | null = null;
function loadFontBytes() {
  fontBytes ??= (async () => {
    const files = { 400: 'latin-400', 600: 'latin-600', 700: 'latin-700', ext400: 'latin-ext-400', ext700: 'latin-ext-700' } as const;
    const out: Record<string, Uint8Array> = {};
    for (const [k, f] of Object.entries(files)) out[k] = await readFile(path.join(FONT_DIR(), `noto-sans-${f}-normal.woff`));
    return out;
  })();
  return fontBytes;
}

export class Doc {
  pdf!: PDFDocument;
  page!: PDFPage;
  y = 0;
  pages: PDFPage[] = [];
  private f!: Fonts;
  private covers!: Coverage;
  readonly margin = { x: 42, top: 42, bottom: 56 };
  get w() { return A4.w - this.margin.x * 2; }
  get left() { return this.margin.x; }
  get right() { return A4.w - this.margin.x; }

  static async create(title: string, author: string): Promise<Doc> {
    const d = new Doc();
    d.pdf = await PDFDocument.create();
    d.pdf.registerFontkit(fontkit);
    d.pdf.setTitle(title); d.pdf.setAuthor(author); d.pdf.setCreator('ergOS ledger'); d.pdf.setProducer('ergOS ledger');
    const b = await loadFontBytes();
    const embed = (k: string) => d.pdf.embedFont(b[k]!, { subset: true });
    d.f = { 400: await embed('400'), 600: await embed('600'), 700: await embed('700'), ext400: await embed('ext400'), ext700: await embed('ext700') };
    const main = fontkit.create(Buffer.from(b['400']!)) as unknown as { hasGlyphForCodePoint(c: number): boolean };
    d.covers = (cp) => main.hasGlyphForCodePoint(cp);
    d.addPage();
    return d;
  }

  addPage() { this.page = this.pdf.addPage([A4.w, A4.h]); this.pages.push(this.page); this.y = A4.h - this.margin.top; }
  /** Start a new page if fewer than `need` points are left above the footer. Returns true if it did. */
  room(need: number, onNew?: () => void): boolean {
    if (this.y - need >= this.margin.bottom) return false;
    this.addPage(); onNew?.(); return true;
  }

  /** Text split into runs by font: the latin file, or latin-ext for what it lacks (₹). */
  private runs(s: string, weight: Weight): [string, PDFFont][] {
    const out: [string, PDFFont][] = [];
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      const font = this.covers(cp) ? this.f[weight] : weight === 400 ? this.f.ext400 : this.f.ext700;
      const last = out[out.length - 1];
      if (last && last[1] === font) last[0] += ch; else out.push([ch, font]);
    }
    return out;
  }
  width(s: string, size: number, weight: Weight = 400): number {
    return this.runs(s, weight).reduce((a, [t, f]) => a + f.widthOfTextAtSize(t, size), 0);
  }
  text(s: string, x: number, y: number, o: { size?: number; weight?: Weight; color?: RGB; align?: Align; width?: number; page?: PDFPage } = {}) {
    const size = o.size ?? 9, weight = o.weight ?? 400, w = this.width(s, size, weight), page = o.page ?? this.page;
    let at = x;
    if (o.align === 'right') at = x + (o.width ?? 0) - w;
    else if (o.align === 'center') at = x + ((o.width ?? 0) - w) / 2;
    for (const [t, font] of this.runs(s, weight)) {
      page.drawText(t, { x: at, y, size, font, color: o.color ?? C.body });
      at += font.widthOfTextAtSize(t, size);
    }
    return w;
  }
  /** Lines of at most `width` points, broken at spaces (a word longer than the line is cut). */
  wrap(s: string, width: number, size: number, weight: Weight = 400): string[] {
    const out: string[] = [];
    for (const para of s.split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (this.width(next, size, weight) <= width) { line = next; continue; }
        if (line) out.push(line);
        let wd = word;
        while (this.width(wd, size, weight) > width && wd.length > 1) {
          let k = wd.length - 1;
          while (k > 1 && this.width(wd.slice(0, k), size, weight) > width) k--;
          out.push(wd.slice(0, k)); wd = wd.slice(k);
        }
        line = wd;
      }
      out.push(line);
    }
    return out;
  }
  /** Draw wrapped text from the top line at y; returns the height used. */
  para(s: string, x: number, y: number, width: number, o: { size?: number; weight?: Weight; color?: RGB; lead?: number; align?: Align } = {}) {
    const size = o.size ?? 9, lead = o.lead ?? size * 1.4, lines = this.wrap(s, width, size, o.weight);
    lines.forEach((l, i) => this.text(l, x, y - i * lead, { ...o, size, width }));
    return lines.length * lead;
  }
  /** The largest size (down to min) at which s fits in width. */
  fit(s: string, width: number, size: number, weight: Weight = 400, min = 6) {
    let z = size;
    while (z > min && this.width(s, z, weight) > width) z -= 0.25;
    return z;
  }
  box(x: number, yTop: number, w: number, h: number, o: { fill?: RGB; border?: RGB; borderWidth?: number } = {}) {
    this.page.drawRectangle({ x, y: yTop - h, width: w, height: h, color: o.fill, borderColor: o.border, borderWidth: o.border ? o.borderWidth ?? 0.75 : 0 });
  }
  line(x1: number, y1: number, x2: number, y2: number, color: RGB = C.rule, thickness = 0.6) {
    this.page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color, thickness });
  }
  async image(bytes: Uint8Array, kind: 'png' | 'jpg', x: number, yTop: number, maxW: number, maxH: number): Promise<{ w: number; h: number }> {
    const img = kind === 'png' ? await this.pdf.embedPng(bytes) : await this.pdf.embedJpg(bytes);
    const k = Math.min(maxW / img.width, maxH / img.height);
    const w = img.width * k, h = img.height * k;
    this.page.drawImage(img, { x, y: yTop - h, width: w, height: h });
    return { w, h };
  }
  /** Footer on every page: left text and "Page n of N". Call once, at the end. */
  footer(left: string, right?: string) {
    const n = this.pages.length;
    this.pages.forEach((p, i) => {
      p.drawLine({ start: { x: this.left, y: 38 }, end: { x: this.right, y: 38 }, color: C.rule, thickness: 0.6 });
      const size = this.fit(left, this.w - 90, 7);
      this.text(left, this.left, 26, { size, color: C.muted, page: p });
      this.text(`${right ? `${right}  ·  ` : ''}Page ${i + 1} of ${n}`, this.left, 26, { size: 7, color: C.muted, align: 'right', width: this.w, page: p });
    });
  }
  async bytes(): Promise<Uint8Array> { return this.pdf.save({ useObjectStreams: true }); }
}

/** Is this a PNG or a JPEG? Only those go into a PDF without conversion. */
export function imageKind(b: Uint8Array): 'png' | 'jpg' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  return null;
}

/**
 * The reports one after another, in the order given: the "annexures" a statement refers to by number. Pages are copied
 * as they are. A file that isn't a readable PDF stops it, naming the file.
 */
export async function mergePdfs(files: { name: string; data: Uint8Array }[], title: string, author: string): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setTitle(title); out.setAuthor(author); out.setCreator('ergOS'); out.setProducer('ergOS');
  for (const f of files) {
    let src: PDFDocument;
    try { src = await PDFDocument.load(f.data, { ignoreEncryption: true, updateMetadata: false }); } catch {
      throw new Error(`${f.name} is not a readable PDF`);
    }
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
  }
  return out.save({ useObjectStreams: true });
}
