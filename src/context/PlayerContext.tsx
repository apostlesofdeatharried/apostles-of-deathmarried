import React, { createContext, useContext, useState, useRef, useEffect, useCallback, useMemo, useSyncExternalStore } from 'react';
import { Track } from '../types/index.js';
import { authFetch, getStoredToken } from './AuthContext.js';
import { dispatchAchievementUnlocked } from '../components/AchievementToast.js';
import { safeJson } from '../utils/logic.js';
import {
  attachAudioProxyFallback,
  resolvePreferredMediaUrl,
} from '../utils/mediaProxy.js';

interface PlayerContextType {
  currentTrack: Track | null;
  isPlaying: boolean;
  isVisible: boolean;
  isLoadingAudio: boolean;
  playbackError: string | null;
  volume: number;
  isMuted: boolean;
  shuffle: boolean;
  repeatMode: 'none' | 'all' | 'one';
  queue: Track[];
  queueOpen: boolean;
  playTrack: (track: Track, newQueue?: Track[]) => void;
  togglePlay: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  seek: (seconds: number) => void;
  setVolume: (val: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  setQueueOpen: (open: boolean) => void;
  removeFromQueue: (index: number) => void;
  clearPlaybackError: () => void;
  hidePlayer: () => void;
}

interface PlayerProgressSnapshot {
  progress: number;
  duration: number;
}

interface PlayerProgressStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PlayerProgressSnapshot;
}

const DEFAULT_PROGRESS_SNAPSHOT: PlayerProgressSnapshot = { progress: 0, duration: 0 };

const PlayerContext = createContext<PlayerContextType>({
  currentTrack: null,
  isPlaying: false,
  isVisible: false,
  isLoadingAudio: false,
  playbackError: null,
  volume: 0.8,
  isMuted: false,
  shuffle: false,
  repeatMode: 'none',
  queue: [],
  queueOpen: false,
  playTrack: () => {},
  togglePlay: () => {},
  nextTrack: () => {},
  prevTrack: () => {},
  seek: () => {},
  setVolume: () => {},
  toggleMute: () => {},
  toggleShuffle: () => {},
  toggleRepeat: () => {},
  setQueueOpen: () => {},
  removeFromQueue: () => {},
  clearPlaybackError: () => {},
  hidePlayer: () => {},
});

const PlayerProgressContext = createContext<PlayerProgressStore>({
  subscribe: () => () => {},
  getSnapshot: () => DEFAULT_PROGRESS_SNAPSHOT,
});

