import { mediaApi, type MediaUploadResponse } from '@/lib/api';

export const MAX_UPLOAD_IMAGE_BYTES = 5 * 1024 * 1024;
const SKIP_COMPRESS_BYTES = 150 * 1024;
const DEFAULT_MAX_DIM = 1600;
const DEFAULT_QUALITY = 0.85;

function loadImageDimensions(blob: Blob): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
} | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) {
        URL.revokeObjectURL(url);
        resolve(null);
        return;
      }
      resolve({
        width: w,
        height: h,
        draw: (ctx, dw, dh) => ctx.drawImage(img, 0, 0, dw, dh),
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Lightly resizes/compresses large raster images to WebP (with JPEG fallback) before uploading.
 * Preserves GIF animations and small crisp PNG/JPEG/WebP diagrams when already compact.
 */
export async function compressImageForUpload(
  blob: Blob,
  opts?: { maxDim?: number; quality?: number },
): Promise<Blob> {
  const mime = (blob.type || '').toLowerCase();
  if (mime === 'image/gif') {
    if (blob.size > MAX_UPLOAD_IMAGE_BYTES) {
      throw new Error('GIF 图片超过 5MB 上限，请先压缩后再上传');
    }
    return blob;
  }

  const maxDim = opts?.maxDim ?? DEFAULT_MAX_DIM;
  const quality = opts?.quality ?? DEFAULT_QUALITY;
  const loaded = await loadImageDimensions(blob);
  if (!loaded) {
    if (blob.size > MAX_UPLOAD_IMAGE_BYTES) {
      throw new Error('图片超过 5MB 上限');
    }
    return blob;
  }

  try {
    const { width, height, draw } = loaded;
    const isAllowedRaster =
      mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp';
    if (
      isAllowedRaster &&
      blob.size <= SKIP_COMPRESS_BYTES &&
      width <= maxDim &&
      height <= maxDim
    ) {
      return blob;
    }

    const encodeAt = async (limit: number, q: number): Promise<Blob | null> => {
      const scale = Math.min(1, limit / Math.max(width, height));
      const dw = Math.max(1, Math.round(width * scale));
      const dh = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = dw;
      canvas.height = dh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      draw(ctx, dw, dh);

      let out = await canvasToBlob(canvas, 'image/webp', q);
      if (!out || out.type !== 'image/webp') {
        out = await canvasToBlob(canvas, 'image/jpeg', q);
      }
      return out;
    };

    let candidate = await encodeAt(maxDim, quality);
    if (candidate && candidate.size > MAX_UPLOAD_IMAGE_BYTES) {
      candidate = await encodeAt(1280, 0.72);
    }

    // Keep original if it is an allowed format, within 5MB, and smaller than re-encoded output
    if (
      isAllowedRaster &&
      blob.size <= MAX_UPLOAD_IMAGE_BYTES &&
      (!candidate || blob.size <= candidate.size)
    ) {
      return blob;
    }

    if (candidate && candidate.size <= MAX_UPLOAD_IMAGE_BYTES) {
      return candidate;
    }
    throw new Error('图片压缩后仍超过 5MB 上限，请裁剪或降低分辨率后重试');
  } finally {
    loaded.cleanup();
  }
}

export async function uploadMediaImage(
  blob: Blob,
  opts?: { filename?: string; expectedUserId?: string },
): Promise<MediaUploadResponse> {
  const prepared = await compressImageForUpload(blob);
  const ext =
    prepared.type === 'image/webp'
      ? 'webp'
      : prepared.type === 'image/jpeg'
        ? 'jpg'
        : prepared.type === 'image/gif'
          ? 'gif'
          : 'png';
  const name = opts?.filename || `image.${ext}`;
  return mediaApi.upload(prepared, name, opts?.expectedUserId);
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array | null> {
  try {
    if (typeof blob.arrayBuffer === 'function') {
      return new Uint8Array(await blob.arrayBuffer());
    }
  } catch {
    // try FileReader fallback below
  }
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve) => {
      try {
        const reader = new FileReader();
        reader.onload = () => {
          resolve(reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : null);
        };
        reader.onerror = () => resolve(null);
        reader.readAsArrayBuffer(blob);
      } catch {
        resolve(null);
      }
    });
  }
  return null;
}

async function computeBlobFingerprint(blob: Blob): Promise<string | null> {
  const bytes = await readBlobBytes(blob);
  if (!bytes) return null;

  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fall through to deterministic content hash below
  }

  // Deterministic full-content 128-bit hash fallback (safe even on non-HTTPS dev origins)
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  let h3 = 0x85ebca6b >>> 0;
  let h4 = 0xc2b2ae35 >>> 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (b + (i & 0xff)), 0x27d4eb2d) >>> 0;
    h3 = Math.imul((h3 << 5) - h3 + b, 0x165667b1) >>> 0;
    h4 = Math.imul(h4 ^ (b ^ ((i >>> 8) & 0xff)), 0x9e3779b1) >>> 0;
  }
  return `${bytes.length}:${h1.toString(16)}:${h2.toString(16)}:${h3.toString(16)}:${h4.toString(16)}`;
}

