import { transliterateToAsciiSlug } from './logic.js';

export const MAX_AUDIO_UPLOAD_BYTES = 12 * 1024 * 1024; // 12 MB
export const ALLOWED_AUDIO_EXTENSIONS = ['.mp3', '.ogg', '.m4a'] as const;
export const AUDIO_ACCEPT_ATTR = '.mp3,.ogg,.m4a,audio/mpeg,audio/ogg,audio/mp4,audio/x-m4a';

const ALLOWED_AUDIO_EXT_SET = new Set<string>(ALLOWED_AUDIO_EXTENSIONS);
const ALLOWED_AUDIO_MIME_SET = new Set<string>([
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'application/ogg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
]);

const KNOWN_AUDIO_EXT_PATTERN = /\.(mp3|wav|wave|ogg|m4a|flac|aac|aiff|wma)$/i;
const KNOWN_IMAGE_EXT_PATTERN = /\.(jpg|jpeg|png|webp|gif|bmp|avif)$/i;
const KNOWN_VIDEO_EXT_PATTERN = /\.(mp4|webm|mov)$/i;

export type ImageCompressionMode = 'avatar' | 'artwork';

export function getFileExtension(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  return dotIdx >= 0 ? filename.slice(dotIdx).toLowerCase() : '';
}

export function isAudioUploadFile(file: File): boolean {
  const ext = getFileExtension(file.name || '');
  const mime = (file.type || '').toLowerCase().trim();
  return mime.startsWith('audio/') || mime === 'application/ogg' || KNOWN_AUDIO_EXT_PATTERN.test(ext);
}

export function isImageUploadFile(file: File): boolean {
  const ext = getFileExtension(file.name || '');
  const mime = (file.type || '').toLowerCase().trim();
  if (mime === 'image/svg+xml' || ext === '.svg') return false;
  return mime.startsWith('image/') || KNOWN_IMAGE_EXT_PATTERN.test(ext);
}

export function isVideoUploadFile(file: File): boolean {
  const ext = getFileExtension(file.name || '');
  const mime = (file.type || '').toLowerCase().trim();
  return mime.startsWith('video/') || KNOWN_VIDEO_EXT_PATTERN.test(ext);
}

export function validateAudioUploadFile(
  file: File,
  lang: 'ru' | 'en' = 'ru'
): { valid: boolean; error?: string } {
  const ext = getFileExtension(file.name || '');
  const mime = (file.type || '').toLowerCase().trim();

  const hasValidExt = ALLOWED_AUDIO_EXT_SET.has(ext);
  const hasValidMime = !ext && ALLOWED_AUDIO_MIME_SET.has(mime);

  if (!hasValidExt && !hasValidMime) {
    return {
      valid: false,
      error:
        lang === 'ru'
          ? 'Разрешены только аудиофайлы форматов MP3, OGG и M4A (до 12 МБ).'
          : 'Only MP3, OGG, and M4A audio files (up to 12 MB) are accepted.',
    };
  }

  if (file.size > MAX_AUDIO_UPLOAD_BYTES) {
    return {
      valid: false,
      error:
        lang === 'ru'
          ? 'Размер аудиофайла превышает лимит 12 МБ.'
          : 'Audio file exceeds the 12 MB size limit.',
    };
  }

  return { valid: true };
}

function replaceExtensionWithWebp(filename: string): string {
  const trimmed = (filename || 'image').trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const base = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  return `${base || 'image'}.webp`;
}

/**
 * Compresses and resizes an image client-side via HTML5 <canvas> to WebP (quality 0.82):
 * - 'avatar': max 400x400px
 * - 'artwork': max 1200px along the longest side
 */
export async function compressImageToWebp(
  file: File,
  options: { mode: ImageCompressionMode; quality?: number }
): Promise<File> {
  if (!isImageUploadFile(file)) {
    return file;
  }

  const maxSide = options.mode === 'avatar' ? 400 : 1200;
  const quality = options.quality ?? 0.82;
  const objectUrl = URL.createObjectURL(file);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image for compression'));
      el.src = objectUrl;
    });

    const srcWidth = img.naturalWidth || img.width;
    const srcHeight = img.naturalHeight || img.height;
    if (!srcWidth || !srcHeight) {
      return file;
    }

    const scale = Math.min(maxSide / srcWidth, maxSide / srcHeight, 1);
    const targetWidth = Math.max(1, Math.round(srcWidth * scale));
    const targetHeight = Math.max(1, Math.round(srcHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const webpBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/webp', quality);
    });

    if (!webpBlob || webpBlob.size === 0 || webpBlob.type !== 'image/webp') {
      return file;
    }

    return new File([webpBlob], replaceExtensionWithWebp(file.name), {
      type: 'image/webp',
      lastModified: Date.now(),
    });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface UploadedMediaResult {
  url: string;
  filename: string;
  mimetype: string;
  size: number;
  is_audio?: boolean;
  is_image?: boolean;
  is_video?: boolean;
}

const EXT_TO_DEFAULT_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

