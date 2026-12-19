
export interface Merge {
  row: number; // 0-based index. 0 = Header, 1+ = Body Rows
  col: number; // 0-based index
  rowSpan: number;
  colSpan: number;
}

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: 'left' | 'center' | 'right';
  vAlign?: 'top' | 'middle' | 'bottom';
  fontSize?: number; // Text size in PDF points; 10 when not set
}

export interface TableData {
  headers: string[];
  rows: string[][];
  columnWidths: number[]; // Width of each column in PDF points
  rowHeights: number[];   // Height of each row (Index 0 = Header, 1..n = Data Rows)
  merges: Merge[];
  styles?: Record<string, CellStyle>; // Key format: "row,col"
}

export interface SignatureData {
  id: string;
  dataUrl: string; // Base64 string of the PNG (processed or original)
  x: number; // PDF coordinates
  y: number; // PDF coordinates
  width: number;
  height: number;
  pageIndex: number;
}

export interface Placement {
  pageIndex: number; // 0-based index
  x: number; // PDF coordinates (points)
  y: number; // PDF coordinates (points), usually from bottom-left
  pageWidth: number;
  pageHeight: number;
}

/** A table on the document: its own content plus where it sits */
export interface PlacedTable {
  id: string;
  data: TableData;
  placement: Placement;
}

/** Free text typed onto a page; wraps within its width and grows downwards as lines are added */
export interface TextBoxData {
  id: string;
  pageIndex: number;
  x: number; // left edge, PDF points
  y: number; // top edge, PDF points from the bottom of the page
  width: number; // PDF points
  text: string; // may contain line breaks
  style: CellStyle; // bold / italic / underline / align / fontSize (vAlign is not used)
}

/** The built-in PDF font family closest to a PDF's own text: Helvetica, Times or Courier */
export type FontFamilyKind = 'sans' | 'serif' | 'mono';

/** A line of the uploaded PDF's own text, replaced: the old line is covered and the new text drawn in its place */
export interface LineEdit {
  id: string;
  sourceIndex: number; // page of the uploaded PDF, so added blank pages don't move it
  lineKey: string; // which line of that page
  original: string;
  text: string; // empty erases the line
  /** The box that hides the old line: PDF points at 100%, from the page's top-left as shown */
  cover: { left: number; top: number; width: number; height: number };
  /** Where the old text starts and its baseline, same units */
  textLeft: number;
  baselineTop: number;
  /** Width of the old text; longer new text is shrunk to fit it */
  textWidth: number;
  /** The same spots in the page's own coordinates (y from the bottom), for the download */
  pdf: { coverX: number; coverY: number; coverWidth: number; coverHeight: number; x: number; baseline: number };
  fontSize: number;
  family: FontFamilyKind;
  bold: boolean;
  italic: boolean;
  /** Bold / italic as found in the PDF, so a change of style alone also counts as a replacement */
  originalBold: boolean;
  originalItalic: boolean;
  color: [number, number, number]; // text colour, 0..1
  background: [number, number, number]; // cover colour, 0..1
}

/** One sheet of the document as shown and downloaded: a page of the uploaded PDF, or an added blank page */
export type PageSlot =
  | { kind: 'original'; sourceIndex: number } // 0-based page of the uploaded PDF
  | { kind: 'blank'; id: string; width: number; height: number }; // size in PDF points

export interface PDFPageInfo {
  pageIndex: number;
  width: number;
  height: number;
  scale: number;
  viewport: any; // PDFJS Viewport
}

export type ProcessingStatus = 'idle' | 'loading' | 'rendering' | 'processing' | 'success' | 'error';
