// An obligation report's pages as printed lines, for parseObligationAmounts. No server-only import, so
// scripts/obligation-amounts.ts can use it too.
import type { getDocumentProxy } from 'unpdf';

type PdfDoc = Awaited<ReturnType<typeof getDocumentProxy>>;

/**
 * Text items grouped by their baseline (3 pt bands), top to bottom, left to right, two spaces apart: the label and
 * its amount come out on one line ("> CTU Transmission Charges  -1,360.73"), which pdf.js's reading order doesn't give.
 */
export async function obligationLines(pdf: PdfDoc, maxPages = 2): Promise<string[]> {
  const out: string[] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, maxPages); p++) {
    const page = await pdf.getPage(p);
    const { items } = await page.getTextContent();
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const it of items) {
      if (!('str' in it) || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 3) * 3;
      const row = rows.get(y) ?? [];
      row.push({ x: it.transform[4], s: it.str.trim() });
      rows.set(y, row);
    }
    for (const y of [...rows.keys()].sort((a, b) => b - a)) out.push(rows.get(y)!.sort((a, b) => a.x - b.x).map((r) => r.s).join('  '));
  }
  return out;
}