const MIME_TO_DEFAULT_EXT: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/ogg': '.ogg',
  'application/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

export function resolveUploadMimeType(file: File): string {
  const rawType = (file.type || '').trim();
  if (rawType && rawType.toLowerCase() !== 'application/octet-stream') {
    return rawType;
  }
  const ext = getFileExtension(file.name || '');
  return EXT_TO_DEFAULT_MIME[ext] || 'application/octet-stream';
}

export function toSafeAsciiUploadFile(file: File, mimeType: string): File {
  const rawName = (file.name || 'media').trim();
  const dotIdx = rawName.lastIndexOf('.');
  const rawBase = dotIdx > 0 ? rawName.slice(0, dotIdx) : rawName;
  const rawExt = dotIdx >= 0 ? rawName.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, '') : '';
  const safeExt = rawExt && rawExt !== '.' ? rawExt : MIME_TO_DEFAULT_EXT[mimeType.toLowerCase()] || '';
  const safeBase = transliterateToAsciiSlug(rawBase, 64);
  const safeFilename = `${safeBase}${safeExt}`.replace(/[^a-zA-Z0-9._-]/g, '_');

  if (file.name === safeFilename && (file.type || '').trim() === mimeType) {
    return file;
  }

  return new File([file], safeFilename, {
    type: mimeType,
    lastModified: file.lastModified || Date.now(),
  });
}

export const DIRECT_S3_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MB

/**
 * Validates audio (MP3/OGG/M4A <= 12MB), compresses images to WebP via <canvas>,
 * sanitizes filenames to ASCII, and routes uploads smartly:
 * - <= 4 MB: directly via POST /api/upload (server -> Yandex S3, bypassing browser CORS)
 * - > 4 MB: directly to Yandex S3 via presigned PUT URL (exact signed Content-Type, no ACL)
 */
