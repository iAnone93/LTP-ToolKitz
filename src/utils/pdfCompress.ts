import {
  PDFDocument,
  PDFDict,
  PDFArray,
  PDFRef,
  PDFStream,
  PDFRawStream,
  PDFName,
  PDFNumber,
  PDFBool,
  PDFObject,
  PDFString,
  PDFHexString,
  decodePDFRawStream,
} from 'pdf-lib';
import { findDrawnImageSizes } from './pdfImageUsage';
import type { DrawnSize } from './pdfImageUsage';
import { undoPredictor, readPixels, resizeArea, applyPngPredictor, toRgba } from './pdfImagePixels';
import type { Pixels } from './pdfImagePixels';

// PDF compression that runs entirely in the browser (normally inside a Web Worker):
// the file is never uploaded anywhere.
//
// Image shrinking (when settings and an image codec are given): pictures are scaled down to
// the chosen DPI at the size they are actually drawn.
//  - JPEG pictures are re-saved as JPEG at the chosen quality.
//  - PNG-style (lossless) pictures stay lossless, or become JPEG when losslessToJpeg is set.
//  - A picture's transparency mask is scaled to match.
// Only the image data is swapped, so text, links over images and everything else stay put.
//
// The clean-up step is lossless, so nothing visible changes:
//  - objects that nothing in the document points to are dropped (old revisions, orphans),
//  - streams that were stored without any compression are deflated,
//  - the file is rewritten with compressed object streams.
// Links, form fields, bookmarks and metadata are kept as they are.

export interface PdfCompressSettings {
  /** Images are scaled down to at most this many pixels per inch of their drawn size. */
  targetDpi: number;
  /** JPEG quality for re-saved images, 0–1. */
  jpegQuality: number;
  /** Also re-save PNG-style (lossless) pictures as JPEG: smaller, but small text gets softer. */
  losslessToJpeg: boolean;
}

/**
 * Re-saves a JPEG at the given pixel size and quality, keeping the colour values as they are
 * (no colour-profile conversion). Returns null when the image cannot be decoded.
 */
export type JpegResampler = (jpeg: Uint8Array, width: number, height: number, quality: number) => Promise<Uint8Array | null>;

/** Turns RGBA pixels into a JPEG at the given quality. Returns null when it fails. */
export type JpegEncoder = (rgba: Uint8ClampedArray, width: number, height: number, quality: number) => Promise<Uint8Array | null>;

/** The JPEG work that needs the browser's canvas. The worker supplies it. */
export interface ImageCodec {
  resampleJpeg: JpegResampler;
  encodeJpeg: JpegEncoder;
}

/** Why an image was left as it is. */
export type ImageSkipReason =
  | 'format' // stored in a format the browser cannot re-save (JPEG 2000, JBIG2, fax…)
  | 'color' // colour format that cannot be re-saved safely (CMYK, special decode, colour-key mask…)
  | 'small' // too small to be worth it
  | 'unreadable' // the browser could not decode it
  | 'noSaving'; // re-saving did not make it meaningfully smaller

export interface PdfCompressInfo {
  pageCount: number;
  /** The file carries a digital signature; any rewrite makes that signature invalid. */
  signed: boolean;
}

export interface PdfCompressReport {
  originalSize: number;
  /** Size of the bytes handed back (the original size when keptOriginal is true). */
  newSize: number;
  pageCount: number;
  /** Unused objects that were dropped. */
  removedObjects: number;
  /** Uncompressed streams that were deflated. */
  streamsCompressed: number;
  /** Pictures in the file (masks that belong to a picture are not counted). */
  imagesTotal: number;
  /** Pictures that were re-saved smaller. */
  imagesShrunk: number;
  /** Pictures left as they are, by reason. */
  imagesSkipped: Partial<Record<ImageSkipReason, number>>;
  /** The rewrite was not smaller, so the original bytes are handed back unchanged. */
  keptOriginal: boolean;
  signed: boolean;
}

export interface PdfCompressResult {
  bytes: Uint8Array;
  report: PdfCompressReport;
}

export type PdfCompressProgress = (stage: string, done: number, total: number) => void;

export type PdfCompressErrorCode = 'encrypted' | 'unreadable';

export class PdfCompressError extends Error {
  code: PdfCompressErrorCode;

