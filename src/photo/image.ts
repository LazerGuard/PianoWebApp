// Image clean-up before sending a page to Claude: orientation, crop, grayscale + contrast, resize, JPEG.

/** Claude 4.7+ models (high-resolution vision): images over these limits get downscaled server-side. */
export const MAX_LONG_EDGE = 2576;
export const MAX_VISUAL_TOKENS = 4784;

const fits = (w: number, h: number, maxEdge: number, maxTokens: number) =>
  Math.ceil(w / 28) * 28 <= maxEdge && Math.ceil(h / 28) * 28 <= maxEdge && Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens;

/** Round half to even, as the API does. */
function roundEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/**
 * Largest aspect-preserving size that fits both the long-edge and the visual-token limit,
 * i.e. the size Claude would resize to anyway. Sending exactly this size gives full detail
 * without paying for pixels that get thrown away.
 */
export function targetSize(width: number, height: number, maxEdge = MAX_LONG_EDGE, maxTokens = MAX_VISUAL_TOKENS): { width: number; height: number } {
  if (fits(width, height, maxEdge, maxTokens)) return { width, height };
  if (height > width) {
    const t = targetSize(height, width, maxEdge, maxTokens);
    return { width: t.height, height: t.width };
  }
  const aspect = width / height;
  let lo = 1;
  let hi = width;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, Math.max(roundEven(mid / aspect), 1), maxEdge, maxTokens)) lo = mid;
    else hi = mid;
  }
  return { width: lo, height: Math.max(roundEven(lo / aspect), 1) };
}

/** Crop rectangle in fractions (0-1) of the oriented image. */
export type CropRect = { x: number; y: number; w: number; h: number };

export function cropToPixels(crop: CropRect | undefined, width: number, height: number): { sx: number; sy: number; sw: number; sh: number } {
  if (!crop) return { sx: 0, sy: 0, sw: width, sh: height };
  const x = Math.min(Math.max(crop.x, 0), 1);
  const y = Math.min(Math.max(crop.y, 0), 1);
  const w = Math.min(Math.max(crop.w, 0.02), 1 - x);
  const h = Math.min(Math.max(crop.h, 0.02), 1 - y);
  return { sx: Math.round(x * width), sy: Math.round(y * height), sw: Math.max(1, Math.round(w * width)), sh: Math.max(1, Math.round(h * height)) };
}

/**
 * In place: RGBA -> grayscale, then a levels stretch so the paper becomes white and the ink black
 * (1st and 99th percentile of luminance mapped to 0 and 255), with a slight gamma to darken thin lines.
 */
export function grayscaleContrast(data: Uint8ClampedArray, lowPct = 0.01, highPct = 0.99): void {
  const n = data.length / 4;
  const lum = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const v = Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]);
    lum[i] = v;
    hist[v]++;
  }
  let lo = 0;
  let hi = 255;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc > 0 && acc >= n * lowPct) {
      lo = v;
      break;
    }
  }
  acc = 0;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc > 0 && acc >= n * (1 - highPct)) {
      hi = v;
      break;
    }
  }
  if (hi - lo < 16) {
    lo = Math.max(0, lo - 8);
    hi = Math.min(255, hi + 8);
  }
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    const t = Math.min(Math.max((v - lo) / (hi - lo), 0), 1);
    lut[v] = Math.round(255 * Math.pow(t, 1.3));
  }
  for (let i = 0; i < n; i++) {
    const g = lut[lum[i]];
    data[i * 4] = g;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = g;
    data[i * 4 + 3] = 255;
  }
}

export type PreparedImage = { base64: string; mediaType: 'image/jpeg'; width: number; height: number; dataUrl: string };

/** Decodes a photo with its EXIF orientation applied. */
export async function decodeOriented(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return await createImageBitmap(file);
  }
}

/** Full clean-up pipeline for one page (browser only: needs canvas). */
export async function prepareImage(file: Blob, opts: { crop?: CropRect; enhance?: boolean; quality?: number } = {}): Promise<PreparedImage> {
  const bmp = await decodeOriented(file);
  const { sx, sy, sw, sh } = cropToPixels(opts.crop, bmp.width, bmp.height);
  const { width, height } = targetSize(sw, sh);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas is not available in this browser.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, width, height);
  bmp.close?.();
  if (opts.enhance !== false) {
    const img = ctx.getImageData(0, 0, width, height);
    grayscaleContrast(img.data);
    ctx.putImageData(img, 0, 0);
  }
  const dataUrl = canvas.toDataURL('image/jpeg', opts.quality ?? 0.88);
  return { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), mediaType: 'image/jpeg', width, height, dataUrl };
}
