// Pixel helpers for PDF Compression: reading PNG-style (lossless) PDF images into plain 8-bit
// samples, scaling them down, and writing them back with PNG row filters. Pure code with no
// browser APIs, so it runs the same in the worker and in tests.

export interface PredictorParams {
  /** 1 = none, 2 = TIFF, 10–15 = PNG row filters */
  predictor: number;
  colors: number;
  bitsPerComponent: number;
  columns: number;
}

/** Undoes a TIFF or PNG predictor. Returns null when the data does not fit the parameters. */
export const undoPredictor = (data: Uint8Array, p: PredictorParams): Uint8Array | null => {
  if (p.predictor <= 1) return data;
  const rowBytes = Math.ceil((p.colors * p.bitsPerComponent * p.columns) / 8);

  if (p.predictor === 2) {
    // TIFF: each sample adds the one to its left (only the common 8-bit case)
    if (p.bitsPerComponent !== 8) return null;
    const out = data.slice();
    for (let row = 0; row + rowBytes <= out.length; row += rowBytes) {
      for (let i = p.colors; i < rowBytes; i++) out[row + i] = (out[row + i] + out[row + i - p.colors]) & 0xff;
    }
    return out;
  }

  // PNG: every row starts with a filter-type byte
  const bpp = Math.max(1, Math.ceil((p.colors * p.bitsPerComponent) / 8));
  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  let prev = new Uint8Array(rowBytes);
  for (let r = 0; r < rows; r++) {
    const filter = data[r * (rowBytes + 1)];
    const src = data.subarray(r * (rowBytes + 1) + 1, (r + 1) * (rowBytes + 1));
    const cur = out.subarray(r * rowBytes, (r + 1) * rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev[i];
      const upLeft = i >= bpp ? prev[i - bpp] : 0;
      let value: number;
      switch (filter) {
        case 0: value = src[i]; break;
        case 1: value = src[i] + left; break;
        case 2: value = src[i] + up; break;
        case 3: value = src[i] + ((left + up) >> 1); break;
        case 4: {
          const pa = Math.abs(up - upLeft), pb = Math.abs(left - upLeft), pc = Math.abs(left + up - 2 * upLeft);
          value = src[i] + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default: return null;
      }
      cur[i] = value & 0xff;
    }
    prev = cur;
  }
  return out;
};

export interface Pixels {
  width: number;
  height: number;
  /** 1 = grey, 3 = colour */
  channels: 1 | 3;
  /** 8 bits per channel, rows packed with no padding */
  data: Uint8Array;
}

/**
 * Unpacks image samples (1, 2, 4 or 8 bits) into 8-bit pixels. With a palette (Indexed colour),
 * each index is looked up and the result has the palette's own channel count.
 * Returns null when the data is too short or the bit depth is not supported.
 */
export const readPixels = (
  data: Uint8Array,
  width: number,
  height: number,
  bitsPerComponent: number,
  channels: 1 | 3,
  palette?: { entries: Uint8Array; channels: 1 | 3; maxIndex: number }
): Pixels | null => {
  if (![1, 2, 4, 8].includes(bitsPerComponent)) return null;
  if (channels === 3 && bitsPerComponent !== 8 && !palette) return null;
  const rowBytes = Math.ceil((width * channels * bitsPerComponent) / 8);
  if (data.length < rowBytes * height) return null;

  if (!palette && bitsPerComponent === 8) {
    return { width, height, channels, data: data.slice(0, rowBytes * height) };
  }

  const outChannels = palette ? palette.channels : channels;
  const out = new Uint8Array(width * height * outChannels);
  const maxValue = (1 << bitsPerComponent) - 1;
  const samplesPerRow = width * channels;
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    for (let s = 0; s < samplesPerRow; s++) {
      let value: number;
      if (bitsPerComponent === 8) value = data[rowStart + s];
      else {
        const bit = s * bitsPerComponent;
        const byte = data[rowStart + (bit >> 3)];
        value = (byte >> (8 - bitsPerComponent - (bit & 7))) & maxValue;
      }
      if (palette) {
        const index = Math.min(value, palette.maxIndex);
        const o = (y * width + s) * palette.channels;
        for (let k = 0; k < palette.channels; k++) out[o + k] = palette.entries[index * palette.channels + k] ?? 0;
      } else {
        out[y * samplesPerRow + s] = bitsPerComponent === 8 ? value : Math.round((value * 255) / maxValue);
      }
    }
  }
  return { width, height, channels: outChannels, data: out };
};

