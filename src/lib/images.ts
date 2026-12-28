import { hashBytes } from './compat';
import type { AssetMeta } from '@/state/schema';

/**
 * Image import and the asset store.
 *
 * The old tool stored one full-resolution image per row, inline, in a single
 * JSON blob — a 24MP JPEG lands around 8MB, ~11MB again once base64 encoded,
 * and localStorage's whole quota is about 5MB. That is the "dies after one
 * photo" failure. This fixes it two ways: every image is resized down to what
 * the app actually displays before it is stored, and images are content-
 * addressed by hash so re-dropping a frame you already imported — or pulling
 * one back in from a peer's delta file — costs nothing extra.
 *
 * Two sizes are kept per asset: a small thumbnail for the grid (hundreds of
 * these have to paint at once) and a larger review size for the inspector and
 * the printed sheet. Neither needs the original megapixel count.
 */

const THUMB_EDGE = 480;
const REVIEW_EDGE = 2400;
const REVIEW_QUALITY = 0.88;
const THUMB_QUALITY = 0.82;

function readAsDataUrl(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}

function readAsArrayBuffer(file: File | Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsArrayBuffer(file);
  });
}

function loadImageEl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      releaseImage(image);
      reject(new Error('Timed out decoding image'));
    }, 15_000);
    image.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Could not decode the image'));
    };
    image.src = src;
  });
}

function releaseImage(image: HTMLImageElement): void {
  try {
    image.onload = null;
    image.onerror = null;
    image.src = '';
  } catch {
    // Ignore cleanup errors in non-DOM test environments
  }
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore cleanup errors
  }
}

function loadImageBlob(blob: Blob): Promise<HTMLImageElement> {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(blob);
    return loadImageEl(objectUrl).finally(() => URL.revokeObjectURL(objectUrl));
  }
  return readAsDataUrl(blob).then(loadImageEl);
}

function resize(image: CanvasImageSource, srcWidth: number, srcHeight: number, maxEdge: number, quality: number, keepAlpha: boolean): { dataUrl: string; canvas: HTMLCanvasElement } {
  const longest = Math.max(srcWidth, srcHeight);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: '', canvas };
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, width, height);
  const dataUrl = keepAlpha ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, canvas };
}

function generateSizes(image: HTMLImageElement, keepAlpha: boolean): { reviewUrl: string; thumbUrl: string } {
  const w = image.naturalWidth;
  const h = image.naturalHeight;
  const review = resize(image, w, h, REVIEW_EDGE, REVIEW_QUALITY, keepAlpha);
  let thumbDataUrl = '';
  try {
    // Downscale thumbnail from the already-scaled review canvas when review is smaller than original,
    // saving full-resolution pixel sampling on large camera files.
    const thumbSource = review.canvas.width > 0 ? review.canvas : image;
    const thumbW = review.canvas.width > 0 ? review.canvas.width : w;
    const thumbH = review.canvas.height > 0 ? review.canvas.height : h;
    const thumb = resize(thumbSource, thumbW, thumbH, THUMB_EDGE, THUMB_QUALITY, keepAlpha);
    try {
      thumbDataUrl = thumb.dataUrl;
    } finally {
      releaseCanvas(thumb.canvas);
    }
  } finally {
    releaseCanvas(review.canvas);
  }
  return { reviewUrl: review.dataUrl || image.src, thumbUrl: thumbDataUrl || image.src };
}

function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  return Math.round((dataUrl.length - comma - 1) * 0.75);
}

/**
 * Import one file into an `AssetMeta`, already deduped by content hash — the
 * caller decides what to do when the hash already exists in the document
 * (nothing; the row just points at the existing entry).
 */
export async function importImageFile(
  file: File,
  existingAssets?: Record<string, AssetMeta>,
): Promise<AssetMeta> {
  const buffer = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await readAsArrayBuffer(file);
  const hash = await hashBytes(buffer);
  const existing = existingAssets?.[hash];
  if (existing && existing.thumbUrl && existing.reviewUrl) {
    return { ...existing, fileName: existing.fileName || file.name };
  }

  const image = await loadImageBlob(file);
  try {
    const keepAlpha =
      file.type === 'image/png' ||
      file.type === 'image/webp' ||
      /\.(png|webp)$/i.test(file.name);
    const { reviewUrl, thumbUrl } = generateSizes(image, keepAlpha);

    return {
      hash,
      thumbUrl,
      reviewUrl,
      width: image.naturalWidth,
      height: image.naturalHeight,
      fileName: file.name,
      bytes: dataUrlBytes(thumbUrl) + dataUrlBytes(reviewUrl),
    };
  } finally {
    releaseImage(image);
  }
}

/**
 * Inspect whether a PNG/WebP file actually contains transparent (alpha < 250) pixels.
 * Samples on a tiny 96×96 canvas (<1ms) so transparent layout overlays auto-select
 * "PNG Overlay on Top" while opaque page backgrounds default to "Photo on Top".
 */