/**
 * Compresses, client-side deduplicates, and uploads a batch of image blobs with bounded concurrency.
 * Returns a Map from each input `id` to the uploaded `/media/u/...` URL.
 */
export async function uploadMediaBatch(
  items: Array<{ id: string; blob: Blob; filename?: string }>,
  opts?: {
    concurrency?: number;
    expectedUserId?: string;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!items.length) return result;

  // Group identical blobs by content fingerprint so duplicates upload only once
  const uniqueGroups: Array<{
    fingerprint: string;
    blob: Blob;
    filename?: string;
    ids: string[];
  }> = [];
  const byFp = new Map<string, (typeof uniqueGroups)[number]>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const prepared = await compressImageForUpload(item.blob);
    const fp = await computeBlobFingerprint(prepared);
    const key = fp ?? `unique-${i}-${item.id}`;
    const existing = fp ? byFp.get(fp) : undefined;
    if (existing) {
      existing.ids.push(item.id);
    } else {
      const group = { fingerprint: key, blob: prepared, filename: item.filename, ids: [item.id] };
      if (fp) byFp.set(fp, group);
      uniqueGroups.push(group);
    }
  }

  const total = uniqueGroups.length;
  let completed = 0;
  let nextIdx = 0;
  const concurrency = Math.max(1, Math.min(opts?.concurrency ?? 4, total));

  opts?.onProgress?.(0, total);

  const worker = async () => {
    while (nextIdx < total) {
      const cur = nextIdx;
      nextIdx += 1;
      const group = uniqueGroups[cur];
      const ext =
        group.blob.type === 'image/webp'
          ? 'webp'
          : group.blob.type === 'image/jpeg'
            ? 'jpg'
            : group.blob.type === 'image/gif'
              ? 'gif'
              : 'png';
      const uploaded = await mediaApi.upload(
        group.blob,
        group.filename || `img-${cur + 1}.${ext}`,
        opts?.expectedUserId,
      );
      for (const id of group.ids) {
        result.set(id, uploaded.url);
      }
      completed += 1;
      opts?.onProgress?.(completed, total);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return result;
}

const SVG_FORBIDDEN_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'link',
  'meta',
  'base',
  'handler',
  'listener',
  'a',
  'image',
  'feimage',
  'animate',
  'animatetransform',
  'animatemotion',
  'set',
  'discard',
  'mpath',
]);
const MAX_SVG_ELEMENTS = 2000;
const MAX_SVG_DEPTH = 32;
const MAX_SVG_USE_ELEMENTS = 20;