/** Scales pixels down by area averaging (each new pixel is the average of the area it covers). */
export const resizeArea = (src: Pixels, newWidth: number, newHeight: number): Pixels => {
  const { width, height, channels, data } = src;
  if (newWidth >= width && newHeight >= height) return src;
  const xScale = width / newWidth;
  const yScale = height / newHeight;

  // Which source columns each new column covers, and by how much
  const spans: { start: number; weights: number[] }[] = [];
  for (let x = 0; x < newWidth; x++) {
    const x0 = x * xScale, x1 = (x + 1) * xScale;
    const start = Math.floor(x0);
    const weights: number[] = [];
    for (let sx = start; sx < Math.min(width, Math.ceil(x1)); sx++) weights.push(Math.min(sx + 1, x1) - Math.max(sx, x0));
    spans.push({ start, weights });
  }

  const out = new Uint8Array(newWidth * newHeight * channels);
  const acc = new Float64Array(newWidth * channels);
  const area = xScale * yScale;
  for (let y = 0; y < newHeight; y++) {
    acc.fill(0);
    const y0 = y * yScale, y1 = (y + 1) * yScale;
    for (let sy = Math.floor(y0); sy < Math.min(height, Math.ceil(y1)); sy++) {
      const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
      const rowStart = sy * width * channels;
      for (let x = 0; x < newWidth; x++) {
        const { start, weights } = spans[x];
        for (let i = 0; i < weights.length; i++) {
          const w = weights[i] * wy;
          const s = rowStart + (start + i) * channels;
          for (let k = 0; k < channels; k++) acc[x * channels + k] += data[s + k] * w;
        }
      }
    }
    const o = y * newWidth * channels;
    for (let i = 0; i < newWidth * channels; i++) out[o + i] = Math.min(255, Math.round(acc[i] / area));
  }
  return { width: newWidth, height: newHeight, channels, data: out };
};

/**
 * Applies PNG row filters (choosing per row the one that leaves the smallest values), ready to be
 * deflated and read back with /DecodeParms << /Predictor 15 /Colors c /BitsPerComponent 8 /Columns w >>.
 */
export const applyPngPredictor = (px: Pixels): Uint8Array => {
  const { width, height, channels, data } = px;
  const rowBytes = width * channels;
  const out = new Uint8Array(height * (rowBytes + 1));
  const candidate = new Uint8Array(rowBytes);
  const best = new Uint8Array(rowBytes);
  const zero = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    const cur = data.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? data.subarray((y - 1) * rowBytes, y * rowBytes) : zero;
    let bestFilter = 0;
    let bestScore = Infinity;
    for (let filter = 0; filter <= 4; filter++) {
      let score = 0;
      for (let i = 0; i < rowBytes; i++) {
        const left = i >= channels ? cur[i - channels] : 0;
        const up = prev[i];
        const upLeft = i >= channels ? prev[i - channels] : 0;
        let predicted: number;
        switch (filter) {
          case 0: predicted = 0; break;
          case 1: predicted = left; break;
          case 2: predicted = up; break;
          case 3: predicted = (left + up) >> 1; break;
          default: {
            const pa = Math.abs(up - upLeft), pb = Math.abs(left - upLeft), pc = Math.abs(left + up - 2 * upLeft);
            predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          }
        }
        const v = (cur[i] - predicted) & 0xff;
        candidate[i] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
        best.set(candidate);
      }
    }
    out[y * (rowBytes + 1)] = bestFilter;
    out.set(best, y * (rowBytes + 1) + 1);
  }
  return out;
};

/** Pixels as RGBA (alpha 255), for handing to a canvas. */
export const toRgba = (px: Pixels): Uint8ClampedArray => {
  const n = px.width * px.height;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    if (px.channels === 1) {
      const v = px.data[i];
      out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v;
    } else {
      out[i * 4] = px.data[i * 3]; out[i * 4 + 1] = px.data[i * 3 + 1]; out[i * 4 + 2] = px.data[i * 3 + 2];
    }
    out[i * 4 + 3] = 255;
  }
  return out;
};