  constructor(code: PdfCompressErrorCode, message: string) {
    super(message);
    this.name = 'PdfCompressError';
    this.code = code;
  }
}

const FILTER = PDFName.of('Filter');
const DECODE_PARMS = PDFName.of('DecodeParms');
const EXTERNAL_FILE = PDFName.of('F');
const TYPE = PDFName.of('Type');
const METADATA = PDFName.of('Metadata');
const FLATE_DECODE = PDFName.of('FlateDecode');
const SUBTYPE = PDFName.of('Subtype');
const IMAGE = PDFName.of('Image');
const DCT_DECODE = PDFName.of('DCTDecode');
const WIDTH = PDFName.of('Width');
const HEIGHT = PDFName.of('Height');
const COLOR_SPACE = PDFName.of('ColorSpace');
const BITS_PER_COMPONENT = PDFName.of('BitsPerComponent');
const IMAGE_MASK = PDFName.of('ImageMask');
const DECODE = PDFName.of('Decode');
const SMASK = PDFName.of('SMask');
const MASK = PDFName.of('Mask');
const MATTE = PDFName.of('Matte');
const DEVICE_RGB = PDFName.of('DeviceRGB');
const DEVICE_GRAY = PDFName.of('DeviceGray');
const ICC_BASED = PDFName.of('ICCBased');
const N = PDFName.of('N');

// Streams smaller than this are not worth the extra Filter entry
const MIN_STREAM_BYTES = 64;
// Images whose data is smaller than this are left alone: little to gain, and re-saving costs quality
const MIN_IMAGE_BYTES = 10 * 1024;
// A re-saved image must be at least this much smaller to replace the original
const MIN_IMAGE_SAVING = 0.05;
// Scaling by less than this is skipped (the image is only re-saved at the new quality)
const MIN_SCALE_CHANGE = 0.05;

const indexOfBytes = (haystack: Uint8Array, needle: Uint8Array): number => {
  const first = needle[0];
  const last = haystack.length - needle.length;
  outer: for (let i = 0; i <= last; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
};

// A signature dictionary always sits uncompressed in the file (its byte range is patched
// in place when signing), so a plain byte search finds it.
const BYTE_RANGE = new TextEncoder().encode('/ByteRange');
const hasDigitalSignature = (bytes: Uint8Array): boolean => indexOfBytes(bytes, BYTE_RANGE) !== -1;

const loadDocument = async (bytes: Uint8Array): Promise<PDFDocument> => {
  let doc: PDFDocument;
  try {
    // updateMetadata: false keeps the original Producer / dates untouched.
    // Encryption is checked below with isEncrypted: pdf-lib's own EncryptedPDFError
    // loses its class when compiled, so it cannot be told apart reliably in a catch.
    doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  } catch {
    throw new PdfCompressError('unreadable', 'This file could not be read as a PDF. It may be damaged.');
  }
  if (doc.isEncrypted) {
    throw new PdfCompressError(
      'encrypted',
      'This PDF is password-protected or locked, so it cannot be compressed here. Remove the protection first, then try again.'
    );
  }
  return doc;
};

/** Quick look at a file before compressing: page count and signature warning. */
export const inspectPdf = async (bytes: Uint8Array): Promise<PdfCompressInfo> => {
  const signed = hasDigitalSignature(bytes);
  const doc = await loadDocument(bytes);
  return { pageCount: doc.getPageCount(), signed };
};

/** Drops every indirect object that cannot be reached from the trailer. Returns how many went. */
const removeUnreachableObjects = (doc: PDFDocument): number => {
  const { context } = doc;
  const reachable = new Set<string>();
  const stack: PDFObject[] = [];
  const { Root, Info, Encrypt, ID } = context.trailerInfo;
  for (const entry of [Root, Info, Encrypt, ID]) {
    if (entry) stack.push(entry);
  }

  while (stack.length > 0) {
    const obj = stack.pop()!;
    if (obj instanceof PDFRef) {
      if (reachable.has(obj.tag)) continue;
      reachable.add(obj.tag);
      const target = context.lookup(obj);
      if (target) stack.push(target);
    } else if (obj instanceof PDFDict) {
      for (const value of obj.values()) stack.push(value);
    } else if (obj instanceof PDFArray) {
      for (const value of obj.asArray()) stack.push(value);
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }

  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reachable.has(ref.tag)) {
      context.delete(ref);
      removed++;
    }
  }
  return removed;
};

