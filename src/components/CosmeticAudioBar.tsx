import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, Play, Pause, Loader2, Music2 } from 'lucide-react';
import type { CosmeticItem, ExportedAudioTrack } from '../types/cosmetics';
import { isTauriRuntime, tauriApi } from '../services/tauriApi';
import { notifyForegroundAudioStart } from '../three/captureEngine';

interface CosmeticAudioBarProps {
  cosmetic: CosmeticItem | null;
  autoPlay?: boolean;
  compact?: boolean;
}

/**
 * Plays 100% genuine original Fortnite game audio extracted from installed paks
 * (Lobby Music Packs, Pickaxe swings/impacts, Glider deploy/glide/close, Toy SFX,
 * Emote music, and Skins with built-in emotes or reactive sounds).
 */
export const CosmeticAudioBar: React.FC<CosmeticAudioBarProps> = ({
  cosmetic,
  autoPlay = false,
  compact = false,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [tracks, setTracks] = useState<ExportedAudioTrack[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.75);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const stopAudio = () => {
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
    setPlaying(false);
    setCurrentTime(0);
  };

  useEffect(() => {
    let cancelled = false;
    stopAudio();
    setTracks([]);
    setSelectedIdx(0);
    setDuration(0);

    if (!cosmetic || !isTauriRuntime()) return;
    // Skip 2D-only silent types like loadingscreen / spray / emoji / wrap / banner
    if (['loadingscreen', 'spray', 'emoji', 'wrap', 'banner'].includes(cosmetic.typeValue)) {
      return;
    }

    setLoading(true);
    tauriApi
      .resolveCosmeticAudio(cosmetic.id)
      .then(async (res) => {
        if (cancelled) return;
        const list = res.tracks || [];
        setTracks(list);
        if (list.length > 0 && autoPlay) {
          await playTrack(list[0], 0, () => cancelled);
        }
      })
      .catch(() => {
        if (!cancelled) setTracks([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      stopAudio();
    };
  }, [cosmetic?.id]);

  useEffect(() => {
    const a = audioRef.current;
    if (a) {
      a.volume = muted ? 0 : volume;
    }
  }, [volume, muted]);

  const playTrack = async (
    track: ExportedAudioTrack,
    idx: number,
    isCancelled?: () => boolean
  ) => {
    try {
      setSelectedIdx(idx);
      const url = await tauriApi.readLocalAudioBlobUrl(track.audioPath, track.format);
      if (isCancelled?.()) return;

      if (!audioRef.current) {
        const a = new Audio();
        a.addEventListener('timeupdate', () => setCurrentTime(a.currentTime));
        a.addEventListener('loadedmetadata', () => {
          if (Number.isFinite(a.duration)) setDuration(a.duration);
        });
        a.addEventListener('ended', () => {
          if (!a.loop) setPlaying(false);
        });
        audioRef.current = a;
      }

      const a = audioRef.current;
      a.pause();
      a.src = url;
      a.loop = track.looping || track.role === 'music';
      a.volume = muted ? 0 : volume;
      a.currentTime = 0;
      setDuration(track.duration || 0);
      notifyForegroundAudioStart('cosmetic-audio-bar');
      await a.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const togglePlayPause = async () => {
    if (tracks.length === 0) return;
    const activeTrack = tracks[selectedIdx] ?? tracks[0];
    const a = audioRef.current;
    if (a && a.src && !a.paused) {
      a.pause();
      setPlaying(false);
    } else if (a && a.src && a.paused && a.currentTime > 0 && a.currentTime < (a.duration || 1)) {
      try {
        notifyForegroundAudioStart('cosmetic-audio-bar');
        await a.play();
        setPlaying(true);
      } catch {
        await playTrack(activeTrack, selectedIdx);
      }
    } else {
      await playTrack(activeTrack, selectedIdx);
    }
  };

  const handleScrub = (sec: number) => {
    const a = audioRef.current;
    if (a && Number.isFinite(sec)) {
      a.currentTime = sec;
      setCurrentTime(sec);
    }
  };

  if (!cosmetic) return null;

  if (loading) {
    return compact ? (
      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900/90 border border-slate-700 text-[11px] text-slate-400">
        <Loader2 className="w-3 h-3 animate-spin text-cyan-400" />
        <span>Audio...</span>
      </span>
    ) : (
      <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center gap-2 text-xs text-slate-400">
        <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
        <span>Extrayendo audio original desde los archivos de Fortnite...</span>
      </div>
    );
  }

  if (tracks.length === 0) {
    return null;
  }

  const activeTrack = tracks[selectedIdx] ?? tracks[0];

  if (compact) {
    return (
      <div className="flex items-center gap-1 bg-slate-950/90 border border-violet-500/40 rounded-xl p-1 backdrop-blur-md">
        <button
          onClick={togglePlayPause}
          className="px-2 py-1 rounded-lg bg-violet-500/25 hover:bg-violet-500/40 text-violet-100 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          title={`Reproducir audio original: ${activeTrack.label}`}
        >
          {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          <span>{playing ? 'Pausar' : activeTrack.label}</span>
        </button>
        {tracks.length > 1 && (
          <select
            value={selectedIdx}
            onChange={(e) => {
              const next = parseInt(e.target.value, 10);
              playTrack(tracks[next], next);
            }}
            className="bg-slate-900 border border-slate-700 rounded-lg px-1.5 py-1 text-[11px] text-slate-200 max-w-[130px] cursor-pointer"
            title="Elegir sonido original del cosmético"
          >
            {tracks.map((t, i) => (
              <option key={`${t.name}-${i}`} value={i}>
                {tracks.filter((x) => x.label === t.label).length > 1
                  ? `${t.label} #${i + 1}`
                  : t.label}
              </option>
            ))}
          </select>
        )}
        <button
          onClick={() => setMuted((m) => !m)}
          className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
          title={muted ? 'Activar sonido' : 'Silenciar'}
        >
          {muted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5 text-cyan-400" />}
        </button>
      </div>
    );
  }

  return (
    <div className="p-3.5 rounded-xl bg-slate-900/90 border border-violet-500/35 space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs font-bold text-violet-200">
          <Music2 className="w-4 h-4 text-violet-400" />
          <span>Audio original del juego ({tracks.length} pista{tracks.length === 1 ? '' : 's'})</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setMuted((m) => !m)}
            className="p-1 rounded-lg bg-slate-950 border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
            title={muted ? 'Activar volumen' : 'Silenciar'}
          >
            {muted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5 text-cyan-400" />}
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
            className="w-20 accent-violet-400 cursor-pointer"
          />
        </div>
      </div>

      {/* Play + Scrubber */}
      <div className="flex items-center gap-2.5">
        <button
          onClick={togglePlayPause}
          className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-violet-500 to-cyan-500 hover:from-violet-400 hover:to-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          <span>{playing ? 'Pausar' : 'Escuchar'}</span>
        </button>

        <span className="text-[11px] font-mono text-cyan-300 w-10 text-right shrink-0">
          {currentTime.toFixed(1)}s
        </span>
        <input
          type="range"
          min={0}
          max={Math.max(0.1, duration || activeTrack.duration || 1)}
          step={0.05}
          value={Math.min(currentTime, duration || activeTrack.duration || 1)}
          onChange={(e) => handleScrub(parseFloat(e.target.value))}
          className="flex-1 accent-violet-400 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
        />
        <span className="text-[11px] font-mono text-slate-400 w-10 shrink-0">
          {(duration || activeTrack.duration || 0).toFixed(1)}s
        </span>
      </div>

      {/* Track switcher pills when cosmetic has multiple genuine sounds */}
      {tracks.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {tracks.map((tr, i) => {
            const dupCount = tracks.filter((x) => x.label === tr.label).length;
            const title = dupCount > 1 ? `${tr.label} #${i + 1}` : tr.label;
            return (
              <button
                key={`${tr.name}-${i}`}
                onClick={() => playTrack(tr, i)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-all cursor-pointer ${
                  selectedIdx === i && playing
                    ? 'bg-violet-500/30 border-violet-400 text-white'
                    : selectedIdx === i
                      ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                      : 'bg-slate-950/80 border-slate-700 text-slate-300 hover:border-slate-500'
                }`}
              >
                {title} ({tr.duration.toFixed(1)}s)
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