function sanitizeSvgCssText(rawCss: string): string {
  // Strip CSS backslash escapes, @import, legacy script expressions, and external url(...)
  return rawCss
    .replace(/\\[0-9a-fA-F]{1,6}\s?/g, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/behavior\s*:[^;"]*;?/gi, '')
    .replace(/-moz-binding\s*:[^;"]*;?/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/url\s*\(\s*(['"]?)(?!#[\w-]+)\s*[^)]*\1\s*\)/gi, 'none');
}

function parseSvgNumericAttr(raw: string | null): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^([0-9]+(?:\.[0-9]+)?)(?:px)?$/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * Strictly sanitizes an SVG markup string before client-side rasterization to PNG.
 * Removes scripts, SMIL animations, external image/use refs, event handlers, XXE/DOCTYPE,
 * foreignObject, and any external URLs (SSRF/XSS/DoS guard).
 */
export function sanitizeSvgForRaster(
  rawSvg: string,
): { svg: string; width: number; height: number } | null {
  const src = String(rawSvg ?? '').trim();
  if (!src || src.length > 512 * 1024 || !/<svg[\s>]/i.test(src)) return null;
  // Block XML entity expansion (Billion Laughs), external DTDs, and xml-stylesheet PIs
  if (/<!(?:DOCTYPE|ENTITY)\b|<\?xml-stylesheet\b/i.test(src)) return null;
  if (typeof DOMParser === 'undefined') return null;

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(src, 'image/svg+xml');
  } catch {
    return null;
  }
  if (doc.querySelector('parsererror')) return null;
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') return null;

  const sanitizeElementAttrs = (el: Element) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href' || name === 'xlink:href' || name.endsWith(':href')) {
        if (!/^#[\w-]+$/.test(val)) {
          el.removeAttribute(attr.name);
        }
        continue;
      }
      if (name === 'style') {
        const cleanedStyle = sanitizeSvgCssText(val);
        if (cleanedStyle !== val) {
          if (cleanedStyle.trim()) el.setAttribute(attr.name, cleanedStyle);
          else el.removeAttribute(attr.name);
        }
        continue;
      }
      if (
        /(?:javascript\s*:|vbscript\s*:|data\s*:|expression\s*\()/i.test(val) ||
        /url\s*\(\s*(['"]?)(?!#[\w-]+)/i.test(val)
      ) {
        el.removeAttribute(attr.name);
      }
    }
  };

  let elementCount = 0;
  let useCount = 0;
  let exceededLimits = false;

  const walk = (el: Element, depth: number, insideDefs: boolean) => {
    if (exceededLimits) return;
    if (depth > MAX_SVG_DEPTH) {
      el.remove();
      return;
    }
    for (const child of Array.from(el.children)) {
      elementCount += 1;
      if (elementCount > MAX_SVG_ELEMENTS) {
        exceededLimits = true;
        return;
      }
      const tag = child.tagName.toLowerCase();
      if (SVG_FORBIDDEN_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      if (tag === 'use') {
        useCount += 1;
        // Block nested <use> inside <defs> (Billion Laughs SVG amplification) and cap total <use>
        if (insideDefs || useCount > MAX_SVG_USE_ELEMENTS) {
          child.remove();
          continue;
        }
      }
      if (tag === 'style') {
        child.textContent = sanitizeSvgCssText(child.textContent || '');
      }
      sanitizeElementAttrs(child);
      walk(child, depth + 1, insideDefs || tag === 'defs');
    }
  };

  sanitizeElementAttrs(root);
  walk(root, 0, false);
  if (exceededLimits) return null;

  let width = parseSvgNumericAttr(root.getAttribute('width'));
  let height = parseSvgNumericAttr(root.getAttribute('height'));
  const vb = root.getAttribute('viewBox');
  if ((!width || !height) && vb) {
    const parts = vb
      .trim()
      .split(/[\s,]+/)
      .map((n) => parseFloat(n));
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      const vbW = parts[2];
      const vbH = parts[3];
      if (width && !height) {
        height = width * (vbH / vbW);
      } else if (!width && height) {
        width = height * (vbW / vbH);
      } else {
        width = vbW;
        height = vbH;
      }
    }
  }
  if (!width || !height) {
    width = 800;
    height = 500;
  }

  const maxSide = 1400;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const outW = Math.max(64, Math.round(width * scale));
  const outH = Math.max(64, Math.round(height * scale));

  if (!root.getAttribute('xmlns')) {
    root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  if (!vb) {
    root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  }
  root.setAttribute('width', String(outW));
  root.setAttribute('height', String(outH));

  let serialized = '';
  if (typeof XMLSerializer !== 'undefined') {
    serialized = new XMLSerializer().serializeToString(root);
  } else {
    serialized = root.outerHTML || '';
  }
  if (!serialized || !/<svg[\s>]/i.test(serialized)) return null;
  return { svg: serialized, width: outW, height: outH };
}

export function decodeSvgDataUrl(dataUrl: string): string | null {
  const m = String(dataUrl ?? '')
    .trim()
    .match(/^data:image\/svg\+xml((?:;[^,]*)*),(.*)$/i);
  if (!m) return null;
  const params = (m[1] || '').toLowerCase();
  const payload = m[2] || '';
  try {
    if (params.includes(';base64')) {
      const bin = atob(payload.replace(/\s+/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    }
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

/**
 * Safely rasterizes an AI-generated SVG diagram into a crisp white-background PNG Blob
 * so it can be uploaded to `/api/media/upload` (server remains strictly raster-only).
 */
export async function rasterizeSvgToPngBlob(
  rawSvg: string,
): Promise<{ blob: Blob; previewDataUrl: string } | null> {
  const clean = sanitizeSvgForRaster(rawSvg);
  if (!clean) return null;
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }

  const svgBlob = new Blob([clean.svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => resolve(null);
      el.src = url;
    });
    if (!img) return null;

    const dpr = clean.width * 2 <= 1600 && clean.height * 2 <= 1600 ? 2 : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(clean.width * dpr));
    canvas.height = Math.max(1, Math.round(clean.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const pngBlob = await canvasToBlob(canvas, 'image/png', 0.95);
    if (!pngBlob || pngBlob.size <= 0 || pngBlob.size > MAX_UPLOAD_IMAGE_BYTES) return null;
    const previewDataUrl = canvas.toDataURL('image/png');
    return { blob: pngBlob, previewDataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}
