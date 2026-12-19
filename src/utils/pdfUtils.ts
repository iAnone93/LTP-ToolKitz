
import * as pdfjsLib from 'pdfjs-dist';
import {
  PDFDocument,
  rgb,
  StandardFonts,
  PDFFont,
  PDFName,
  PDFRef,
  PDFArray,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  drawObject
} from 'pdf-lib';
import { TableData, Placement, CellStyle, SignatureData, PageSlot, TextBoxData, LineEdit } from '../types';
import {
  layoutTextBox,
  fittedLineSize,
  standardFontFor,
  toDrawableText,
  textWidth,
  TEXT_BOX_PADDING,
  TEXT_BOX_BASELINE
} from './textBoxLayout';

import './pdfjsWorker';

export const readFileAsArrayBuffer = (file: File): Promise<ArrayBuffer> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to read file"));
      }
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
};

export const getPDFDocument = async (data: ArrayBuffer) => {
  // Critical: Slice the buffer to create a copy. 
  const loadingTask = pdfjsLib.getDocument({ data: data.slice(0) });
  return await loadingTask.promise;
};

export const renderPageToCanvas = async (
  pdfDoc: any,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  scale: number = 1.5
) => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale });

  canvas.height = viewport.height;
  canvas.width = viewport.width;

  const renderContext = {
    canvasContext: canvas.getContext('2d')!,
    viewport: viewport,
  };

  await page.render(renderContext).promise;
  return viewport;
};

