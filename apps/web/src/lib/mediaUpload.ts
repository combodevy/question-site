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
    let url: string;
    try {
      url = URL.createObjectURL(blob);
    } catch {
      resolve(null);
      return;
    }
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
const MAX_RAW_INPUT_IMAGE_BYTES = 25 * 1024 * 1024;

export async function compressImageForUpload(
  blob: Blob,
  opts?: { maxDim?: number; quality?: number },
): Promise<Blob> {
  const mime = (blob.type || '').toLowerCase();
  if (mime === 'image/svg+xml' || mime.includes('svg')) {
    throw new Error('不支持直接上传 SVG 矢量图，请先光栅化为 PNG 后上传');
  }
  if (blob.size > MAX_RAW_INPUT_IMAGE_BYTES) {
    throw new Error('原始图片超过 25MB 上限，请先压缩后再上传');
  }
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

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_ALLOWED_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'marker',
  'title',
  'desc',
]);
const SVG_ALLOWED_ATTRS = new Set([
  'id',
  'xmlns',
  'viewbox',
  'width',
  'height',
  'preserveaspectratio',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'dx',
  'dy',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'fx',
  'fy',
  'clippathunits',
  'maskunits',
  'markerwidth',
  'markerheight',
  'refx',
  'refy',
  'orient',
  'markerunits',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'color',
  'transform',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'letter-spacing',
  'word-spacing',
  'text-decoration',
  'paint-order',
  'vector-effect',
  'clip-path',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
  'clip-rule',
  'display',
  'visibility',
  'shape-rendering',
]);
const SVG_URL_REF_ATTRS = new Set([
  'fill',
  'stroke',
  'clip-path',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
]);
const MAX_SVG_ELEMENTS = 2000;
const MAX_SVG_DEPTH = 32;

function getProtoProp<T>(proto: object | undefined, key: string, target: unknown, fallback: T): T {
  try {
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, key) : undefined;
    if (desc?.get) return desc.get.call(target) as T;
  } catch {
    // ignore
  }
  return fallback;
}

function parseSvgNumericAttr(raw: string | null): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^([0-9]+(?:\.[0-9]+)?)(?:px)?$/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * Strictly sanitizes an SVG markup string via a static element + attribute allowlist before
 * client-side rasterization to PNG. Drops non-SVG namespaces, prefixed tags, `<use>`, `<style>`,
 * scripts, SMIL animations, foreignObject, event handlers, and all external URLs.
 */
