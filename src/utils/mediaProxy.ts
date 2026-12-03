export const MEDIA_PROXY_PREF_KEY = 'aod_prefer_media_proxy_v1';
export const MEDIA_PROXY_CHANGED_EVENT = 'aod:media-proxy-changed';
export const DEFAULT_AUDIO_STALL_FALLBACK_MS = 3500;

export function isMediaProxyPreferred(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(MEDIA_PROXY_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function setMediaProxyPreferred(preferred: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const prev = window.sessionStorage.getItem(MEDIA_PROXY_PREF_KEY) === '1';
    if (preferred) {
      window.sessionStorage.setItem(MEDIA_PROXY_PREF_KEY, '1');
    } else {
      window.sessionStorage.removeItem(MEDIA_PROXY_PREF_KEY);
    }
    if (prev !== preferred) {
      window.dispatchEvent(new CustomEvent(MEDIA_PROXY_CHANGED_EVENT, { detail: { preferred } }));
    }
  } catch {}
}

export function encodeUploadSubpath(subpathWithQuery: string): string {
  const qIdx = subpathWithQuery.indexOf('?');
  const hIdx = subpathWithQuery.indexOf('#');
  const splitIdx =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : -1;
  const pathPart = splitIdx >= 0 ? subpathWithQuery.slice(0, splitIdx) : subpathWithQuery;
  const suffixPart = splitIdx >= 0 ? subpathWithQuery.slice(splitIdx) : '';

  const encodedSegments = pathPart
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => {
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    });

  return `${encodedSegments.join('/')}${suffixPart}`;
}

function isLegacySupabaseMediaUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  if (/\/storage\/v1\/object\//i.test(rawUrl)) return true;
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    return parsed.hostname.endsWith('.supabase.co') || parsed.hostname === 'supabase.co';
  } catch {
    return false;
  }
}

/**
 * Extracts segment-encoded `<subpath>[?query]` from `/uploads/...`, `/api/media-proxy/...`,
 * or direct Yandex S3 / Supabase Storage upload URLs.
 */
export function extractUploadSubpathWithQuery(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return null;

  const qIdx = trimmed.indexOf('?');
  const hIdx = trimmed.indexOf('#');
  const splitIdx =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : -1;
  const pathPart = splitIdx >= 0 ? trimmed.slice(0, splitIdx) : trimmed;
  const queryPart = qIdx >= 0 ? (hIdx > qIdx ? trimmed.slice(qIdx, hIdx) : trimmed.slice(qIdx)) : '';

  const normalizeClean = (subpath: string): string | null => {
    const clean = subpath.replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\0')) return null;
    const encoded = encodeUploadSubpath(clean);
    if (!encoded) return null;
    return encoded.includes('?') ? encoded : `${encoded}${queryPart}`;
  };

  if (pathPart.startsWith('/api/media-proxy/')) {
    return normalizeClean(pathPart.slice('/api/media-proxy/'.length));
  }
  if (pathPart.startsWith('/uploads/')) {
    return normalizeClean(pathPart.slice('/uploads/'.length));
  }

  try {
    const base = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost';
    const parsed = new URL(trimmed, base);
    if (parsed.pathname.startsWith('/api/media-proxy/')) {
      return normalizeClean(`${parsed.pathname.slice('/api/media-proxy/'.length)}${parsed.search}`);
    }
    if (parsed.pathname.startsWith('/uploads/')) {
      return normalizeClean(`${parsed.pathname.slice('/uploads/'.length)}${parsed.search}`);
    }
    // Yandex Object Storage / Supabase Storage direct URL: .../<bucket>/uploads/<subpath>
    const uploadsIdx = parsed.pathname.indexOf('/uploads/');
    if (uploadsIdx >= 0) {
      return normalizeClean(`${parsed.pathname.slice(uploadsIdx + '/uploads/'.length)}${parsed.search}`);
    }
    // Supabase object URL: .../storage/v1/object/(public|sign|authenticated)/<bucket>/(uploads|media)?/<file>
    const supabaseObjectMatch = parsed.pathname.match(
      /\/storage\/v1\/object\/(?:public|sign|authenticated)\/[^/]+\/(?:uploads\/|media\/)?(.+)$/
    );
    if (supabaseObjectMatch?.[1]) {
      return normalizeClean(`${supabaseObjectMatch[1]}${parsed.search}`);
    }
  } catch {
    return null;
  }

  return null;
}

export function toProxyMediaUrl(rawUrl: string): string | null {
  const subpath = extractUploadSubpathWithQuery(rawUrl);
  if (!subpath) return null;
  return `/api/media-proxy/${subpath}`;
}

export function toDirectMediaUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/media-proxy/') || trimmed.startsWith('/uploads/') || isLegacySupabaseMediaUrl(trimmed)) {
    const sub = extractUploadSubpathWithQuery(trimmed);
    if (sub) return `/uploads/${sub}`;
  }
  return trimmed;
}

export function canFallbackToMediaProxy(rawUrl: string): boolean {
  return Boolean(toProxyMediaUrl(rawUrl));
}

export function resolvePreferredMediaUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (isMediaProxyPreferred()) {
    const proxied = toProxyMediaUrl(trimmed);
    if (proxied) return proxied;
  }
  if (trimmed.startsWith('/uploads/') || isLegacySupabaseMediaUrl(trimmed)) {
    const sub = extractUploadSubpathWithQuery(trimmed);
    if (sub) return `/uploads/${sub}`;
  }
  return trimmed;
}

