import { StandardFontEmbedder, StandardFonts } from 'pdf-lib';
import { CellStyle, TextBoxData, FontFamilyKind, LineEdit } from '../types';

// Text boxes are laid out the same way on screen and in the downloaded PDF, so their line breaks match:
// lines are measured with the PDF's own Helvetica widths, and the screen shows them in Helvetica/Arial
// (Arial has the same character widths).

export const TEXT_BOX_FONT_SIZE = 12; // PDF points, when not set
export const TEXT_BOX_MIN_FONT_SIZE = 6;
export const TEXT_BOX_MAX_FONT_SIZE = 28;
export const TEXT_BOX_FONT_SIZE_STEP = 1;
export const TEXT_BOX_DEFAULT_WIDTH = 220;
export const TEXT_BOX_MIN_WIDTH = 20;
export const TEXT_BOX_PADDING = 2; // PDF points between the box edge and its text
export const TEXT_BOX_LINE_HEIGHT = 1.2; // times the text size
// Where a line's baseline sits below the line's top, times the text size: where the browser puts
// Arial/Helvetica in a 1.2 line box ((1.2 - 0.905 - 0.212) / 2 + 0.905)
export const TEXT_BOX_BASELINE = 0.947;
export const TEXT_BOX_SCREEN_FONT = 'Helvetica, Arial, sans-serif';

// Replaced lines use the built-in family closest to the PDF's own text. On screen each shows in a font
// with the same character widths (Arial, Times New Roman, Courier New).
export const SCREEN_FONTS: Record<FontFamilyKind, string> = {
  sans: TEXT_BOX_SCREEN_FONT,
  serif: '"Times New Roman", Times, serif',
  mono: '"Courier New", Courier, monospace'
};
// Baseline below the top of a 1.2 line box, times the text size, for each screen font (as TEXT_BOX_BASELINE)
export const SCREEN_BASELINES: Record<FontFamilyKind, number> = { sans: TEXT_BOX_BASELINE, serif: 0.938, mono: 0.867 };
// A replaced line longer than the old one is made smaller to fit, but not below this share of its size
export const LINE_MIN_SHRINK = 0.7;

export const fontSizeOf = (style: CellStyle) => style.fontSize ?? TEXT_BOX_FONT_SIZE;

/** The built-in PDF font for a style and family (Helvetica unless told otherwise), bold and/or italic */
export const standardFontFor = (style: CellStyle, family: FontFamilyKind = 'sans'): StandardFonts => {
  const bold = !!style.bold;
  const italic = !!style.italic;
  if (family === 'serif') {
    if (bold && italic) return StandardFonts.TimesRomanBoldItalic;
    if (bold) return StandardFonts.TimesRomanBold;
    if (italic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (family === 'mono') {
    if (bold && italic) return StandardFonts.CourierBoldOblique;
    if (bold) return StandardFonts.CourierBold;
    if (italic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (bold && italic) return StandardFonts.HelveticaBoldOblique;
  if (bold) return StandardFonts.HelveticaBold;
  if (italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
};

const metrics = new Map<StandardFonts, StandardFontEmbedder>();
const metricsFor = (style: CellStyle, family: FontFamilyKind = 'sans') => {
  const name = standardFontFor(style, family);
  let font = metrics.get(name);
  if (!font) {
    // StandardFonts and the embedder's own font-name type hold the same names
    font = StandardFontEmbedder.for(name as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
    metrics.set(name, font);
  }
  return font;
};

// Helvetica, Times and Courier all share one character set (WinAnsi), so any of them can answer this
const canDraw = (char: string) => metricsFor({}).encoding.canEncodeUnicodeCodePoint(char.codePointAt(0)!);

/** Characters the built-in PDF fonts can't draw (emoji, Chinese, Arabic, some symbols), each listed once */
export const unsupportedCharacters = (text: string): string[] => {
  const found = new Set<string>();
  for (const char of text.replace(/[\r\n\t]/g, '')) {
    if (!canDraw(char)) found.add(char);
  }
  return [...found];
};

/** Text the built-in PDF fonts can draw: tabs become spaces, characters they can't draw become "?" */
export const toDrawableText = (text: string): string =>
  [...text.replace(/\r/g, '').replace(/\t/g, '    ')].map(char => (char === '\n' || canDraw(char) ? char : '?')).join('');

export const textWidth = (text: string, style: CellStyle, family: FontFamilyKind = 'sans'): number =>
  metricsFor(style, family).widthOfTextAtSize(toDrawableText(text), fontSizeOf(style));

/** Text size for a replaced line: its old size, made smaller (down to LINE_MIN_SHRINK) when the new text is wider */
export const fittedLineSize = (edit: LineEdit): number => {
  const width = textWidth(edit.text, { bold: edit.bold, italic: edit.italic, fontSize: edit.fontSize }, edit.family);
  if (width <= edit.textWidth || width === 0) return edit.fontSize;
  return Math.max(edit.fontSize * LINE_MIN_SHRINK, (edit.fontSize * edit.textWidth) / width);
};

/**
 * Splits text into the lines it shows as in a box `maxWidth` points wide (padding already taken off):
 * at line breaks, between words, and inside a word that is wider than the whole box.
 */
export const wrapTextLines = (text: string, maxWidth: number, style: CellStyle): string[] => {
  const fits = (line: string) => textWidth(line, style) <= maxWidth;
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r/g, '').split('\n')) {
    let line = '';
    for (const token of paragraph.split(/(\s+)/)) {
      if (!token) continue;
      const candidate = line + token;
      // Spaces never start a new line on their own; they are dropped at the end of a wrapped line
      if (/^\s+$/.test(token) || fits(candidate.trimEnd())) {
        line = candidate;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = token;
      // A word wider than the whole box is split over several lines
      while (!fits(line) && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && !fits(line.slice(0, cut))) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
};

/** A text box's lines and size, in PDF points */
export const layoutTextBox = (box: TextBoxData) => {
  const fontSize = fontSizeOf(box.style);
  const innerWidth = Math.max(1, box.width - 2 * TEXT_BOX_PADDING);
  const lines = wrapTextLines(box.text, innerWidth, box.style);
  const lineHeight = fontSize * TEXT_BOX_LINE_HEIGHT;
  return { lines, fontSize, lineHeight, innerWidth, height: lines.length * lineHeight + 2 * TEXT_BOX_PADDING };
};