const deflate = async (data: Uint8Array): Promise<Uint8Array> => {
  // CompressionStream('deflate') writes the zlib format, which is exactly what FlateDecode reads
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** Deflates streams that were stored with no compression at all. Returns how many were packed. */
const deflateUncompressedStreams = async (doc: PDFDocument, onProgress?: PdfCompressProgress): Promise<number> => {
  const { context } = doc;
  const candidates: [PDFRef, PDFRawStream][] = [];
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const { dict } = obj;
    if (dict.has(FILTER) || dict.has(DECODE_PARMS) || dict.has(EXTERNAL_FILE)) continue;
    // XMP metadata is meant to stay readable without decoding
    if (dict.get(TYPE) === METADATA) continue;
    if (obj.contents.length < MIN_STREAM_BYTES) continue;
    candidates.push([ref, obj]);
  }

  let packed = 0;
  for (let i = 0; i < candidates.length; i++) {
    const [ref, stream] = candidates[i];
    onProgress?.('Packing uncompressed streams', i, candidates.length);
    const compressed = await deflate(stream.contents);
    if (compressed.length < stream.contents.length) {
      stream.dict.set(FILTER, FLATE_DECODE);
      // Length is written fresh on save from the new contents
      context.assign(ref, PDFRawStream.of(stream.dict, compressed));
      packed++;
    }
  }
  onProgress?.('Packing uncompressed streams', candidates.length, candidates.length);
  return packed;
};

interface ImageShrinkResult {
  total: number;
  shrunk: number;
  skipped: Partial<Record<ImageSkipReason, number>>;
}

// Filters whose data pdf-lib can unpack, so the pixels can be read. Anything else
// (JPEG 2000, JBIG2, fax) is left as it is.
const READABLE_FILTERS = new Set(
  ['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode'].map((n) => PDFName.of(n))
);
const PREDICTOR_FILTERS = new Set([PDFName.of('FlateDecode'), PDFName.of('LZWDecode')]);
const INDEXED = PDFName.of('Indexed');
const CAL_RGB = PDFName.of('CalRGB');
const CAL_GRAY = PDFName.of('CalGray');
const PREDICTOR = PDFName.of('Predictor');
const COLORS = PDFName.of('Colors');
const COLUMNS = PDFName.of('Columns');

/** The stream's filters in order (none = []), or undefined when they cannot be read. */
const filterList = (dict: PDFDict): PDFName[] | undefined => {
  const filter = dict.lookup(FILTER);
  if (filter === undefined) return [];
  if (filter instanceof PDFName) return [filter];
  if (filter instanceof PDFArray) {
    const names = filter.asArray().map((f) => dict.context.lookup(f));
    return names.every((n) => n instanceof PDFName) ? (names as PDFName[]) : undefined;
  }
  return undefined;
};

const numberOf = (dict: PDFDict, key: PDFName): number | undefined => {
  const value = dict.lookup(key);
  return value instanceof PDFNumber ? value.asNumber() : undefined;
};

interface ColorInfo {
  /** Channels per pixel after reading (a palette picture reads as its palette's channels). */
  channels: 1 | 3;
  /** Colour space for a lossless result (a palette picture gets its palette's base space). */
  lossless: PDFObject;
  /** Colour space for a JPEG result: the canvas always writes 3 channels, so grey becomes DeviceRGB. */
  jpeg: PDFObject;
  palette?: { entries: Uint8Array; channels: 1 | 3; maxIndex: number };
}

// Grey or RGB spaces whose values can be kept as they are. A colour profile (ICCBased) or a
// calibrated space is written back unchanged: the pixel values are never converted.
const plainColorSpace = (cs: PDFObject | undefined, dict: PDFDict): { channels: 1 | 3; space: PDFObject } | undefined => {
  if (!cs) return undefined;
  const resolved = dict.context.lookup(cs);
  if (resolved === DEVICE_RGB) return { channels: 3, space: DEVICE_RGB };
  if (resolved === DEVICE_GRAY) return { channels: 1, space: DEVICE_GRAY };
  if (resolved instanceof PDFArray && resolved.size() >= 2) {
    const family = dict.context.lookup(resolved.get(0));
    if (family === ICC_BASED) {
      const profile = dict.context.lookup(resolved.get(1));
      const n = profile instanceof PDFStream ? profile.dict.lookup(N) : undefined;
      if (n instanceof PDFNumber && n.asNumber() === 3) return { channels: 3, space: cs };
      if (n instanceof PDFNumber && n.asNumber() === 1) return { channels: 1, space: cs };
    }
    if (family === CAL_RGB) return { channels: 3, space: cs };
    if (family === CAL_GRAY) return { channels: 1, space: cs };
  }
  return undefined;
};

