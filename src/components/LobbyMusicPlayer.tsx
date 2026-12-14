import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Music2,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Volume2,
  VolumeX,
  ListMusic,
  ChevronDown,
  ChevronUp,
  Search,
  Loader2,
  Disc3,
} from 'lucide-react';
import type { CosmeticItem } from '../types/cosmetics';
import { isTauriRuntime, tauriApi } from '../services/tauriApi';

interface LobbyMusicPlayerProps {
  requestedTrack: CosmeticItem | null;
  requestedNonce: number;
  onNotify?: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const CDN_ONLY_STORAGE_KEY = 'fn_lobby_music_cdn_only_v1';

function loadCdnOnlySet(): Set<string> {
  try {
    const raw = window.localStorage.getItem(CDN_ONLY_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === 'string'));
    }
  } catch {
    // ignore
  }
  return new Set();
}

function saveCdnOnlySet(set: Set<string>): void {
  try {
    window.localStorage.setItem(CDN_ONLY_STORAGE_KEY, JSON.stringify(Array.from(set)));
  } catch {
    // ignore
  }
}

export const LobbyMusicPlayer: React.FC<LobbyMusicPlayerProps> = ({
  requestedTrack,
  requestedNonce,
  onNotify,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const [tracks, setTracks] = useState<CosmeticItem[]>([]);
  const [cdnOnlyIds, setCdnOnlyIds] = useState<Set<string>>(() => loadCdnOnlySet());
  const cdnOnlyRef = useRef<Set<string>>(cdnOnlyIds);
  cdnOnlyRef.current = cdnOnlyIds;
  const [currentTrack, setCurrentTrack] = useState<CosmeticItem | null>(null);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pausedByForeground, setPausedByForeground] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeatOne, setRepeatOne] = useState(true);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.45);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [queueOpen, setQueueOpen] = useState(false);
  const [minimized, setMinimized] = useState(true);
  const [queueQuery, setQueueQuery] = useState('');

  const playNextRef = useRef<() => void>(() => {});
  const repeatOneRef = useRef(repeatOne);
  repeatOneRef.current = repeatOne;

  const markCdnOnly = (id: string) => {
    setCdnOnlyIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      cdnOnlyRef.current = next;
      saveCdnOnlySet(next);
      return next;
    });
  };

  // Load real Fortnite MusicPack catalog on mount AND whenever the pipeline resolves a new build/scan
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const fetchMusicCatalog = () => {
      tauriApi
        .searchCosmetics({
          cosmeticType: 'music',
          sortBy: 'newest',
          limit: 350,
        })
        .then((res) => {
          if (active) setTracks(res.items || []);
        })
        .catch(() => {});
    };

    fetchMusicCatalog();
    let unlistenPipeline: (() => void) | undefined;
    tauriApi
      .onPipelineResolved(() => {
        // Clear cached CDN-only list when a new Fortnite build finishes resolving
        const empty = new Set<string>();
        cdnOnlyRef.current = empty;
        setCdnOnlyIds(empty);
        saveCdnOnlySet(empty);
        fetchMusicCatalog();
      })
      .then((fn) => {
        if (active) unlistenPipeline = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      unlistenPipeline?.();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
      }
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  // Place locally playable pak tracks ahead of known CDN-only Jam Track MusicPacks
  const orderedTracks = useMemo(() => {
    if (cdnOnlyIds.size === 0) return tracks;
    const local: CosmeticItem[] = [];
    const cdn: CosmeticItem[] = [];
    for (const tr of tracks) {
      if (cdnOnlyIds.has(tr.id)) cdn.push(tr);
      else local.push(tr);
    }
    return [...local, ...cdn];
  }, [tracks, cdnOnlyIds]);

  const orderedTracksRef = useRef<CosmeticItem[]>(orderedTracks);
  orderedTracksRef.current = orderedTracks;

  // Auto-pause lobby music whenever foreground emote/cosmetic audio plays
  useEffect(() => {
    const handler = () => {
      const a = audioRef.current;
      if (a && !a.paused) {
        a.pause();
        setPlaying(false);
        setPausedByForeground(true);
      }
    };
    window.addEventListener('fn-foreground-audio-start', handler);
    return () => window.removeEventListener('fn-foreground-audio-start', handler);
  }, []);

  useEffect(() => {
    const a = audioRef.current;
    if (a) {
      a.volume = muted ? 0 : volume;
      a.loop = repeatOne;
    }
  }, [volume, muted, repeatOne]);

  const startMusicPack = async (
    item: CosmeticItem,
    options?: { autoSkipEmpty?: boolean; direction?: 1 | -1; maxAttempts?: number }
  ) => {
    if (!isTauriRuntime()) return;
    const autoSkipEmpty = options?.autoSkipEmpty ?? true;
    const direction = options?.direction ?? 1;
    const maxAttempts = options?.maxAttempts ?? 16;

    setMinimized(false);
    setPausedByForeground(false);
    setLoadingAudio(true);

    try {
      const listSnapshot = orderedTracksRef.current;
      const startIdx = listSnapshot.findIndex((t) => t.id === item.id);
      let candidate: CosmeticItem | undefined = item;
      let skippedNames: string[] = [];

      for (let attempt = 0; attempt < maxAttempts && candidate; attempt++) {
        setCurrentTrack(candidate);
        const res = await tauriApi.resolveCosmeticAudio(candidate.id);
        const audioList = res.tracks || [];

        if (audioList.length > 0) {
          const best = audioList.find((t) => t.role === 'music') || audioList[0];
          const blobUrl = await tauriApi.readLocalAudioBlobUrl(best.audioPath, best.format);

          if (blobUrlRef.current && blobUrlRef.current !== blobUrl) {
            URL.revokeObjectURL(blobUrlRef.current);
          }
          blobUrlRef.current = blobUrl;

          if (!audioRef.current) {
            const a = new Audio();
            a.addEventListener('timeupdate', () => setCurrentTime(a.currentTime));
            a.addEventListener('loadedmetadata', () => {
              if (Number.isFinite(a.duration)) setDuration(a.duration);
            });
            a.addEventListener('ended', () => {
              if (!repeatOneRef.current) {
                playNextRef.current();
              }
            });
            audioRef.current = a;
          }

          const a = audioRef.current;
          a.pause();
          a.src = blobUrl;
          a.loop = repeatOneRef.current;
          a.volume = muted ? 0 : volume;
          a.currentTime = 0;
          setDuration(best.duration || 0);
          await a.play();
          setPlaying(true);

          if (skippedNames.length > 0) {
            onNotify?.(
              `Reproduciendo "${candidate.name}"`,
              `"${skippedNames[0]}" es un Jam Track en streaming desde servidores de Epic (sin archivo local en los paks); se avanzó automáticamente a una pista local.`,
              'info'
            );
          }
          return;
        }

        // No local pak audio found for this MusicPack (typically a Festival Jam Track streamed from Epic CDN)
        markCdnOnly(candidate.id);
        skippedNames.push(candidate.name);

        if (!autoSkipEmpty || listSnapshot.length <= 1) {
          onNotify?.(
            'Pista en streaming CDN (sin audio local)',
            `"${candidate.name}" es una pista de Festival que Epic transmite por streaming en línea y no está almacenada dentro de los archivos locales del juego.`,
            'warning'
          );
          setPlaying(false);
          return;
        }

        const baseIdx = startIdx >= 0 ? startIdx : 0;
        const nextIdx =
          (baseIdx + direction * (attempt + 1) + listSnapshot.length * 10) % listSnapshot.length;
        const nextCandidate = listSnapshot[nextIdx];
        if (!nextCandidate || nextCandidate.id === item.id) break;
        candidate = nextCandidate;
      }

      onNotify?.(
        'Sin pistas locales reproducibles',
        'No se encontró una pista de música local extraíble en los paks actuales. Prueba a buscar pistas clásicas (OG, Coral Chorus, Electro Swing...).',
        'warning'
      );
      setPlaying(false);
    } catch (err) {
      setPlaying(false);
      onNotify?.('Error reproduciendo música de sala', String(err), 'error');
    } finally {
      setLoadingAudio(false);
    }
  };

  // Trigger playback when user clicks "Poner de fondo" anywhere in the app
  useEffect(() => {
    if (requestedTrack && requestedNonce > 0) {
      void startMusicPack(requestedTrack, { autoSkipEmpty: true, direction: 1 });
    }
  }, [requestedTrack?.id, requestedNonce]);

  const playNext = () => {
    const list = orderedTracksRef.current;
    if (list.length === 0) return;
    if (shuffle) {
      const playable = list.filter((t) => !cdnOnlyRef.current.has(t.id));
      const pool = playable.length > 0 ? playable : list;
      const next = pool[Math.floor(Math.random() * pool.length)];
      if (next) void startMusicPack(next, { autoSkipEmpty: true, direction: 1 });
      return;
    }
    const idx = currentTrack ? list.findIndex((t) => t.id === currentTrack.id) : -1;
    const next = list[(idx + 1) % list.length];
    if (next) void startMusicPack(next, { autoSkipEmpty: true, direction: 1 });
  };
  playNextRef.current = playNext;

  const playPrev = () => {
    const list = orderedTracksRef.current;
    if (list.length === 0) return;
    const idx = currentTrack ? list.findIndex((t) => t.id === currentTrack.id) : 0;
    const prev = list[(idx - 1 + list.length) % list.length];
    if (prev) void startMusicPack(prev, { autoSkipEmpty: true, direction: -1 });
  };

  const togglePlay = async () => {
    if (!currentTrack) {
      const list = orderedTracksRef.current;
      if (list.length > 0) {
        await startMusicPack(list[0], { autoSkipEmpty: true, direction: 1 });
      }
      return;
    }
    const a = audioRef.current;
    if (!a || !a.src) {
      await startMusicPack(currentTrack, { autoSkipEmpty: true, direction: 1 });
      return;
    }
    if (!a.paused) {
      a.pause();
      setPlaying(false);
      setPausedByForeground(false);
    } else {
      try {
        setPausedByForeground(false);
        await a.play();
        setPlaying(true);
      } catch {
        await startMusicPack(currentTrack, { autoSkipEmpty: true, direction: 1 });
      }
    }
  };

  const filteredQueue = useMemo(() => {
    const q = queueQuery.trim().toLowerCase();
    if (!q) return orderedTracks;
    return orderedTracks.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.nameEn.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q)
    );
  }, [orderedTracks, queueQuery]);

  if (tracks.length === 0 && !currentTrack) return null;

  // Compact docked bar when minimized
  if (minimized) {
    return (
      <div className="h-10 px-4 border-t border-slate-800/90 bg-slate-950/95 backdrop-blur-md flex items-center justify-between gap-3 shrink-0 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={togglePlay}
            className="w-6 h-6 rounded-full bg-gradient-to-r from-violet-500 to-cyan-500 text-slate-950 flex items-center justify-center shrink-0 cursor-pointer hover:brightness-110"
            title={playing ? 'Pausar música de sala' : 'Reproducir música de sala'}
          >
            {loadingAudio ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : playing ? (
              <Pause className="w-3.5 h-3.5" />
            ) : (
              <Play className="w-3.5 h-3.5 ml-0.5" />
            )}
          </button>
          <Disc3 className={`w-4 h-4 text-violet-400 shrink-0 ${playing ? 'animate-spin' : ''}`} />
          <span className="text-xs font-semibold text-slate-200 truncate">
            {currentTrack
              ? `Música de Sala: ${currentTrack.name}`
              : `Música de Sala (${tracks.length} pistas originales de Fortnite)`}
          </span>
          {pausedByForeground && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
              Pausada por audio activo
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => {
              setMinimized(false);
              setQueueOpen(true);
            }}
            className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-cyan-300 flex items-center gap-1 cursor-pointer"
          >
            <ListMusic className="w-3.5 h-3.5" />
            <span>Elegir pista</span>
          </button>
          <button
            onClick={() => setMinimized(false)}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            title="Expandir reproductor"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative border-t border-violet-500/30 bg-slate-950/95 backdrop-blur-xl shrink-0 z-30">
      {/* Expandable Music Pack Queue Drawer */}
      {queueOpen && (
        <div className="absolute bottom-full right-4 mb-2 w-[380px] max-w-[92vw] max-h-[380px] rounded-2xl gaming-panel border border-violet-500/40 shadow-2xl flex flex-col overflow-hidden z-40">
          <div className="p-3 border-b border-slate-800 flex items-center justify-between gap-2 bg-slate-950/90">
            <div className="flex items-center gap-2 text-xs font-black text-violet-200">
              <Music2 className="w-4 h-4 text-violet-400" />
              <span>Música de Sala ({filteredQueue.length})</span>
            </div>
            <button
              onClick={() => setQueueOpen(false)}
              className="text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Cerrar
            </button>
          </div>
          <div className="p-2.5 border-b border-slate-800/70">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={queueQuery}
                onChange={(e) => setQueueQuery(e.target.value)}
                placeholder="Buscar música de lobby (OG, Coral Chorus, Electro...)"
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-violet-400"
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredQueue.map((tr) => {
              const isCur = currentTrack?.id === tr.id;
              return (
                <button
                  key={tr.id}
                  onClick={() => startMusicPack(tr)}
                  className={`w-full flex items-center gap-2.5 p-1.5 rounded-xl text-left transition-all cursor-pointer ${
                    isCur
                      ? 'bg-violet-500/25 border border-violet-400/60 text-white'
                      : 'hover:bg-slate-900 border border-transparent text-slate-300'
                  }`}
                >
                  <div className="w-9 h-9 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                    {tr.smallIconUrl || tr.iconUrl ? (
                      <img
                        src={tr.smallIconUrl || tr.iconUrl || ''}
                        alt={tr.name}
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Music2 className="w-4 h-4 text-violet-400" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold truncate">{tr.name}</div>
                    <div className="text-[10px] text-slate-400 truncate">
                      {tr.setValue || tr.rarityDisplay || tr.id}
                    </div>
                  </div>
                  {isCur && playing ? (
                    <span className="text-[10px] font-black text-emerald-300 px-1.5 py-0.5 rounded bg-emerald-500/20">
                      SONANDO
                    </span>
                  ) : cdnOnlyIds.has(tr.id) ? (
                    <span className="text-[10px] font-semibold text-amber-300/80 px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/25">
                      CDN
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Docked Player Row */}
      <div className="px-4 py-2.5 flex items-center justify-between gap-4 flex-wrap">
        {/* Track Info */}
        <div className="flex items-center gap-3 min-w-[200px] max-w-[280px]">
          <div className="w-10 h-10 rounded-xl bg-slate-900 border border-violet-500/40 flex items-center justify-center overflow-hidden shrink-0">
            {currentTrack?.smallIconUrl || currentTrack?.iconUrl ? (
              <img
                src={currentTrack.smallIconUrl || currentTrack.iconUrl || ''}
                alt={currentTrack.name}
                className="w-full h-full object-cover"
              />
            ) : (
              <Disc3 className={`w-5 h-5 text-violet-400 ${playing ? 'animate-spin' : ''}`} />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-black text-white truncate">
              {currentTrack ? currentTrack.name : 'Selecciona música de sala'}
            </div>
            <div className="text-[10px] text-violet-300 truncate">
              {loadingAudio
                ? 'Decodificando RADA original...'
                : pausedByForeground
                  ? 'Pausada (reproducción prioritaria activa)'
                  : currentTrack?.description || 'Audio original extraído de los paks'}
            </div>
          </div>
        </div>

        {/* Transport & Timeline */}
        <div className="flex-1 min-w-[240px] max-w-xl flex flex-col gap-1">
          <div className="flex items-center justify-center gap-2">
            <button
              onClick={() => setShuffle((s) => !s)}
              className={`p-1.5 rounded-lg cursor-pointer ${
                shuffle ? 'text-cyan-300 bg-cyan-500/20' : 'text-slate-400 hover:text-white'
              }`}
              title="Aleatorio"
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={playPrev}
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
              title="Anterior"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              onClick={togglePlay}
              disabled={loadingAudio}
              className="w-8 h-8 rounded-full bg-gradient-to-r from-violet-500 to-cyan-500 hover:from-violet-400 hover:to-cyan-400 text-slate-950 flex items-center justify-center shadow-lg cursor-pointer"
              title={playing ? 'Pausar' : 'Reproducir'}
            >
              {loadingAudio ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : playing ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4 ml-0.5" />
              )}
            </button>
            <button
              onClick={playNext}
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
              title="Siguiente"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              onClick={() => setRepeatOne((r) => !r)}
              className={`p-1.5 rounded-lg cursor-pointer ${
                repeatOne ? 'text-violet-300 bg-violet-500/20' : 'text-slate-400 hover:text-white'
              }`}
              title={repeatOne ? 'Repetir pista en bucle' : 'Avanzar a la siguiente pista'}
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono text-slate-400 w-8 text-right">
              {formatClock(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(1, duration)}
              step={0.5}
              value={Math.min(currentTime, duration || 1)}
              onChange={(e) => {
                const sec = parseFloat(e.target.value);
                if (audioRef.current) {
                  audioRef.current.currentTime = sec;
                  setCurrentTime(sec);
                }
              }}
              className="flex-1 h-1 accent-violet-400 cursor-pointer"
            />
            <span className="text-[10px] font-mono text-slate-400 w-8">
              {formatClock(duration)}
            </span>
          </div>
        </div>

        {/* Volume, Queue & Collapse */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setMuted((m) => !m)}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white cursor-pointer"
          >
            {muted ? (
              <VolumeX className="w-4 h-4 text-rose-400" />
            ) : (
              <Volume2 className="w-4 h-4 text-cyan-400" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const v = parseFloat(e.target.value);
              setVolume(v);
              if (v > 0 && muted) setMuted(false);
            }}
            className="w-20 accent-cyan-400 cursor-pointer"
          />
          <button
            onClick={() => setQueueOpen((o) => !o)}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
              queueOpen
                ? 'bg-violet-500/25 border-violet-400 text-violet-100'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
            }`}
          >
            <ListMusic className="w-3.5 h-3.5" />
            <span>Lista ({tracks.length})</span>
          </button>
          <button
            onClick={() => {
              setQueueOpen(false);
              setMinimized(true);
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            title="Minimizar reproductor"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
