import { PDFDocument, PDFDict, PDFArray, PDFRef, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

// Finds how large each image is actually drawn, by reading the pages' drawing instructions
// (content streams). Only the q / Q / cm / Do operators matter here: they place images and
// form groups on the page. Everything else is skipped over.
//
// Result: for each image object (keyed by its reference tag, e.g. "12 0 R"), the largest
// width and height it is drawn at anywhere in the document, in points (1/72 inch).
// Images not found here (used only in annotations, patterns, or on a page that could not be
// read) are simply missing from the map; the caller falls back to the page size for those.

export interface DrawnSize {
  width: number;
  height: number;
}

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const MAX_FORM_DEPTH = 12;

const SUBTYPE = PDFName.of('Subtype');
const IMAGE = PDFName.of('Image');
const FORM = PDFName.of('Form');
const XOBJECT = PDFName.of('XObject');
const RESOURCES = PDFName.of('Resources');
const MATRIX = PDFName.of('Matrix');
const CONTENTS = PDFName.of('Contents');

// m × n, with matrices in the PDF [a b c d e f] form
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

const isWhite = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
const isDelimiter = (c: number) =>
  c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

type Token = { kind: 'number'; value: number } | { kind: 'name'; value: string } | { kind: 'op'; value: string } | { kind: 'other' };

// Splits a content stream into tokens. Strings, hex strings, dictionaries, arrays and inline
// image data are passed over as 'other' so their bytes are never mistaken for operators.
function* tokenize(data: Uint8Array): Generator<Token> {
  const n = data.length;
  let i = 0;
  while (i < n) {
    const c = data[i];
    if (isWhite(c)) { i++; continue; }
    if (c === 0x25) { // % comment
      while (i < n && data[i] !== 0x0a && data[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x28) { // ( literal string ), may nest and escape
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        const d = data[i];
        if (d === 0x5c) i += 2;
        else { if (d === 0x28) depth++; else if (d === 0x29) depth--; i++; }
      }
      yield { kind: 'other' };
      continue;
    }
    if (c === 0x3c) {
      if (data[i + 1] === 0x3c) { i += 2; yield { kind: 'other' }; continue; } // <<
      while (i < n && data[i] !== 0x3e) i++; // <hex>
      i++;
      yield { kind: 'other' };
      continue;
    }
    if (c === 0x3e) { i += data[i + 1] === 0x3e ? 2 : 1; yield { kind: 'other' }; continue; } // >>
    if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d) { i++; yield { kind: 'other' }; continue; }
    if (c === 0x2f) { // /Name
      let j = i + 1;
      while (j < n && !isWhite(data[j]) && !isDelimiter(data[j])) j++;
      let name = '';
      for (let k = i + 1; k < j; k++) name += String.fromCharCode(data[k]);
      // #xx escapes in names
      name = name.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      yield { kind: 'name', value: name };
      i = j;
      continue;
    }
    // A regular word: a number or an operator
    let j = i;
    while (j < n && !isWhite(data[j]) && !isDelimiter(data[j])) j++;
    if (j === i) { i++; continue; } // stray delimiter
    let word = '';
    for (let k = i; k < j; k++) word += String.fromCharCode(data[k]);
    i = j;
    const num = Number(word);
    if (word !== '' && !Number.isNaN(num) && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      yield { kind: 'number', value: num };
      continue;
    }
    if (word === 'ID') {
      // Inline image data runs until whitespace + "EI" + whitespace (or end of stream)
      i++; // the single whitespace after ID
      while (i < n) {
        if (data[i] === 0x45 && data[i + 1] === 0x49 && isWhite(data[i - 1]) && (i + 2 >= n || isWhite(data[i + 2]))) {
          i += 2;
          break;
        }
        i++;
      }
      yield { kind: 'op', value: 'EI' };
      continue;
    }
    yield { kind: 'op', value: word };
  }
}

const decodeStream = (stream: PDFRawStream): Uint8Array => decodePDFRawStream(stream).decode();

/** Collects the largest drawn size of every image XObject used in page content. */
export const findDrawnImageSizes = (doc: PDFDocument): Map<string, DrawnSize> => {
  const { context } = doc;
  const sizes = new Map<string, DrawnSize>();

  const record = (ref: PDFRef, ctm: Matrix) => {
    const width = Math.hypot(ctm[0], ctm[1]);
    const height = Math.hypot(ctm[2], ctm[3]);
    if (!(width > 0) || !(height > 0)) return;
    const prev = sizes.get(ref.tag);
    if (!prev) sizes.set(ref.tag, { width, height });
    else sizes.set(ref.tag, { width: Math.max(prev.width, width), height: Math.max(prev.height, height) });
  };

  const walk = (data: Uint8Array, resources: PDFDict | undefined, start: Matrix, depth: number) => {
    const xobjects = resources?.lookupMaybe(XOBJECT, PDFDict);
    let ctm = start;
    const saved: Matrix[] = [];
    const operands: Token[] = [];
    for (const token of tokenize(data)) {
      if (token.kind !== 'op') {
        operands.push(token);
        if (operands.length > 8) operands.shift();
        continue;
      }
      switch (token.value) {
        case 'q':
          saved.push(ctm);
          break;
        case 'Q':
          ctm = saved.pop() ?? start;
          break;
        case 'cm': {
          const nums = operands.slice(-6);
          if (nums.length === 6 && nums.every((t) => t.kind === 'number')) {
            const m = nums.map((t) => (t as { value: number }).value) as Matrix;
            ctm = multiply(m, ctm);
          }
          break;
        }
        case 'Do': {
          const last = operands[operands.length - 1];
          if (last?.kind !== 'name' || !xobjects) break;
          const entry = xobjects.get(PDFName.of(last.value));
          if (!(entry instanceof PDFRef)) break;
          const xobj = context.lookup(entry);
          if (!(xobj instanceof PDFRawStream)) break;
          const subtype = xobj.dict.get(SUBTYPE);
          if (subtype === IMAGE) {
            record(entry, ctm);
          } else if (subtype === FORM && depth < MAX_FORM_DEPTH) {
            const matrixArr = xobj.dict.lookupMaybe(MATRIX, PDFArray);
            const formMatrix = matrixArr && matrixArr.size() === 6
              ? (matrixArr.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0)) as Matrix)
              : IDENTITY;
            // A form without its own resources uses the ones it was drawn from
            const formResources = xobj.dict.lookupMaybe(RESOURCES, PDFDict) ?? resources;
            try {
              walk(decodeStream(xobj), formResources, multiply(formMatrix, ctm), depth + 1);
            } catch {
              // An unreadable form group: its images fall back to the page size
            }
          }
          break;
        }
        default:
          break;
      }
      operands.length = 0;
    }
  };

  for (const page of doc.getPages()) {
    const node = page.node;
    try {
      const contents = node.get(CONTENTS);
      const lookedUp = contents ? context.lookup(contents) : undefined;
      const streams: PDFRawStream[] = [];
      if (lookedUp instanceof PDFRawStream) streams.push(lookedUp);
      else if (lookedUp instanceof PDFArray) {
        for (const item of lookedUp.asArray()) {
          const s = context.lookup(item);
          if (s instanceof PDFRawStream) streams.push(s);
        }
      }
      // A page's content may be split over several streams; they read as one
      const parts = streams.map(decodeStream);
      const total = parts.reduce((sum, p) => sum + p.length + 1, 0);
      const joined = new Uint8Array(total);
      let offset = 0;
      for (const p of parts) {
        joined.set(p, offset);
        joined[offset + p.length] = 0x0a;
        offset += p.length + 1;
      }
      walk(joined, node.Resources(), IDENTITY, 0);
    } catch {
      // A page that cannot be read: its images fall back to the page size
    }
  }

  return sizes;
};