export async function detectImageAlpha(file: File): Promise<boolean> {
  const mayHaveAlpha =
    file.type === 'image/png' ||
    file.type === 'image/webp' ||
    /\.(png|webp)$/i.test(file.name);
  if (!mayHaveAlpha) return false;
  if (typeof document === 'undefined') return false;
  let image: HTMLImageElement | null = null;
  const canvas = document.createElement('canvas');
  try {
    image = await loadImageBlob(file);
    const maxEdge = 96;
    const scale = Math.min(1, maxEdge / Math.max(1, image.naturalWidth, image.naturalHeight));
    const w = Math.max(1, Math.round(image.naturalWidth * scale));
    const h = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(image, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (image) releaseImage(image);
    releaseCanvas(canvas);
  }
}

/**
 * The same import from raw bytes already in memory — a preview downloaded
 * from Elvis. Hashing the bytes means every site that pulls the same asset
 * ends up with the same asset key.
 */
export async function importImageBytes(
  bytes: Uint8Array,
  mime: string,
  fileName: string,
  existingAssets?: Record<string, AssetMeta>,
): Promise<AssetMeta> {
  const buffer = bytes.slice().buffer as ArrayBuffer;
  const hash = await hashBytes(buffer);
  const existing = existingAssets?.[hash];
  if (existing && existing.thumbUrl && existing.reviewUrl) {
    return { ...existing, fileName: existing.fileName || fileName };
  }

  const blob = new Blob([buffer], { type: mime });
  const image = await loadImageBlob(blob);
  try {
    const keepAlpha =
      mime === 'image/png' ||
      mime === 'image/webp' ||
      /\.(png|webp)$/i.test(fileName);
    const { reviewUrl, thumbUrl } = generateSizes(image, keepAlpha);
    return {
      hash,
      thumbUrl,
      reviewUrl,
      width: image.naturalWidth,
      height: image.naturalHeight,
      fileName,
      bytes: dataUrlBytes(thumbUrl) + dataUrlBytes(reviewUrl),
    };
  } finally {
    releaseImage(image);
  }
}

/**
 * The same import, starting from a data URL already in memory — used by the
 * legacy-file migration, which has the old tool's raw embedded image but no
 * `File` object to read it from.
 */
export async function importImageDataUrl(dataUrl: string, fileName: string): Promise<AssetMeta> {
  const comma = dataUrl.indexOf(',');
  const mimeMatch = /data:([^;]+);/.exec(dataUrl);
  const mime = mimeMatch?.[1] ?? 'image/jpeg';
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const hash = await hashBytes(bytes.buffer);
  const image = await loadImageEl(dataUrl);
  try {
    const keepAlpha = mime === 'image/png' || mime === 'image/webp';
    const { reviewUrl, thumbUrl } = generateSizes(image, keepAlpha);

    return {
      hash,
      thumbUrl,
      reviewUrl,
      width: image.naturalWidth,
      height: image.naturalHeight,
      fileName,
      bytes: dataUrlBytes(thumbUrl) + dataUrlBytes(reviewUrl),
    };
  } finally {
    releaseImage(image);
  }
}

/**
 * Extract a likely shot/camera-file number from a filename — the original
 * tool's rule, kept as-is: IMG_4821.CR3 → IMG_4821, DSC_0042 → DSC_0042,
 * 02C1234 → 02C1234, anything ending in four digits → those digits.
 */
export function extractShotNumber(fileName: string): string {
  const stem = fileName.replace(/\.[^/.]+$/, '');
  const cameraPattern = /([0-9]{2}[A-Z][0-9]{4}|[A-Z0-9]+_[0-9]{4}|img_?[0-9]{4}|[0-9]{4})$/i;
  const match = stem.match(cameraPattern);
  if (match) return match[0].toUpperCase();
  // Also catch camera shot codes followed by suffixes like "_stage", "_alt", "_retouched", "_v2".
  const embedded = stem.match(/(?:^|[^A-Z0-9])([0-9]{2}[A-Z][0-9]{4}|(?:IMG|DSC|DSCF|R5|A7|Z9)_?[0-9]{4})(?=$|[^A-Z0-9])/i);
  if (embedded) return embedded[1].toUpperCase();
  const parts = stem.split('_');
  return parts[parts.length - 1].toUpperCase();
}

/** Human-readable aspect ratio label for a badge, e.g. "3:2 Aspect". */
export function aspectLabel(width: number, height: number): string {
  const ratio = width / height;
  const table: Array<[number, string]> = [
    [1.5, '3:2'], [1.777, '16:9'], [1.25, '5:4'], [1.333, '4:3'],
    [1.0, '1:1'], [0.8, '4:5'], [0.666, '2:3'],
  ];
  for (const [target, label] of table) {
    if (Math.abs(ratio - target) < 0.08) return label;
  }
  return `${width}×${height}`;
}