// Helper: Convert Data URL to Uint8Array for pdf-lib
const convertDataUrlToBytes = (dataUrl: string): Uint8Array => {
  try {
    const parts = dataUrl.split(',');
    const base64 = parts.length > 1 ? parts[1] : parts[0];
    // Clean base64 string (remove newlines/spaces)
    const cleanBase64 = base64.replace(/\s/g, '');
    const binaryString = window.atob(cleanBase64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  } catch (e) {
    console.error("Error converting data URL to bytes", e);
    return new Uint8Array(0);
  }
};

// Flattening draws a page into a picture: same settings as the Redactor's flatten (~180 DPI JPEG)
const FLATTEN_RENDER_SCALE = 2.5;
const FLATTEN_MAX_CANVAS_PIXELS = 16_000_000;
const FLATTEN_JPEG_QUALITY = 0.92;

/**
 * Turns the given pages into pictures of themselves, in place: each page is drawn into an image, its own
 * drawing instructions (which hold its words) are deleted from the file, and the image takes their place.
 * The rest of the file (other pages, links, form fields, bookmarks) is kept as it is. Rotated pages are
 * left alone (replaced lines are only offered on unrotated pages). Returns the document reloaded, so
 * later drawing starts from a clean state.
 */
const flattenPagesInPlace = async (pdfDoc: PDFDocument, pageIndexes: number[]): Promise<PDFDocument> => {
  const rendered = new Map<number, { jpeg: ArrayBuffer; view: number[] }>();
  const loadingTask = pdfjsLib.getDocument({ data: (await pdfDoc.save()).slice(0), verbosity: 0 });
  const jsDoc = await loadingTask.promise;
  try {
    for (const index of pageIndexes) {
      const jsPage = await jsDoc.getPage(index + 1);
      if (jsPage.rotate % 360 !== 0) continue;
      const base = jsPage.getViewport({ scale: 1 });
      const scale = Math.min(FLATTEN_RENDER_SCALE, Math.sqrt(FLATTEN_MAX_CANVAS_PIXELS / (base.width * base.height)));
      const viewport = jsPage.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D context unavailable for page flattening');
      try {
        await jsPage.render({ canvas, canvasContext: context, viewport }).promise;
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', FLATTEN_JPEG_QUALITY));
        if (!blob) throw new Error(`Failed to encode flattened page ${index + 1}`);
        rendered.set(index, { jpeg: await blob.arrayBuffer(), view: jsPage.view });
      } finally {
        // Free the image memory right away; many pages would otherwise run out of canvas memory
        canvas.width = 0;
        canvas.height = 0;
        jsPage.cleanup();
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  const pages = pdfDoc.getPages();
  const contentRefsOf = (index: number): PDFRef[] => {
    const contents = pages[index].node.get(PDFName.of('Contents'));
    if (contents instanceof PDFRef) {
      const resolved = pdfDoc.context.lookup(contents);
      return resolved instanceof PDFArray
        ? [contents, ...resolved.asArray().filter((r): r is PDFRef => r instanceof PDFRef)]
        : [contents];
    }
    if (contents instanceof PDFArray) return contents.asArray().filter((r): r is PDFRef => r instanceof PDFRef);
    return [];
  };
  // How many pages draw with each set of instructions: one shared with a page that stays must stay too
  const users = new Map<string, number>();
  pages.forEach((_, index) => contentRefsOf(index).forEach(ref => users.set(ref.toString(), (users.get(ref.toString()) ?? 0) + 1)));

  for (const [index, { jpeg, view }] of rendered) {
    const page = pages[index];
    const image = await pdfDoc.embedJpg(jpeg);
    for (const ref of contentRefsOf(index)) {
      if (users.get(ref.toString()) === 1) pdfDoc.context.delete(ref);
    }
    // The picture fills the page's visible area, in the page's own coordinates
    const [x0, y0, x1, y1] = view;
    const name = page.node.newXObject('Flattened', image.ref);
    const stream = pdfDoc.context.contentStream([
      pushGraphicsState(),
      concatTransformationMatrix(x1 - x0, 0, 0, y1 - y0, x0, y0),
      drawObject(name),
      popGraphicsState()
    ]);
    page.node.set(PDFName.of('Contents'), pdfDoc.context.register(stream));
  }
  return PDFDocument.load(await pdfDoc.save());
};

export const insertTablesIntoPDF = async (
  originalPdfBytes: ArrayBuffer,
  tables: { data: TableData; placement: Placement }[],
  signatures: SignatureData[] = [],
  pageSlots: PageSlot[] = [],
  textBoxes: TextBoxData[] = [],
  lineEdits: LineEdit[] = [],
  options: {
    /** Pages with replaced lines become pictures, so the old words are truly gone from the file */
    flattenEditedPages?: boolean;
  } = {}
): Promise<Uint8Array> => {
  let pdfDoc = await PDFDocument.load(originalPdfBytes);

  // --- 0. Add Blank Pages ---
  // Front to back, so each blank page lands at its place in the list and every table's and
  // signature's pageIndex (counted in that list) points at the right page
  pageSlots.forEach((slot, index) => {
    if (slot.kind === 'blank') pdfDoc.insertPage(index, [slot.width, slot.height]);
  });

  // --- 0b. Replaced Lines: covers ---
  // Part of the page, so first: a box in the background colour hides each old line
  const pageOfEdit = (edit: LineEdit) =>
    pageSlots.length ? pageSlots.findIndex(s => s.kind === 'original' && s.sourceIndex === edit.sourceIndex) : edit.sourceIndex;
  const coverPages = pdfDoc.getPages();
  const editedPages = new Set<number>();
  for (const edit of lineEdits) {
    const page = coverPages[pageOfEdit(edit)];
    if (!page) continue;
    editedPages.add(pageOfEdit(edit));
    page.drawRectangle({
      x: edit.pdf.coverX,
      y: edit.pdf.coverY,
      width: edit.pdf.coverWidth,
      height: edit.pdf.coverHeight,
      color: rgb(...edit.background)
    });
  }

  // --- 0c. Flatten Edited Pages (when chosen) ---
  // Without this the old words are only covered: still in the file, and can be copied or extracted
  if (options.flattenEditedPages && editedPages.size > 0) {
    pdfDoc = await flattenPagesInPlace(pdfDoc, [...editedPages]);
  }

  // Built-in fonts for replaced lines and text boxes, each embedded once
  const embeddedFonts = new Map<string, PDFFont>();
  const standardFont = async (name: string) => {
    let font = embeddedFonts.get(name);
    if (!font) {
      font = await pdfDoc.embedFont(name);
      embeddedFonts.set(name, font);
    }
    return font;
  };

  // --- 0d. Replaced Lines: the new words, where the old ones started (real text, also on flattened pages) ---
  const editPages = pdfDoc.getPages();
  for (const edit of lineEdits) {
    const page = editPages[pageOfEdit(edit)];
    if (!page || !edit.text.trim()) continue;
    const font = await standardFont(standardFontFor({ bold: edit.bold, italic: edit.italic }, edit.family));
    page.drawText(toDrawableText(edit.text), {
      x: edit.pdf.x,
      y: edit.pdf.baseline,
      size: fittedLineSize(edit),
      font,
      color: rgb(...edit.color)
    });
  }

  // --- 1. Draw Tables ---
  // Draw tables first so signatures appear on top
  if (tables.length > 0) {
    // Embed all necessary fonts for styling
    const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const fontOblique = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
    const fontBoldOblique = await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique);

    const pages = pdfDoc.getPages();

    for (const { data: tableData, placement } of tables) {
      const page = pages[placement.pageIndex];
      if (!page) continue;

      const defaultFontSize = 10;
      const cellPadding = 5;
      
      // Data Normalization
      const colWidths = tableData.columnWidths || tableData.headers.map(() => 100);
      const rowHeights = tableData.rowHeights || new Array(tableData.rows.length + 1).fill(30);
      const merges = tableData.merges || [];
      const styles = tableData.styles || {};

      const tableWidth = colWidths.reduce((sum, w) => sum + w, 0);
      
      const startX = placement.x;
      // Track Y position
      
      // Helper: Get X position of a specific column index
      const getColX = (index: number) => {
        let x = startX;
        for (let i = 0; i < index; i++) {
          x += colWidths[i];
        }
        return x;
      };

      // Helper: Check if a specific cell (row, col) is hidden by a merge initiated elsewhere
      const isHiddenByMerge = (r: number, c: number) => {
        return merges.some(m => 
          r >= m.row && r < m.row + m.rowSpan &&
          c >= m.col && c < m.col + m.colSpan &&
          !(r === m.row && c === m.col) // It's hidden if it's inside, but not the top-left
        );
      };

      // Helper: Get merge info if this cell is the top-left of a merge
      const getMergeStart = (r: number, c: number) => {
        return merges.find(m => m.row === r && m.col === c);
      };

      // Helper: Get content for a given coordinate (0 = header, 1+ = rows)
      const getContent = (r: number, c: number) => {
        if (r === 0) return tableData.headers[c] || '';
        return tableData.rows[r - 1]?.[c] || '';
      };

      // Helper: Get style for a given coordinate
      const getStyle = (r: number, c: number): CellStyle => {
         return styles[`${r},${c}`] || {};
      };

      // Helper: Select Font based on style
      const getFont = (style: CellStyle): PDFFont => {
         if (style.bold && style.italic) return fontBoldOblique;
         if (style.bold) return fontBold;
         if (style.italic) return fontOblique;
         return fontRegular; // Default
      };

      const totalRows = tableData.rows.length + 1; // +1 for header
      const totalCols = tableData.headers.length;

      // We iterate from top to bottom.
      // We need to track the Y position of *each row start*.
      const rowYPos: number[] = [];
      let tempY = placement.y;
      for(let i=0; i<totalRows; i++) {
        rowYPos.push(tempY);
        tempY -= rowHeights[i];
      }

      // Iterate Grid
      for (let r = 0; r < totalRows; r++) {
        for (let c = 0; c < totalCols; c++) {
          
          // Skip if covered by another cell
          if (isHiddenByMerge(r, c)) continue;

          const merge = getMergeStart(r, c);
          const rowSpan = merge ? merge.rowSpan : 1;
          const colSpan = merge ? merge.colSpan : 1;

          // Calculate Dimensions
          let cellWidth = 0;
          for (let i = 0; i < colSpan; i++) {
            cellWidth += colWidths[c + i];
          }

          let cellHeight = 0;
          for (let i = 0; i < rowSpan; i++) {
            cellHeight += rowHeights[r + i];
          }

          const cellX = getColX(c);
          const cellTopY = rowYPos[r];

          // Default Header Background
          if (r === 0 && !merge) {
             page.drawRectangle({
              x: cellX,
              y: cellTopY - cellHeight,
              width: cellWidth,
              height: cellHeight,
              color: rgb(0.95, 0.95, 0.95), // Light gray for header
            });
          }

          // The built-in fonts can't draw every character: those become "?" (the user was warned first)
          const content = toDrawableText(getContent(r, c));
          const style = getStyle(r, c);
          // Each cell can have its own text size (bigger/smaller buttons in the cell toolbar)
          const fontSize = style.fontSize ?? defaultFontSize;

          // -- Alignment and Text Drawing --
          const font = getFont(style);
          
          let finalFont = font;
          if (r === 0 && !style.bold && !style.italic) finalFont = fontBold; 

          const textWidth = finalFont.widthOfTextAtSize(content, fontSize);

          // Horizontal Align
          let textX = cellX + cellPadding;
          const align = style.align || (r === 0 ? 'center' : 'left'); 

          if (align === 'center') {
            textX = cellX + (cellWidth / 2) - (textWidth / 2);
          } else if (align === 'right') {
            textX = cellX + cellWidth - textWidth - cellPadding;
          }

          // Vertical Align
          let textY = cellTopY - rowHeights[r] + cellPadding + 2; 
          const vAlign = style.vAlign || 'middle'; 
          
          if (vAlign === 'top') {
             textY = cellTopY - fontSize - cellPadding + 2; 
          } else if (vAlign === 'middle') {
             textY = cellTopY - (cellHeight / 2) - (fontSize / 3); 
          } else if (vAlign === 'bottom') {
             textY = cellTopY - cellHeight + cellPadding + 2;
          }

          // Draw Text
          page.drawText(content, {
            x: textX,
            y: textY,
            size: fontSize,
            font: finalFont,
            color: rgb(0, 0, 0),
          });

          // Draw Underline
          if (style.underline) {
            page.drawLine({
              start: { x: textX, y: textY - Math.max(2, fontSize * 0.2) },
              end: { x: textX + textWidth, y: textY - Math.max(2, fontSize * 0.2) },
              thickness: 0.75,
              color: rgb(0, 0, 0),
            });
          }

          // Draw Border
          page.drawRectangle({
            x: cellX,
            y: cellTopY - cellHeight,
            width: cellWidth,
            height: cellHeight,
            borderColor: rgb(0, 0, 0),
            borderWidth: 1,
          });
        }
      }

      // Outer border
      const totalHeight = rowHeights.reduce((sum, h) => sum + h, 0);
      page.drawRectangle({
        x: startX,
        y: placement.y - totalHeight,
        width: tableWidth,
        height: totalHeight,
        borderColor: rgb(0, 0, 0),
        borderWidth: 1,
      });
    }
  }

  // --- 2. Draw Text Boxes (above tables, below signatures, as on screen) ---
  const textPages = pdfDoc.getPages();
  for (const box of textBoxes) {
    const page = textPages[box.pageIndex];
    if (!page || !box.text.trim()) continue;
    const font = await standardFont(standardFontFor(box.style));
    const { lines, fontSize, lineHeight, innerWidth } = layoutTextBox(box);
    const top = box.y - TEXT_BOX_PADDING;
    lines.forEach((line, i) => {
      if (!line) return;
      const text = toDrawableText(line);
      const width = textWidth(line, box.style);
      let x = box.x + TEXT_BOX_PADDING;
      if (box.style.align === 'center') x += (innerWidth - width) / 2;
      else if (box.style.align === 'right') x += innerWidth - width;
      const baseline = top - i * lineHeight - fontSize * TEXT_BOX_BASELINE;
      page.drawText(text, { x, y: baseline, size: fontSize, font, color: rgb(0, 0, 0) });
      if (box.style.underline) {
        const underlineY = baseline - Math.max(1, fontSize * 0.12);
        page.drawLine({ start: { x, y: underlineY }, end: { x: x + width, y: underlineY }, thickness: Math.max(0.5, fontSize * 0.06), color: rgb(0, 0, 0) });
      }
    });
  }

  // --- 3. Draw Signatures (Last, to be on top) ---
  for (const sig of signatures) {
    const pages = pdfDoc.getPages();
    // Safety check for page index
    if (sig.pageIndex < 0 || sig.pageIndex >= pages.length) continue;
    
    const page = pages[sig.pageIndex];
    
    try {
      // Convert Data URL to bytes to ensure compatibility with embedPng
      const imageBytes = convertDataUrlToBytes(sig.dataUrl);
      if (imageBytes.length === 0) {
        console.warn("Skipping signature: converted bytes length is 0");
        continue;
      }

      const pngImage = await pdfDoc.embedPng(imageBytes);
      const { width: imgWidth, height: imgHeight } = pngImage;

      // Calculate 'object-contain' fit
      const imgRatio = imgWidth / imgHeight;
      const boxRatio = sig.width / sig.height;
      
      let drawWidth, drawHeight;
      
      if (imgRatio > boxRatio) {
        // Image is relatively wider than the box: Fit to Width
        drawWidth = sig.width;
        drawHeight = sig.width / imgRatio;
      } else {
        // Image is relatively taller than the box: Fit to Height
        drawHeight = sig.height;
        drawWidth = sig.height * imgRatio;
      }

      // Center the image in the box
      const xOffset = (sig.width - drawWidth) / 2;
      const yOffset = (sig.height - drawHeight) / 2;

      // Use integer coordinates to prevent potential rendering issues
      page.drawImage(pngImage, {
        x: Math.floor(sig.x + xOffset),
        y: Math.floor(sig.y + yOffset),
        width: Math.floor(drawWidth),
        height: Math.floor(drawHeight),
      });
    } catch (e) {
      console.error("Failed to embed signature image", e);
    }
  }

  const pdfBytes = await pdfDoc.save();
  return pdfBytes;
};
