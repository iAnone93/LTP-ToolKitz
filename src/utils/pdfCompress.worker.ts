import { compressPdf, inspectPdf, PdfCompressError } from './pdfCompress';
import type { PdfCompressErrorCode, PdfCompressSettings, JpegResampler, JpegEncoder, ImageCodec } from './pdfCompress';

// Runs PDF compression off the main thread so the page stays responsive on large files.
//
// Request:  { id, type: 'inspect' | 'compress', bytes: ArrayBuffer, settings? }  (bytes are transferred)
// Replies:  { id, type: 'progress', stage, done, total }
//           { id, type: 'result', info }                       for inspect
//           { id, type: 'result', report, bytes: ArrayBuffer }  for compress (bytes transferred)
//           { id, type: 'error', code, message }

export interface PdfCompressWorkerRequest {
  id: number;
  type: 'inspect' | 'compress';
  bytes: ArrayBuffer;
  /** For compress: image settings. Without them only the lossless clean-up runs. */
  settings?: PdfCompressSettings;
}

// Decodes with the browser's own JPEG decoder, scales with its high-quality resampler and
// re-encodes on an OffscreenCanvas. colorSpaceConversion 'none' keeps the pixel values exactly
// as stored, so the colour space written in the PDF still describes them correctly.
const resampleJpeg: JpegResampler = async (jpeg, width, height, quality) => {
  try {
    const bitmap = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }), {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'high',
    });
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
};

// Pixels that were already read and scaled (PNG-style pictures) go straight onto the canvas
const encodeJpeg: JpegEncoder = async (rgba, width, height, quality) => {
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
};

const codec: ImageCodec = { resampleJpeg, encodeJpeg };

// The DOM typings describe window.postMessage; inside a worker it takes (message, transfer)
const workerScope = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((event: MessageEvent<PdfCompressWorkerRequest>) => void) | null;
};

// Hands back a buffer that holds exactly these bytes, so it can be transferred whole
const exactBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer);

workerScope.onmessage = async (event) => {
  const { id, type, bytes, settings } = event.data;
  try {
    if (type === 'inspect') {
      const info = await inspectPdf(new Uint8Array(bytes));
      workerScope.postMessage({ id, type: 'result', info });
      return;
    }

    const result = await compressPdf(new Uint8Array(bytes), {
      settings,
      codec,
      onProgress: (stage, done, total) => {
        workerScope.postMessage({ id, type: 'progress', stage, done, total });
      },
    });
    const out = exactBuffer(result.bytes);
    workerScope.postMessage({ id, type: 'result', report: result.report, bytes: out }, [out]);
  } catch (err) {
    const code: PdfCompressErrorCode = err instanceof PdfCompressError ? err.code : 'unreadable';
    const message =
      err instanceof PdfCompressError ? err.message : 'Something went wrong while compressing this PDF.';
    workerScope.postMessage({ id, type: 'error', code, message });
  }
};