/** How a picture's colours are stored, or undefined when they cannot be re-saved safely (CMYK, Lab, spot colours…). */
const colorInfo = (dict: PDFDict): ColorInfo | undefined => {
  const cs = dict.get(COLOR_SPACE);
  const resolved = cs ? dict.context.lookup(cs) : undefined;
  if (resolved instanceof PDFArray && resolved.size() === 4 && dict.context.lookup(resolved.get(0)) === INDEXED) {
    // [/Indexed base maxIndex table]
    const base = plainColorSpace(resolved.get(1), dict);
    const maxIndex = dict.context.lookup(resolved.get(2));
    const table = dict.context.lookup(resolved.get(3));
    let entries: Uint8Array | undefined;
    if (table instanceof PDFString || table instanceof PDFHexString) entries = table.asBytes();
    else if (table instanceof PDFRawStream) {
      try { entries = decodePDFRawStream(table).decode(); } catch { entries = undefined; }
    }
    if (!base || !(maxIndex instanceof PDFNumber) || !entries) return undefined;
    return {
      channels: base.channels,
      lossless: base.space,
      jpeg: base.channels === 3 ? base.space : DEVICE_RGB,
      palette: { entries, channels: base.channels, maxIndex: maxIndex.asNumber() },
    };
  }
  const plain = plainColorSpace(cs, dict);
  if (!plain) return undefined;
  return { channels: plain.channels, lossless: plain.space, jpeg: plain.channels === 3 ? plain.space : DEVICE_RGB };
};

/** Reads a PNG-style picture into plain 8-bit pixels, or null when its data cannot be read. */
const readImagePixels = (
  image: PDFRawStream,
  filters: PDFName[],
  colors: Pick<ColorInfo, 'channels' | 'palette'>,
  width: number,
  height: number,
  bitsPerComponent: number
): Pixels | null => {
  const { dict } = image;
  let data: Uint8Array;
  try {
    data = filters.length ? decodePDFRawStream(image).decode() : image.contents;
  } catch {
    return null;
  }
  // The predictor belongs to the Flate or LZW step of the filter chain
  let parms = dict.lookup(DECODE_PARMS);
  if (parms instanceof PDFArray) {
    let at = -1;
    filters.forEach((f, i) => { if (PREDICTOR_FILTERS.has(f)) at = i; });
    parms = at >= 0 ? dict.context.lookup(parms.get(at)) : undefined;
  }
  if (parms instanceof PDFDict) {
    const unfiltered = undoPredictor(data, {
      predictor: numberOf(parms, PREDICTOR) ?? 1,
      colors: numberOf(parms, COLORS) ?? 1,
      bitsPerComponent: numberOf(parms, BITS_PER_COMPONENT) ?? 8,
      columns: numberOf(parms, COLUMNS) ?? 1,
    });
    if (!unfiltered) return null;
    data = unfiltered;
  }
  return readPixels(data, width, height, bitsPerComponent, colors.palette ? 1 : colors.channels, colors.palette);
};