export interface AudioProxyFallbackOptions {
  stallTimeoutMs?: number;
  shouldResumeOnSwitch?: () => boolean;
  onSwitchedToProxy?: (proxyUrl: string) => void;
  onFatalError?: () => void;
}

/**
 * Attaches automatic fallback from direct S3 (/uploads/...) to same-origin /api/media-proxy/...
 * whenever an audio element emits an error OR stalls for >3.5s (e.g. Yandex S3 blocked by VPN).
 * Preserves currentTime and playbackRate without attaching crossOrigin="anonymous".
 */
export function attachAudioProxyFallback(
  audio: HTMLMediaElement,
  rawUrl: string,
  options: AudioProxyFallbackOptions = {}
): () => void {
  const proxyUrl = toProxyMediaUrl(rawUrl);
  if (!proxyUrl) {
    const handleNoProxyErr = () => options.onFatalError?.();
    audio.addEventListener('error', handleNoProxyErr);
    return () => audio.removeEventListener('error', handleNoProxyErr);
  }

  const stallMs = options.stallTimeoutMs ?? DEFAULT_AUDIO_STALL_FALLBACK_MS;
  let switched = audio.getAttribute('src')?.includes('/api/media-proxy/') || false;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearStallTimer = () => {
    if (stallTimer !== null) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  };

  const switchToProxy = (reason: 'error' | 'stall') => {
    if (disposed || switched) return;
    switched = true;
    clearStallTimer();
    setMediaProxyPreferred(true);

    const savedTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const savedRate = Number.isFinite(audio.playbackRate) && audio.playbackRate > 0 ? audio.playbackRate : 1;
    const savedPitch =
      'preservesPitch' in audio ? (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch : undefined;
    const wantPlay =
      options.shouldResumeOnSwitch ? options.shouldResumeOnSwitch() : !audio.paused && !audio.ended;

    audio.src = proxyUrl;
    audio.playbackRate = savedRate;
    if (savedPitch !== undefined && 'preservesPitch' in audio) {
      (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = savedPitch;
    }

    const restoreState = () => {
      if (disposed) return;
      if (savedTime > 0.25 && Number.isFinite(audio.duration) && savedTime < audio.duration) {
        try {
          audio.currentTime = savedTime;
        } catch {}
      }
      audio.playbackRate = savedRate;
      if (wantPlay) {
        audio.play().catch(() => {});
      }
    };

    if (savedTime > 0.25 || wantPlay) {
      audio.addEventListener('loadedmetadata', restoreState, { once: true });
    }
    audio.load();
    if (wantPlay) {
      audio.play().catch(() => {});
    }
    options.onSwitchedToProxy?.(proxyUrl);
    void reason;
  };

  const armStallTimer = () => {
    if (disposed || switched) return;
    if (stallTimer !== null) return;
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (disposed || switched) return;
      const shouldBeActive = options.shouldResumeOnSwitch ? options.shouldResumeOnSwitch() : !audio.paused;
      const isHungMetadata =
        audio.readyState < HTMLMediaElement.HAVE_METADATA &&
        audio.networkState === HTMLMediaElement.NETWORK_LOADING;
      const isHungPlayback =
        shouldBeActive && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && !audio.ended;
      if (isHungMetadata || isHungPlayback) {
        switchToProxy('stall');
      }
    }, stallMs);
  };

  const onError = () => {
    if (!switched) {
      switchToProxy('error');
      return;
    }
    clearStallTimer();
    options.onFatalError?.();
  };

  const onLoadOrWaiting = () => {
    const shouldBeActive = options.shouldResumeOnSwitch ? options.shouldResumeOnSwitch() : !audio.paused;
    if (shouldBeActive || audio.networkState === HTMLMediaElement.NETWORK_LOADING) {
      armStallTimer();
    }
  };

  const onHealthy = () => {
    clearStallTimer();
  };

  audio.addEventListener('error', onError);
  audio.addEventListener('loadstart', onLoadOrWaiting);
  audio.addEventListener('waiting', onLoadOrWaiting);
  audio.addEventListener('stalled', onLoadOrWaiting);
  audio.addEventListener('play', onLoadOrWaiting);
  audio.addEventListener('playing', onHealthy);
  audio.addEventListener('canplay', onHealthy);
  audio.addEventListener('loadeddata', onHealthy);
  audio.addEventListener('pause', clearStallTimer);
  audio.addEventListener('ended', clearStallTimer);

  // If src was already set and is actively trying to load/play right now
  onLoadOrWaiting();

  return () => {
    disposed = true;
    clearStallTimer();
    audio.removeEventListener('error', onError);
    audio.removeEventListener('loadstart', onLoadOrWaiting);
    audio.removeEventListener('waiting', onLoadOrWaiting);
    audio.removeEventListener('stalled', onLoadOrWaiting);
    audio.removeEventListener('play', onLoadOrWaiting);
    audio.removeEventListener('playing', onHealthy);
    audio.removeEventListener('canplay', onHealthy);
    audio.removeEventListener('loadeddata', onHealthy);
    audio.removeEventListener('pause', clearStallTimer);
    audio.removeEventListener('ended', clearStallTimer);
  };
}
