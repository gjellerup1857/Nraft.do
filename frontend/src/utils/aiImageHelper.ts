import { AIChatImage } from '../types';

export const AI_MAX_IMAGES_PER_MESSAGE = 4;
export const AI_MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024;
export const AI_COMPRESS_TRIGGER_BYTES = 450 * 1024;
export const AI_MAX_IMAGE_DIMENSION = 1600;
export const AI_MAX_DATA_URL_CHARS = 5 * 1024 * 1024;

export const EDITOR_MAX_RAW_IMAGE_BYTES = 20 * 1024 * 1024;
export const EDITOR_COMPRESS_TRIGGER_BYTES = 260 * 1024;
export const EDITOR_MAX_IMAGE_DIMENSION = 1920;
export const EDITOR_MAX_DATA_URL_CHARS = 4 * 1024 * 1024;

const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
]);

function normalizeMimeType(rawMime: string, fileName?: string): string {
  const lower = (rawMime || '').trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  if (lower && ALLOWED_IMAGE_MIMES.has(lower)) return lower;
  if (lower) return lower;
  const ext = (fileName || '').split('.').pop()?.toLowerCase() || '';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return '';
}

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('圖片讀取格式無效'));
      }
    };
    reader.onerror = () => reject(new Error(`無法讀取圖片「${file.name || '未命名圖片'}」`));
    reader.readAsDataURL(file);
  });
}

function maybeCompressDataUrl(
  dataUrl: string,
  mimeType: string,
  maxDimension = AI_MAX_IMAGE_DIMENSION,
  quality = 0.84
): Promise<{ dataUrl: string; mimeType: string }> {
  if (mimeType === 'image/gif' || typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve({ dataUrl, mimeType });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (nextUrl: string, nextMime: string) => {
      if (settled) return;
      settled = true;
      resolve({ dataUrl: nextUrl, mimeType: nextMime });
    };
    // 測試環境 (jsdom/happy-dom) 可能不會觸發 Image.onload，設置短暫逾時降級保留原檔 Data URL
    const fallbackTimer = setTimeout(() => finish(dataUrl, mimeType), 600);

    const img = new Image();
    img.onload = () => {
      clearTimeout(fallbackTimer);
      try {
        const { naturalWidth, naturalHeight } = img;
        if (!naturalWidth || !naturalHeight) {
          finish(dataUrl, mimeType);
          return;
        }
        const scale = Math.min(1, maxDimension / Math.max(naturalWidth, naturalHeight));
        const targetW = Math.max(1, Math.round(naturalWidth * scale));
        const targetH = Math.max(1, Math.round(naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext?.('2d');
        if (!ctx) {
          finish(dataUrl, mimeType);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);

        // PNG 優先轉 WebP 保留透明通道並大幅縮小 Retina 截圖體積；若不支援則回退 JPEG
        const targetMime = mimeType === 'image/png' || mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';
        let compressed = canvas.toDataURL(targetMime, quality);
        let finalMime = targetMime;
        if (!compressed.startsWith(`data:${targetMime}`)) {
          finalMime = 'image/jpeg';
          compressed = canvas.toDataURL(finalMime, quality);
        }
        if (compressed && compressed.length < dataUrl.length) {
          finish(compressed, finalMime);
        } else {
          finish(dataUrl, mimeType);
        }
      } catch {
        finish(dataUrl, mimeType);
      }
    };
    img.onerror = () => {
      clearTimeout(fallbackTimer);
      finish(dataUrl, mimeType);
    };
    img.src = dataUrl;
  });
}

/**
 * 將單一圖片檔（貼上截圖 / 拖放 / 本機選擇）安全轉換並壓縮為可持久化之點陣 Data URL，
 * 避免 macOS Retina 大截圖膨脹超過後端 16MB 請求上限導致存檔失敗或圖片消失
 */
export async function processEditorImageFile(
  file: File
): Promise<{ dataUrl: string; mimeType: string; fileName: string; error?: string }> {
  const fileName = (file?.name || '').trim() || `image-${Date.now()}.png`;
  if (!file) {
    return { dataUrl: '', mimeType: '', fileName, error: '圖片檔案無效' };
  }
  const mime = normalizeMimeType(file.type, fileName) || 'image/png';
  if (!ALLOWED_IMAGE_MIMES.has(mime)) {
    return { dataUrl: '', mimeType: mime, fileName, error: `不支援的圖片格式 (${mime})，請使用 PNG、JPG、WebP 或 GIF` };
  }
  if (file.size > EDITOR_MAX_RAW_IMAGE_BYTES) {
    return { dataUrl: '', mimeType: mime, fileName, error: `圖片「${fileName}」超過 20MB 上限` };
  }

  try {
    let rawDataUrl = await readFileAsDataURL(file);
    // 正規化可能含 charset 參數或未知 MIME 的 DataURL 前綴，確保符合安全點陣圖片白名單
    if (/^data:application\/octet-stream;base64,/i.test(rawDataUrl)) {
      rawDataUrl = rawDataUrl.replace(/^data:application\/octet-stream;base64,/i, `data:${mime};base64,`);
    } else if (/^data:image\/[a-z0-9.+-]+;charset=[^;]+;base64,/i.test(rawDataUrl)) {
      rawDataUrl = rawDataUrl.replace(/;charset=[^;]+;base64,/i, ';base64,');
    }

    let finalUrl = rawDataUrl;
    let finalMime = mime;
    if (file.size > EDITOR_COMPRESS_TRIGGER_BYTES || rawDataUrl.length > EDITOR_COMPRESS_TRIGGER_BYTES * 1.4) {
      const compressed = await maybeCompressDataUrl(rawDataUrl, mime, EDITOR_MAX_IMAGE_DIMENSION, 0.85);
      finalUrl = compressed.dataUrl;
      finalMime = compressed.mimeType;
      // 若仍超過安全字元上限，再做一輪更積極降採樣，確保單篇多圖仍可穩定持久化至後端與 R2
      if (finalUrl.length > EDITOR_MAX_DATA_URL_CHARS) {
        const secondPass = await maybeCompressDataUrl(rawDataUrl, 'image/jpeg', 1440, 0.72);
        finalUrl = secondPass.dataUrl;
        finalMime = secondPass.mimeType;
      }
    }

    if (finalUrl.length > EDITOR_MAX_DATA_URL_CHARS) {
      return {
        dataUrl: '',
        mimeType: finalMime,
        fileName,
        error: `圖片「${fileName}」體積過大，壓縮後仍超過儲存上限`,
      };
    }

    return { dataUrl: finalUrl, mimeType: finalMime, fileName };
  } catch (err: any) {
    return {
      dataUrl: '',
      mimeType: mime,
      fileName,
      error: err?.message || `讀取圖片「${fileName}」失敗`,
    };
  }
}

/**
 * 從剪貼簿 text/html 片段中安全萃取內嵌 <img> 的 src（用於從網頁或文件複製單張圖片時無需純文字即可轉為圖片區塊）
 */
export function extractImageSrcsFromClipboardHtml(html?: string | null): string[] {
  if (!html || !/<img\b/i.test(html)) return [];
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const imgs = Array.from(doc.querySelectorAll('img'));
      return imgs
        .map((img) => (img.getAttribute('src') || '').trim())
        .filter(Boolean);
    } catch {
      // fall back to regex
    }
  }
  const results: string[] = [];
  const re = /<img\b[^>]*?\bsrc=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m[1]?.trim()) results.push(m[1].trim());
  }
  return results;
}