/** Scales JPEG and PNG-style pictures down to the target DPI at their drawn size and re-saves them. */
const shrinkImages = async (
  doc: PDFDocument,
  settings: PdfCompressSettings,
  codec: ImageCodec,
  onProgress?: PdfCompressProgress
): Promise<ImageShrinkResult> => {
  const { context } = doc;
  const images: [PDFRef, PDFRawStream][] = [];
  const masks = new Set<string>();
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.get(SUBTYPE) !== IMAGE) continue;
    images.push([ref, obj]);
    for (const key of [SMASK, MASK]) {
      const mask = obj.dict.get(key);
      if (mask instanceof PDFRef) masks.add(mask.tag);
    }
  }
  // Transparency masks belong to their picture and are not pictures of their own
  const pictures = images.filter(([ref, obj]) => !masks.has(ref.tag) && obj.dict.lookup(IMAGE_MASK) !== PDFBool.True);

  const drawn = findDrawnImageSizes(doc);
  // Images whose placement could not be read may fill at most the largest page
  let largestPageSide = 0;
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    largestPageSide = Math.max(largestPageSide, width, height);
  }

  const result: ImageShrinkResult = { total: pictures.length, shrunk: 0, skipped: {} };
  const skip = (reason: ImageSkipReason) => {
    result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
  };

  const encodeLossless = async (px: Pixels) => ({
    data: await deflate(applyPngPredictor(px)),
    parms: context.obj({ Predictor: 15, Colors: px.channels, BitsPerComponent: 8, Columns: px.width }),
  });

  // A picture's soft mask (transparency) is scaled to the picture's new size. If that is not
  // possible it stays as it is, which PDF allows: the mask is stretched over the picture.
  const shrunkMasks = new Set<string>();
  const shrinkSoftMask = async (pictureDict: PDFDict, oldWidth: number, oldHeight: number, newWidth: number, newHeight: number) => {
    const ref = pictureDict.get(SMASK);
    if (!(ref instanceof PDFRef) || shrunkMasks.has(ref.tag)) return;
    const mask = context.lookup(ref);
    if (!(mask instanceof PDFRawStream)) return;
    const filters = filterList(mask.dict);
    const bpc = numberOf(mask.dict, BITS_PER_COMPONENT);
    if (
      !filters || !filters.every((f) => READABLE_FILTERS.has(f)) || !bpc ||
      numberOf(mask.dict, WIDTH) !== oldWidth || numberOf(mask.dict, HEIGHT) !== oldHeight ||
      mask.dict.has(DECODE) || mask.dict.has(MATTE)
    ) return;
    const px = readImagePixels(mask, filters, { channels: 1 }, oldWidth, oldHeight, bpc);
    if (!px) return;
    const encoded = await encodeLossless(resizeArea(px, newWidth, newHeight));
    if (encoded.data.length >= mask.contents.length) return;
    mask.dict.set(WIDTH, PDFNumber.of(newWidth));
    mask.dict.set(HEIGHT, PDFNumber.of(newHeight));
    mask.dict.set(BITS_PER_COMPONENT, PDFNumber.of(8));
    mask.dict.set(FILTER, FLATE_DECODE);
    mask.dict.set(DECODE_PARMS, encoded.parms);
    context.assign(ref, PDFRawStream.of(mask.dict, encoded.data));
    shrunkMasks.add(ref.tag);
  };

  for (let i = 0; i < pictures.length; i++) {
    onProgress?.('Shrinking images', i, pictures.length);
    const [ref, image] = pictures[i];
    const { dict } = image;

    const filters = filterList(dict);
    const isJpeg = !!filters && filters.length === 1 && filters[0] === DCT_DECODE;
    const isLossless = !!filters && filters.every((f) => READABLE_FILTERS.has(f));
    if (!filters || (!isJpeg && !isLossless)) { skip('format'); continue; }

    const width = numberOf(dict, WIDTH);
    const height = numberOf(dict, HEIGHT);
    const bpc = numberOf(dict, BITS_PER_COMPONENT);
    const colors = colorInfo(dict);
    const smask = dict.lookup(SMASK);
    if (
      !width || !height || !bpc || !colors ||
      dict.has(DECODE) ||
      dict.lookup(MASK) instanceof PDFArray || // colour-key masking needs exact colours
      (smask instanceof PDFStream && smask.dict.has(MATTE)) || // a matte mask must keep the picture's size
      (isJpeg && (bpc !== 8 || dict.has(DECODE_PARMS) || colors.palette)) ||
      (isLossless && ![1, 2, 4, 8].includes(bpc))
    ) {
      skip('color');
      continue;
    }

    if (image.contents.length < MIN_IMAGE_BYTES) { skip('small'); continue; }

    // Pixels needed: the drawn size in inches × target DPI, on whichever side needs more
    const size: DrawnSize | undefined = drawn.get(ref.tag);
    let scale = size
      ? Math.max((size.width / 72) * settings.targetDpi / width, (size.height / 72) * settings.targetDpi / height)
      : ((largestPageSide / 72) * settings.targetDpi) / Math.max(width, height);
    if (!(scale > 0) || scale > 1 - MIN_SCALE_CHANGE) scale = 1;
    const newWidth = Math.max(1, Math.round(width * scale));
    const newHeight = Math.max(1, Math.round(height * scale));

    let data: Uint8Array | null;
    let parms: PDFDict | undefined;
    let colorSpace: PDFObject;
    let filter: PDFName;
    if (isJpeg) {
      data = await codec.resampleJpeg(image.contents, newWidth, newHeight, settings.jpegQuality);
      colorSpace = colors.jpeg;
      filter = DCT_DECODE;
    } else {
      const px = readImagePixels(image, filters, colors, width, height, bpc);
      if (!px) { skip('unreadable'); continue; }
      const small = resizeArea(px, newWidth, newHeight);
      if (settings.losslessToJpeg) {
        data = await codec.encodeJpeg(toRgba(small), small.width, small.height, settings.jpegQuality);
        colorSpace = colors.jpeg;
        filter = DCT_DECODE;
      } else {
        const encoded = await encodeLossless(small);
        data = encoded.data;
        parms = encoded.parms;
        colorSpace = colors.lossless;
        filter = FLATE_DECODE;
      }
    }
    if (!data) { skip('unreadable'); continue; }
    if (data.length > image.contents.length * (1 - MIN_IMAGE_SAVING)) { skip('noSaving'); continue; }

    // Same object, new data: every page and link that uses this picture keeps pointing at it
    dict.set(WIDTH, PDFNumber.of(newWidth));
    dict.set(HEIGHT, PDFNumber.of(newHeight));
    dict.set(COLOR_SPACE, colorSpace);
    dict.set(BITS_PER_COMPONENT, PDFNumber.of(8));
    dict.set(FILTER, filter);
    if (parms) dict.set(DECODE_PARMS, parms);
    else dict.delete(DECODE_PARMS);
    context.assign(ref, PDFRawStream.of(dict, data));
    result.shrunk++;

    if (newWidth !== width || newHeight !== height) await shrinkSoftMask(dict, width, height, newWidth, newHeight);
  }
  onProgress?.('Shrinking images', pictures.length, pictures.length);
  return result;
};