export function sanitizeSvgForRaster(
  rawSvg: string,
): { svg: string; width: number; height: number } | null {
  const src = String(rawSvg ?? '').trim();
  if (!src || src.length > 512 * 1024 || !/<svg[\s>]/i.test(src)) return null;
  // Block XML entity expansion (Billion Laughs), external DTDs, and processing instructions
  if (/<!(?:DOCTYPE|ENTITY)\b|<\?(?!xml\s+version\b)/i.test(src)) return null;
  if (typeof DOMParser === 'undefined') return null;

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(src, 'image/svg+xml');
  } catch {
    return null;
  }
  if (doc.querySelector('parsererror')) return null;
  const root = doc.documentElement;
  if (!root) return null;

  const elemProto = typeof Element !== 'undefined' ? Element.prototype : undefined;
  const nodeProto = typeof Node !== 'undefined' ? Node.prototype : undefined;

  const getLocalName = (el: Element): string =>
    String(getProtoProp(elemProto, 'localName', el, el.localName || el.tagName)).toLowerCase();
  const getNamespaceUri = (el: Element): string | null =>
    getProtoProp<string | null>(elemProto, 'namespaceURI', el, el.namespaceURI);
  const getPrefix = (el: Element): string | null =>
    getProtoProp<string | null>(elemProto, 'prefix', el, el.prefix);
  const getAttributes = (el: Element): Attr[] => {
    const map = getProtoProp<NamedNodeMap | null>(elemProto, 'attributes', el, el.attributes);
    return map ? Array.from(map) : [];
  };
  const getChildNodes = (node: Node): Node[] => {
    const list = getProtoProp<NodeList | null>(nodeProto, 'childNodes', node, node.childNodes);
    return list ? Array.from(list) : [];
  };

  if (getLocalName(root) !== 'svg' || getPrefix(root) !== null) return null;
  const rootNs = getNamespaceUri(root);
  if (rootNs && rootNs !== SVG_NS) return null;

  const sanitizeElementAttrs = (el: Element, isRoot: boolean) => {
    for (const attr of getAttributes(el)) {
      const rawName = attr.name;
      const lower = rawName.toLowerCase();
      const val = attr.value.trim();

      if (lower === 'xmlns') {
        if (!isRoot || val !== SVG_NS) {
          Element.prototype.removeAttribute.call(el, rawName);
        }
        continue;
      }
      if (lower.includes(':') || !SVG_ALLOWED_ATTRS.has(lower)) {
        Element.prototype.removeAttribute.call(el, rawName);
        continue;
      }
      if (val.length > 16_384 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(val)) {
        Element.prototype.removeAttribute.call(el, rawName);
        continue;
      }
      if (/(?:javascript\s*:|vbscript\s*:|data\s*:|expression\s*\()/i.test(val)) {
        Element.prototype.removeAttribute.call(el, rawName);
        continue;
      }
      if (/url\s*\(/i.test(val)) {
        if (!SVG_URL_REF_ATTRS.has(lower) || !/^url\(\s*#[\w-]+\s*\)$/i.test(val)) {
          Element.prototype.removeAttribute.call(el, rawName);
        }
      }
    }
  };

  let elementCount = 0;
  let exceededLimits = false;

  const walk = (el: Element, depth: number) => {
    if (exceededLimits) return;
    if (depth > MAX_SVG_DEPTH) {
      el.remove();
      return;
    }
    for (const node of getChildNodes(el)) {
      const nodeType = getProtoProp<number>(nodeProto, 'nodeType', node, node.nodeType);
      if (nodeType === 3) continue; // Text node
      if (nodeType !== 1) {
        // Remove comments, CDATA, processing instructions, etc.
        if (node.parentNode) Node.prototype.removeChild.call(node.parentNode, node);
        continue;
      }
      const child = node as Element;
      elementCount += 1;
      if (elementCount > MAX_SVG_ELEMENTS) {
        exceededLimits = true;
        return;
      }
      const tag = getLocalName(child);
      const ns = getNamespaceUri(child);
      const prefix = getPrefix(child);
      if (
        prefix !== null ||
        (ns && ns !== SVG_NS) ||
        tag === 'svg' ||
        !SVG_ALLOWED_TAGS.has(tag)
      ) {
        child.remove();
        continue;
      }
      sanitizeElementAttrs(child, false);
      walk(child, depth + 1);
    }
  };

  sanitizeElementAttrs(root, true);
  walk(root, 0);
  if (exceededLimits) return null;

  let width = parseSvgNumericAttr(Element.prototype.getAttribute.call(root, 'width'));
  let height = parseSvgNumericAttr(Element.prototype.getAttribute.call(root, 'height'));
  const vb = Element.prototype.getAttribute.call(root, 'viewBox');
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

  if (!Element.prototype.getAttribute.call(root, 'xmlns')) {
    Element.prototype.setAttribute.call(root, 'xmlns', SVG_NS);
  }
  if (!vb) {
    Element.prototype.setAttribute.call(root, 'viewBox', `0 0 ${width} ${height}`);
  }
  Element.prototype.setAttribute.call(root, 'width', String(outW));
  Element.prototype.setAttribute.call(root, 'height', String(outH));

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
  const s = String(dataUrl ?? '').trim();
  if (!/^data:image\/svg\+xml/i.test(s)) return null;
  const commaIdx = s.indexOf(',');
  if (commaIdx < 0) return null;
  const params = s.slice('data:image/svg+xml'.length, commaIdx).toLowerCase();
  if (params && !params.startsWith(';')) return null;
  const payload = s.slice(commaIdx + 1);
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