export async function prepareAndUploadMedia(
  rawFile: File,
  options: {
    imageMode: ImageCompressionMode;
    authFetch: (url: string, init?: RequestInit) => Promise<Response>;
    lang?: 'ru' | 'en';
    allowAudio?: boolean;
    allowVideo?: boolean;
    allowImage?: boolean;
  }
): Promise<UploadedMediaResult> {
  const lang = options.lang ?? 'ru';
  if (!rawFile || rawFile.size === 0) {
    throw new Error(lang === 'ru' ? 'Выбран пустой файл.' : 'Selected file is empty.');
  }

  const isAudio = isAudioUploadFile(rawFile);
  const isImage = isImageUploadFile(rawFile);
  const isVideo = isVideoUploadFile(rawFile);

  if (isAudio) {
    if (options.allowAudio === false) {
      throw new Error(
        lang === 'ru' ? 'В этом поле разрешены только изображения.' : 'Only images are allowed here.'
      );
    }
    const check = validateAudioUploadFile(rawFile, lang);
    if (!check.valid) {
      throw new Error(check.error || 'Invalid audio file.');
    }
  } else if (isImage) {
    if (options.allowImage === false) {
      throw new Error(
        lang === 'ru'
          ? 'В этом поле разрешены только аудиофайлы MP3, OGG или M4A.'
          : 'Only MP3, OGG, or M4A audio files are allowed here.'
      );
    }
  } else if (isVideo) {
    if (options.allowVideo === false) {
      throw new Error(
        lang === 'ru' ? 'Видео не поддерживается в этом поле.' : 'Video is not supported here.'
      );
    }
    if (rawFile.size > 100 * 1024 * 1024) {
      throw new Error(lang === 'ru' ? 'Файл превышает лимит 100 МБ.' : 'File exceeds 100 MB limit.');
    }
  } else {
    throw new Error(
      lang === 'ru'
        ? 'Неподдерживаемый формат файла.'
        : 'Unsupported file format.'
    );
  }

  const compressedFile = isImage
    ? await compressImageToWebp(rawFile, { mode: options.imageMode, quality: 0.82 })
    : rawFile;

  const mimeType = resolveUploadMimeType(compressedFile);
  const fileToUpload = toSafeAsciiUploadFile(compressedFile, mimeType);

  // Branch A: Files > 4 MB upload directly via presigned S3 PUT URL (bypasses Vercel 4.5 MB limit)
  if (fileToUpload.size > DIRECT_S3_THRESHOLD_BYTES) {
    const signRes = await options.authFetch('/api/upload/signed-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: fileToUpload.name,
        mimetype: mimeType,
        size: fileToUpload.size,
      }),
    });

    const signRaw = await signRes.text().catch(() => '');
    let signData = {} as {
      direct?: boolean;
      provider?: 's3' | 'supabase';
      signedUrl?: string;
      contentType?: string;
      headers?: Record<string, string>;
      storedFilename?: string;
      error?: string;
      reason?: string;
    };
    if (signRaw) {
      try {
        signData = JSON.parse(signRaw);
      } catch {}
    }

    if (!signRes.ok) {
      const signErrText =
        (typeof signData.error === 'string' && signData.error.trim()) ||
        (signRaw && !signRaw.trimStart().startsWith('<') ? signRaw.trim().slice(0, 300) : '');
      throw new Error(
        signErrText
          ? `${signErrText} (HTTP ${signRes.status})`
          : lang === 'ru'
            ? `Ошибка подготовки прямой загрузки (HTTP ${signRes.status}).`
            : `Upload initialization failed (HTTP ${signRes.status}).`
      );
    }

    if (signData.direct && signData.signedUrl && signData.storedFilename) {
      const signedContentType =
        signData.contentType || signData.headers?.['Content-Type'] || mimeType;
      const uploadHeaders: Record<string, string> =
        signData.provider === 's3'
          ? { 'Content-Type': signedContentType }
          : signData.headers
            ? { ...signData.headers, 'Content-Type': signedContentType }
            : { 'Content-Type': signedContentType, 'x-upsert': 'true' };

      let putRes: Response;
      try {
        putRes = await fetch(signData.signedUrl, {
          method: 'PUT',
          headers: uploadHeaders,
          body: fileToUpload,
        });
      } catch (networkErr: any) {
        const netMsg = networkErr?.message || String(networkErr || 'Failed to fetch');
        throw new Error(
          lang === 'ru'
            ? `Ошибка прямой загрузки в Yandex Object Storage: ${netMsg}`
            : `Direct Yandex Object Storage PUT failed: ${netMsg}`
        );
      }

      if (!putRes.ok) {
        const putErrText = (await putRes.text().catch(() => '')).trim().slice(0, 300);
        throw new Error(
          lang === 'ru'
            ? `Ошибка загрузки в Yandex S3 (HTTP ${putRes.status})${putErrText ? `: ${putErrText}` : ''}`
            : `Yandex S3 upload failed (HTTP ${putRes.status})${putErrText ? `: ${putErrText}` : ''}`
        );
      }

      const completeRes = await options.authFetch('/api/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storedFilename: signData.storedFilename,
          originalName: fileToUpload.name,
          mimetype: signedContentType,
          size: fileToUpload.size,
        }),
      });
      const completeRaw = await completeRes.text().catch(() => '');
      let completeData = {} as Partial<UploadedMediaResult> & { error?: string };
      if (completeRaw) {
        try {
          completeData = JSON.parse(completeRaw);
        } catch {}
      }
      if (!completeRes.ok || !completeData.url) {
        const completeErrText =
          (typeof completeData.error === 'string' && completeData.error.trim()) ||
          (completeRaw && !completeRaw.trimStart().startsWith('<') ? completeRaw.trim().slice(0, 300) : '');
        throw new Error(
          completeErrText
            ? `${completeErrText} (HTTP ${completeRes.status})`
            : lang === 'ru'
              ? `Файл загружен в S3, но не удалось зарегистрировать запись (HTTP ${completeRes.status}).`
              : `Uploaded to S3, but failed to register metadata (HTTP ${completeRes.status}).`
        );
      }

      return {
        url: completeData.url,
        filename: completeData.filename || fileToUpload.name,
        mimetype: completeData.mimetype || signedContentType,
        size: completeData.size ?? fileToUpload.size,
        is_audio: completeData.is_audio ?? isAudio,
        is_image: completeData.is_image ?? isImage,
        is_video: completeData.is_video ?? isVideo,
      };
    }
  }

  // Branch B: Files <= 4 MB (or local dev without cloud direct sign) go directly through POST /api/upload (server -> S3, bypassing browser CORS)
  const fd = new FormData();
  fd.append('file', fileToUpload, fileToUpload.name);
  const res = await options.authFetch('/api/upload', {
    method: 'POST',
    body: fd,
  });

  const rawText = await res.text().catch(() => '');
  let data = {} as Partial<UploadedMediaResult> & { error?: string; message?: string };
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {}
  }

  const serverErrorText =
    (typeof data.error === 'string' && data.error.trim()) ||
    (typeof data.message === 'string' && data.message.trim()) ||
    (rawText && !rawText.trimStart().startsWith('<') ? rawText.trim().slice(0, 300) : '');

  if (res.status === 413) {
    throw new Error(
      serverErrorText ||
        (lang === 'ru'
          ? 'Файл превышает лимит серверного запроса (HTTP 413, ~4.5 МБ).'
          : 'File exceeds direct serverless upload limit (HTTP 413, ~4.5 MB).')
    );
  }

  if (!res.ok || !data.url) {
    throw new Error(
      serverErrorText
        ? `${serverErrorText} (HTTP ${res.status})`
        : lang === 'ru'
          ? `Ошибка загрузки файла на сервер (HTTP ${res.status})`
          : `Server upload failed (HTTP ${res.status})`
    );
  }

  return {
    url: data.url,
    filename: data.filename || fileToUpload.name,
    mimetype: data.mimetype || mimeType,
    size: data.size ?? fileToUpload.size,
    is_audio: data.is_audio ?? isAudio,
    is_image: data.is_image ?? isImage,
    is_video: data.is_video ?? isVideo,
  };
}