export interface PdfCompressOptions {
  /** Without settings (or a codec) only the lossless clean-up runs. */
  settings?: PdfCompressSettings;
  codec?: ImageCodec;
  onProgress?: PdfCompressProgress;
}

/**
 * Compresses a PDF. Never makes it bigger: when the result would not be smaller,
 * the original bytes are handed back and report.keptOriginal is true.
 */
export const compressPdf = async (bytes: Uint8Array, options: PdfCompressOptions = {}): Promise<PdfCompressResult> => {
  const { settings, codec, onProgress } = options;
  onProgress?.('Reading the PDF', 0, 1);
  const signed = hasDigitalSignature(bytes);
  const doc = await loadDocument(bytes);
  const pageCount = doc.getPageCount();

  // Unused objects go first, so no time is spent shrinking pictures nobody sees
  onProgress?.('Removing unused objects', 0, 1);
  let removedObjects = removeUnreachableObjects(doc);

  const images: ImageShrinkResult =
    settings && codec
      ? await shrinkImages(doc, settings, codec, onProgress)
      : { total: 0, shrunk: 0, skipped: {} };

  const streamsCompressed = await deflateUncompressedStreams(doc, onProgress);

  // Replaced streams may leave indirect /Length objects behind
  removedObjects += removeUnreachableObjects(doc);

  onProgress?.('Saving', 0, 1);
  const saved = await doc.save({
    useObjectStreams: true,
    addDefaultPage: false,
    // Leave form field appearances exactly as they were drawn
    updateFieldAppearances: false,
  });
  onProgress?.('Saving', 1, 1);

  const keptOriginal = saved.length >= bytes.length;
  const out = keptOriginal ? bytes : saved;
  return {
    bytes: out,
    report: {
      originalSize: bytes.length,
      newSize: out.length,
      pageCount,
      removedObjects,
      streamsCompressed,
      imagesTotal: images.total,
      imagesShrunk: images.shrunk,
      imagesSkipped: images.skipped,
      keptOriginal,
      signed,
    },
  };
};
