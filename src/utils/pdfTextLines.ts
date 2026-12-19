import { FontFamilyKind } from '../types';

/** A line of a PDF page's own text, as pdf.js reads it, with what is needed to replace it */
export interface PageTextLine {
  key: string;
  text: string;
  /** Box that hides the line: PDF points at 100%, from the page's top-left as shown */
  cover: { left: number; top: number; width: number; height: number };
  textLeft: number;
  baselineTop: number;
  textWidth: number;
  /** The same spots in the page's own coordinates (y from the bottom) */
  pdf: { coverX: number; coverY: number; coverWidth: number; coverHeight: number; x: number; baseline: number };
  fontSize: number;
  family: FontFamilyKind;
  /** pdf.js font id, to find out later (once the page is drawn) whether it is bold or italic */
  fontId: string;
}

// Extra room around the letters, so the cover hides their edges too (PDF points)
const COVER_PAD = 1;

const familyOf = (fontFamily: string | undefined): FontFamilyKind =>
  fontFamily === 'serif' ? 'serif' : fontFamily === 'monospace' ? 'mono' : 'sans';

interface Piece {
  str: string;
  left: number;
  right: number;
  base: number;
  size: number;
  fontId: string;
  family: FontFamilyKind;
  ascent: number;
  descent: number;
  pdfX: number;
  pdfBase: number;
}

/**
 * The page's text as lines that can be clicked and replaced. Pieces on the same baseline that are close
 * together form one line; a wide gap (another column) starts a new one. Only straight left-to-right text
 * on pages that are not rotated is offered: the downloaded file draws in the page's own coordinates,
 * which match what is shown only on unrotated pages.
 */
export const readPageTextLines = async (page: any): Promise<PageTextLine[]> => {
  if ((((page.rotate as number) % 360) + 360) % 360 !== 0) return [];
  const [viewLeft, , , viewTop] = page.view as number[];
  const content = await page.getTextContent();

  const pieces: Piece[] = [];
  for (const item of content.items as any[]) {
    if (typeof item.str !== 'string' || !item.str.trim()) continue;
    const [a, b, c, d, e, f] = item.transform as number[];
    if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01 || a <= 0 || d <= 0) continue;
    const style = content.styles[item.fontName] || {};
    pieces.push({
      str: item.str,
      left: e - viewLeft,
      right: e - viewLeft + item.width,
      base: viewTop - f,
      size: d,
      fontId: item.fontName,
      family: familyOf(style.fontFamily),
      ascent: style.ascent > 0 && style.ascent < 1.5 ? style.ascent : 0.8,
      descent: style.descent < 0 && style.descent > -1 ? -style.descent : 0.2,
      pdfX: e,
      pdfBase: f
    });
  }
  pieces.sort((p, q) => p.base - q.base || p.left - q.left);

  const groups: Piece[][] = [];
  for (const piece of pieces) {
    const group = groups.find(g => {
      const last = g[g.length - 1];
      const size = Math.max(last.size, piece.size);
      return (
        Math.abs(last.base - piece.base) < 0.3 * Math.min(last.size, piece.size) &&
        piece.left >= last.right - 0.5 * size &&
        piece.left - last.right < 1.5 * size
      );
    });
    if (group) group.push(piece);
    else groups.push([piece]);
  }

  return groups.map(group => {
    // The longest piece decides the line's font, size and baseline
    const main = group.reduce((best, p) => (p.str.length > best.str.length ? p : best), group[0]);
    let text = '';
    group.forEach((p, i) => {
      const gap = i > 0 ? p.left - group[i - 1].right : 0;
      if (i > 0 && gap > 0.15 * main.size && !text.endsWith(' ') && !p.str.startsWith(' ')) text += ' ';
      text += p.str;
    });
    const textLeft = Math.min(...group.map(p => p.left));
    const textRight = Math.max(...group.map(p => p.right));
    const size = Math.max(...group.map(p => p.size));
    const top = main.base - main.ascent * size - COVER_PAD;
    const bottom = main.base + main.descent * size + COVER_PAD;
    const left = textLeft - COVER_PAD / 2;
    const width = textRight - textLeft + COVER_PAD;
    return {
      key: `${Math.round(textLeft * 10)}:${Math.round(main.base * 10)}`,
      text: text.trim(),
      cover: { left, top, width, height: bottom - top },
      textLeft,
      baselineTop: main.base,
      textWidth: textRight - textLeft,
      pdf: {
        coverX: left + viewLeft,
        coverY: viewTop - bottom,
        coverWidth: width,
        coverHeight: bottom - top,
        x: Math.min(...group.map(p => p.pdfX)),
        baseline: main.pdfBase
      },
      fontSize: main.size,
      family: main.family,
      fontId: main.fontId
    };
  });
};