export const PlayerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [volume, setVolumeState] = useState(0.8);
  const [isMuted, setIsMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'none' | 'all' | 'one'>('all');
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const prefetchAudioRef = useRef<HTMLAudioElement | null>(null);
  const proxyCleanupRef = useRef<(() => void) | null>(null);
  const nextTrackRef = useRef<() => void>(() => {});
  const currentTrackRef = useRef<Track | null>(null);
  const listenedSecondsRef = useRef<number>(0);
  const pendingHeartbeatSecondsRef = useRef<number>(0);
  const consecutiveTrackIdRef = useRef<string | null>(null);
  const consecutiveTrackPlaysRef = useRef<number>(1);
  const queueRef = useRef<Track[]>([]);
  const albumSeqRef = useRef<{
    albumId: string;
    expectedIndex: number;
    totalTracks: number;
    valid: boolean;
  } | null>(null);
  const lastTimeRef = useRef<number>(0);
  const durationRef = useRef<number>(0);
  const progressSnapshotRef = useRef<PlayerProgressSnapshot>(DEFAULT_PROGRESS_SNAPSHOT);
  const progressListenersRef = useRef<Set<() => void>>(new Set());
  const wantPlayRef = useRef<boolean>(false);

  const emitProgressChange = useCallback(
    (nextProgress?: number, nextDuration?: number, force = false) => {
      const prev = progressSnapshotRef.current;
      const p = nextProgress !== undefined ? nextProgress : prev.progress;
      const d = nextDuration !== undefined ? nextDuration : prev.duration;
      if (nextDuration !== undefined) {
        durationRef.current = nextDuration;
      }
      if (!force && Math.abs(p - prev.progress) < 0.05 && d === prev.duration) {
        return;
      }
      progressSnapshotRef.current = { progress: p, duration: d };
      progressListenersRef.current.forEach((listener) => {
        try {
          listener();
        } catch {}
      });
    },
    []
  );

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const sendListeningHeartbeat = useCallback(
    (forceAlbumCompleted = false, trackOverride?: Track | null) => {
      if (!getStoredToken()) return;
      const track = trackOverride || currentTrackRef.current;
      if (!track?.id) return;
      const sec = Math.floor(pendingHeartbeatSecondsRef.current);
      if (sec < 10 && !forceAlbumCompleted) return;
      const payloadSec = Math.min(70, Math.max(sec, forceAlbumCompleted ? 10 : 0));
      if (payloadSec < 5) return;
      pendingHeartbeatSecondsRef.current = Math.max(0, pendingHeartbeatSecondsRef.current - payloadSec);

      authFetch('/api/listening/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          track_id: track.id,
          album_id: track.album_id || null,
          seconds: payloadSec,
          consecutive_repeats: consecutiveTrackPlaysRef.current,
          album_completed: forceAlbumCompleted,
        }),
      })
        .then((res) => (res.ok ? safeJson<any>(res, null) : null))
        .then((data) => {
          if (!data) return;
          if (data.newly_unlocked_achievements?.length > 0) {
            dispatchAchievementUnlocked(data.newly_unlocked_achievements);
          }
          if (typeof data.claimable_quests_count === 'number') {
            window.dispatchEvent(
              new CustomEvent('aod-quests-refresh', {
                detail: { claimableCount: data.claimable_quests_count },
              })
            );
          }
        })
        .catch(() => {});
    },
    []
  );

  // Lightweight 60-second heartbeat for clean active listening
  useEffect(() => {
    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (!audio || audio.paused || audio.ended || audio.muted || audio.volume <= 0) return;
      if (pendingHeartbeatSecondsRef.current >= 15) {
        sendListeningHeartbeat(false);
      }
    }, 60000);
    return () => window.clearInterval(timer);
  }, [sendListeningHeartbeat]);

  const reportTrackCompletion = useCallback((track: Track | null, durationSec: number) => {
    if (!track?.id || !getStoredToken()) return;
    const minRequired = durationSec > 0 ? Math.max(8, durationSec * 0.75) : 15;
    if (listenedSecondsRef.current < minRequired) return;

    authFetch('/api/achievements/track-complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        track_id: track.id,
        listened_seconds: Math.floor(listenedSecondsRef.current),
        duration_seconds: durationSec > 0 ? Math.floor(durationSec) : 0,
      }),
    })
      .then((res) => (res.ok ? safeJson<any>(res, null) : null))
      .then((data) => {
        if (data?.newly_unlocked_achievements?.length > 0) {
          dispatchAchievementUnlocked(data.newly_unlocked_achievements);
        }
      })
      .catch(() => {});
  }, []);

  // Initialize audio element once
  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audioRef.current = audio;

    const syncDurationFromAudio = () => {
      const d = audio.duration;
      if (Number.isFinite(d) && d > 0) {
        emitProgressChange(undefined, d);
      }
    };

    const onTimeUpdate = () => {
      const nextTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      const audioDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined;
      emitProgressChange(nextTime, audioDur);
      const delta = nextTime - lastTimeRef.current;
      // Anti-AFK: count clean seconds ONLY when unpaused, not ended, unmuted, volume > 0, and playback genuinely advances
      if (!audio.paused && !audio.ended && !audio.muted && audio.volume > 0 && delta > 0 && delta < 2.5) {
        listenedSecondsRef.current += delta;
        pendingHeartbeatSecondsRef.current += delta;
      }
      lastTimeRef.current = nextTime;
    };

    const onLoadedMetadata = () => {
      syncDurationFromAudio();
      setIsLoadingAudio(false);
    };

    const onCanPlay = () => {
      syncDurationFromAudio();
      setIsLoadingAudio(false);
      setPlaybackError(null);
    };

    const onPlaying = () => {
      setIsPlaying(true);
      setIsLoadingAudio(false);
      setPlaybackError(null);
    };

    const onPause = () => {
      if (!audio.seeking) {
        setIsPlaying(false);
      }
    };

    const onWaiting = () => {
      setIsLoadingAudio(true);
    };

    const onEnded = () => {
      wantPlayRef.current = false;
      const finished = currentTrackRef.current;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : finished?.duration_seconds || durationRef.current || 0;
      const heardRatio = dur > 0 ? listenedSecondsRef.current / dur : listenedSecondsRef.current >= 15 ? 1 : 0;

      // Track full-album no-skip ritual completion
      let completedFullAlbum = false;
      const seq = albumSeqRef.current;
      if (seq && seq.valid && finished?.album_id && finished.album_id === seq.albumId && heardRatio >= 0.75) {
        const currentQ = queueRef.current;
        const idx = currentQ.findIndex((t) => t.id === finished.id);
        if (idx === seq.expectedIndex) {
          if (idx + 1 >= seq.totalTracks && seq.totalTracks >= 3) {
            completedFullAlbum = true;
            albumSeqRef.current = null;
          } else {
            seq.expectedIndex = idx + 1;
          }
        } else {
          seq.valid = false;
        }
      } else if (seq) {
        seq.valid = false;
      }

      reportTrackCompletion(finished, dur);
      if (pendingHeartbeatSecondsRef.current >= 15 || completedFullAlbum) {
        sendListeningHeartbeat(completedFullAlbum, finished);
      }
      listenedSecondsRef.current = 0;
      lastTimeRef.current = 0;
      nextTrackRef.current();
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('durationchange', syncDurationFromAudio);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('ended', onEnded);

    return () => {
      if (proxyCleanupRef.current) {
        proxyCleanupRef.current();
        proxyCleanupRef.current = null;
      }
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('durationchange', syncDurationFromAudio);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('ended', onEnded);
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      if (prefetchAudioRef.current) {
        prefetchAudioRef.current.removeAttribute('src');
        prefetchAudioRef.current.load();
        prefetchAudioRef.current = null;
      }
    };
  }, [emitProgressChange, reportTrackCompletion, sendListeningHeartbeat]);

  // Warm metadata for the next track in queue gently without competing with active stream
  useEffect(() => {
    if (!currentTrack || queue.length < 2) return;
    const idx = queue.findIndex((t) => t.id === currentTrack.id);
    if (idx < 0) return;
    const nextIdx = (idx + 1) % queue.length;
    const nextItem = queue[nextIdx];
    if (!nextItem || nextItem.id === currentTrack.id || !nextItem.audio_url?.trim()) return;

    const timer = window.setTimeout(() => {
      try {
        if (!prefetchAudioRef.current) {
          prefetchAudioRef.current = new Audio();
          prefetchAudioRef.current.preload = 'metadata';
        }
        const target = resolvePreferredMediaUrl(nextItem.audio_url);
        if (prefetchAudioRef.current.getAttribute('data-target') !== target) {
          prefetchAudioRef.current.setAttribute('data-target', target);
          prefetchAudioRef.current.src = target;
        }
      } catch {}
    }, 900);

    return () => window.clearTimeout(timer);
  }, [currentTrack, queue]);

  const playTrack = useCallback((track: Track, newQueue?: Track[]) => {
    if (!audioRef.current) return;
    const audio = audioRef.current;

    if (proxyCleanupRef.current) {
      proxyCleanupRef.current();
      proxyCleanupRef.current = null;
    }

    if (consecutiveTrackIdRef.current === track.id) {
      consecutiveTrackPlaysRef.current += 1;
    } else {
      consecutiveTrackIdRef.current = track.id;
      consecutiveTrackPlaysRef.current = 1;
    }

    currentTrackRef.current = track;
    listenedSecondsRef.current = 0;
    lastTimeRef.current = 0;
    setCurrentTrack(track);
    setIsVisible(true);
    setPlaybackError(null);
    emitProgressChange(
      0,
      track.duration_seconds && track.duration_seconds > 0 ? track.duration_seconds : 0,
      true
    );

    if (newQueue && newQueue.length > 0) {
      setQueue(newQueue);
      // Start full-album no-skip tracker when starting track 0 of an album queue (>= 3 tracks of the same album)
      const firstAlbumId = track.album_id;
      const isAlbumStart =
        Boolean(firstAlbumId) &&
        newQueue.length >= 3 &&
        newQueue[0]?.id === track.id &&
        newQueue.every((t) => t.album_id === firstAlbumId);
      if (isAlbumStart && firstAlbumId) {
        albumSeqRef.current = {
          albumId: firstAlbumId,
          expectedIndex: 0,
          totalTracks: newQueue.length,
          valid: true,
        };
      } else {
        albumSeqRef.current = null;
      }
    } else {
      setQueue((prev) => {
        if (!prev.some((t) => t.id === track.id)) {
          return [...prev, track];
        }
        return prev;
      });
    }

    if (!track.audio_url || !track.audio_url.trim()) {
      wantPlayRef.current = false;
      audio.pause();
      setIsPlaying(false);
      setIsLoadingAudio(false);
      setPlaybackError('Audio source is not attached to this track');
      return;
    }

    const rawUrl = track.audio_url.trim();
    const initialUrl = resolvePreferredMediaUrl(rawUrl);

    wantPlayRef.current = true;
    setIsLoadingAudio(true);

    proxyCleanupRef.current = attachAudioProxyFallback(audio, rawUrl, {
      stallTimeoutMs: 3500,
      shouldResumeOnSwitch: () => wantPlayRef.current,
      onFatalError: () => {
        wantPlayRef.current = false;
        setIsPlaying(false);
        setIsLoadingAudio(false);
        setPlaybackError('Audio file unavailable or failed to load');
      },
    });

    audio.src = initialUrl;
    audio.volume = isMuted ? 0 : volume;
    audio
      .play()
      .then(() => {
        setIsPlaying(true);
        setIsLoadingAudio(false);
      })
      .catch((e: any) => {
        if (e?.name === 'AbortError') return;
        // Let attachAudioProxyFallback finish switching if this is a network/decode failure
        if (e?.name === 'NotAllowedError') {
          wantPlayRef.current = false;
          setIsPlaying(false);
          setIsLoadingAudio(false);
          setPlaybackError('Press Play to start audio playback');
        }
      });
  }, [isMuted, volume]);

  const togglePlay = useCallback(() => {
    if (!audioRef.current || !currentTrack) return;
    if (isPlaying) {
      wantPlayRef.current = false;
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      wantPlayRef.current = true;
      setPlaybackError(null);
      audioRef.current
        .play()
        .then(() => {
          setIsPlaying(true);
          setIsLoadingAudio(false);
        })
        .catch(() => {
          wantPlayRef.current = false;
          setIsPlaying(false);
          setPlaybackError('Audio file unavailable or failed to load');
        });
    }
  }, [currentTrack, isPlaying]);

  const nextTrack = useCallback(() => {
    if (queue.length === 0 || !currentTrack) return;

    if (repeatMode === 'one' && audioRef.current) {
      consecutiveTrackPlaysRef.current += 1;
      albumSeqRef.current = null;
      wantPlayRef.current = true;
      audioRef.current.currentTime = 0;
      audioRef.current
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
      return;
    }

    const currentIndex = queue.findIndex((t) => t.id === currentTrack.id);
    let nextIndex = currentIndex + 1;

    if (shuffle) {
      nextIndex = Math.floor(Math.random() * queue.length);
    } else if (nextIndex >= queue.length) {
      if (repeatMode === 'all') {
        nextIndex = 0;
      } else {
        wantPlayRef.current = false;
        setIsPlaying(false);
        return;
      }
    }

    const next = queue[nextIndex];
    if (next) {
      playTrack(next);
    }
  }, [queue, currentTrack, repeatMode, shuffle, playTrack]);

  useEffect(() => {
    nextTrackRef.current = nextTrack;
  }, [nextTrack]);

  const prevTrack = useCallback(() => {
    if (!audioRef.current || queue.length === 0 || !currentTrack) return;

    if (audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      return;
    }

    const currentIndex = queue.findIndex((t) => t.id === currentTrack.id);
    const prevIndex = currentIndex <= 0 ? queue.length - 1 : currentIndex - 1;
    const prev = queue[prevIndex];
    if (prev) {
      playTrack(prev);
    }
  }, [queue, currentTrack, playTrack]);

  const seek = useCallback((seconds: number) => {
    if (!audioRef.current || !Number.isFinite(seconds)) return;
    const maxDur =
      Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0
        ? audioRef.current.duration
        : durationRef.current;
    const clamped = Math.max(0, Math.min(seconds, maxDur || seconds));
    // Skipping ahead more than 5s breaks the strict no-skip full album ritual
    if (clamped - audioRef.current.currentTime > 5 && albumSeqRef.current) {
      albumSeqRef.current.valid = false;
    }
    audioRef.current.currentTime = clamped;
    lastTimeRef.current = clamped;
    emitProgressChange(clamped, undefined, true);
  }, [emitProgressChange]);

  const setVolume = useCallback((val: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(val) ? val : 0.8));
    setVolumeState(clamped);
    if (audioRef.current) {
      audioRef.current.volume = isMuted ? 0 : clamped;
    }
    if (clamped > 0 && isMuted) {
      setIsMuted(false);
    }
  }, [isMuted]);

  const toggleMute = useCallback(() => {
    if (!audioRef.current) return;
    if (isMuted) {
      setIsMuted(false);
      audioRef.current.volume = volume;
    } else {
      setIsMuted(true);
      audioRef.current.volume = 0;
    }
  }, [isMuted, volume]);

  const toggleShuffle = useCallback(() => setShuffle((prev) => !prev), []);

  const toggleRepeat = useCallback(() => {
    setRepeatMode((prev) => {
      if (prev === 'none') return 'all';
      if (prev === 'all') return 'one';
      return 'none';
    });
  }, []);

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const clearPlaybackError = useCallback(() => setPlaybackError(null), []);

  const hidePlayer = useCallback(() => {
    wantPlayRef.current = false;
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setIsPlaying(false);
    setIsLoadingAudio(false);
    setPlaybackError(null);
    setIsVisible(false);
  }, []);

  const contextValue = useMemo(
    () => ({
      currentTrack,
      isPlaying,
      isVisible,
      isLoadingAudio,
      playbackError,
      volume,
      isMuted,
      shuffle,
      repeatMode,
      queue,
      queueOpen,
      playTrack,
      togglePlay,
      nextTrack,
      prevTrack,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      toggleRepeat,
      setQueueOpen,
      removeFromQueue,
      clearPlaybackError,
      hidePlayer,
    }),
    [
      currentTrack,
      isPlaying,
      isVisible,
      isLoadingAudio,
      playbackError,
      volume,
      isMuted,
      shuffle,
      repeatMode,
      queue,
      queueOpen,
      playTrack,
      togglePlay,
      nextTrack,
      prevTrack,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      toggleRepeat,
      removeFromQueue,
      clearPlaybackError,
      hidePlayer,
    ]
  );

  const progressStore = useMemo<PlayerProgressStore>(
    () => ({
      subscribe: (listener: () => void) => {
        progressListenersRef.current.add(listener);
        return () => {
          progressListenersRef.current.delete(listener);
        };
      },
      getSnapshot: () => progressSnapshotRef.current,
    }),
    []
  );

  return (
    <PlayerContext.Provider value={contextValue}>
      <PlayerProgressContext.Provider value={progressStore}>
        {children}
      </PlayerProgressContext.Provider>
    </PlayerContext.Provider>
  );
};

export const usePlayer = () => useContext(PlayerContext);
export const usePlayerProgress = (): PlayerProgressSnapshot => {
  const store = useContext(PlayerProgressContext);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
};