export async function processAIImageFiles(
  files: File[],
  existingCount = 0,
  maxImages = AI_MAX_IMAGES_PER_MESSAGE
): Promise<{ images: AIChatImage[]; errors: string[] }> {
  const images: AIChatImage[] = [];
  const errors: string[] = [];
  let remainingSlots = Math.max(0, maxImages - existingCount);

  if (remainingSlots === 0 && files.length > 0) {
    return { images, errors: [`單次最多僅可附帶 ${maxImages} 張圖片`] };
  }

  let reachedLimit = false;
  for (const file of files) {
    if (!file) continue;
    if (remainingSlots <= 0) {
      reachedLimit = true;
      continue;
    }

    const mime = normalizeMimeType(file.type, file.name);
    if (!ALLOWED_IMAGE_MIMES.has(mime)) {
      errors.push(`「${file.name || '圖片'}」格式不支援，僅支援 PNG、JPG、WebP 或 GIF`);
      continue;
    }
    if (file.size > AI_MAX_RAW_IMAGE_BYTES) {
      errors.push(`「${file.name || '圖片'}」檔案超過 15MB 上限`);
      continue;
    }

    try {
      const rawDataUrl = await readFileAsDataURL(file);
      let finalUrl = rawDataUrl;
      let finalMime = mime;
      if (file.size > AI_COMPRESS_TRIGGER_BYTES) {
        const compressed = await maybeCompressDataUrl(rawDataUrl, mime);
        finalUrl = compressed.dataUrl;
        finalMime = compressed.mimeType;
      }
      if (finalUrl.length > AI_MAX_DATA_URL_CHARS) {
        errors.push(`「${file.name || '圖片'}」壓縮後仍超過傳輸上限，請換用較小圖片`);
        continue;
      }

      images.push({
        id: `ai-img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: (file.name || '').trim() || undefined,
        mimeType: finalMime,
        dataUrl: finalUrl,
      });
      remainingSlots--;
    } catch (err: any) {
      errors.push(err?.message || `讀取圖片「${file.name || '未命名圖片'}」失敗`);
    }
  }

  if (reachedLimit) {
    errors.push(`單次最多僅可附帶 ${maxImages} 張圖片，超出的圖片已自動略過`);
  }

  return { images, errors };
}

export function extractFilesFromDataTransfer(
  dt: DataTransfer | null | undefined,
  imagesOnly = true
): File[] {
  if (!dt) return [];
  const accept = (f: File) => !imagesOnly || !f.type || f.type.startsWith('image/');
  const result: File[] = [];
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f && accept(f)) result.push(f);
      }
    }
  }
  if (result.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i];
      if (f && accept(f)) result.push(f);
    }
  }
  return result;
}

export function extractImageFilesFromDataTransfer(dt: DataTransfer | null | undefined): File[] {
  return extractFilesFromDataTransfer(dt, true);
}
