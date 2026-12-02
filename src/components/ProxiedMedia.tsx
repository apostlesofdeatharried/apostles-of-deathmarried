import React, { useEffect, useRef, useState } from 'react';
import {
  attachAudioProxyFallback,
  MEDIA_PROXY_CHANGED_EVENT,
  resolvePreferredMediaUrl,
  setMediaProxyPreferred,
  toProxyMediaUrl,
} from '../utils/mediaProxy.js';

export interface ProxiedImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src?: string | null;
  fallbackSrc?: string;
  fallback?: React.ReactNode;
}

export const ProxiedImage: React.FC<ProxiedImageProps> = React.memo(
  ({ src, fallbackSrc, fallback = null, loading = 'lazy', decoding = 'async', onError, ...rest }) => {
    const rawSrc = (src || '').trim();
    const effectiveSrc = rawSrc || (fallbackSrc || '').trim();
    const [resolvedSrc, setResolvedSrc] = useState<string>(() => resolvePreferredMediaUrl(effectiveSrc));
    const [triedProxy, setTriedProxy] = useState<boolean>(() =>
      resolvePreferredMediaUrl(effectiveSrc).includes('/api/media-proxy/')
    );
    const [usedFallbackSrc, setUsedFallbackSrc] = useState<boolean>(!rawSrc && Boolean(fallbackSrc));
    const [failed, setFailed] = useState<boolean>(false);

    useEffect(() => {
      const nextRaw = rawSrc || (fallbackSrc || '').trim();
      const next = resolvePreferredMediaUrl(nextRaw);
      setResolvedSrc(next);
      setTriedProxy(next.includes('/api/media-proxy/'));
      setUsedFallbackSrc(!rawSrc && Boolean(fallbackSrc));
      setFailed(false);
    }, [rawSrc, fallbackSrc]);

    useEffect(() => {
      if (!rawSrc || usedFallbackSrc) return;
      const onProxyChanged = () => {
        const proxyUrl = toProxyMediaUrl(rawSrc);
        if (proxyUrl && !triedProxy && !failed) {
          setResolvedSrc(proxyUrl);
          setTriedProxy(true);
        }
      };
      window.addEventListener(MEDIA_PROXY_CHANGED_EVENT, onProxyChanged);
      return () => window.removeEventListener(MEDIA_PROXY_CHANGED_EVENT, onProxyChanged);
    }, [rawSrc, triedProxy, failed, usedFallbackSrc]);

    if (!effectiveSrc || failed) {
      return <>{fallback}</>;
    }

    return (
      <img
        {...rest}
        src={resolvedSrc}
        loading={loading}
        decoding={decoding}
        onError={(e) => {
          if (!triedProxy && !usedFallbackSrc) {
            const proxyUrl = toProxyMediaUrl(rawSrc);
            if (proxyUrl && proxyUrl !== resolvedSrc) {
              setMediaProxyPreferred(true);
              setTriedProxy(true);
              setResolvedSrc(proxyUrl);
              return;
            }
          }
          const cleanFallback = (fallbackSrc || '').trim();
          if (!usedFallbackSrc && cleanFallback && cleanFallback !== resolvedSrc) {
            setUsedFallbackSrc(true);
            setTriedProxy(false);
            setResolvedSrc(cleanFallback);
            return;
          }
          setFailed(true);
          onError?.(e);
        }}
      />
    );
  }
);

ProxiedImage.displayName = 'ProxiedImage';

export interface ProxiedAudioProps extends Omit<React.AudioHTMLAttributes<HTMLAudioElement>, 'src'> {
  src?: string | null;
  stallTimeoutMs?: number;
}

export const ProxiedAudio: React.FC<ProxiedAudioProps> = ({
  src,
  stallTimeoutMs,
  preload = 'metadata',
  ...rest
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rawSrc = (src || '').trim();
  const [resolvedSrc, setResolvedSrc] = useState<string>(() => resolvePreferredMediaUrl(rawSrc));

  useEffect(() => {
    setResolvedSrc(resolvePreferredMediaUrl(rawSrc));
  }, [rawSrc]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !rawSrc) return;
    return attachAudioProxyFallback(el, rawSrc, {
      stallTimeoutMs,
      onSwitchedToProxy: (proxyUrl) => setResolvedSrc(proxyUrl),
    });
  }, [rawSrc, stallTimeoutMs]);

  if (!rawSrc) return null;

  return <audio ref={audioRef} src={resolvedSrc} preload={preload} {...rest} />;
};

export interface ProxiedVideoProps extends Omit<React.VideoHTMLAttributes<HTMLVideoElement>, 'src'> {
  src?: string | null;
  stallTimeoutMs?: number;
}

export const ProxiedVideo: React.FC<ProxiedVideoProps> = ({
  src,
  stallTimeoutMs = 4500,
  preload = 'metadata',
  ...rest
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const rawSrc = (src || '').trim();
  const [resolvedSrc, setResolvedSrc] = useState<string>(() => resolvePreferredMediaUrl(rawSrc));

  useEffect(() => {
    setResolvedSrc(resolvePreferredMediaUrl(rawSrc));
  }, [rawSrc]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !rawSrc) return;
    return attachAudioProxyFallback(el, rawSrc, {
      stallTimeoutMs,
      onSwitchedToProxy: (proxyUrl) => setResolvedSrc(proxyUrl),
    });
  }, [rawSrc, stallTimeoutMs]);

  if (!rawSrc) return null;

  return <video ref={videoRef} src={resolvedSrc} preload={preload} {...rest} />;
};
