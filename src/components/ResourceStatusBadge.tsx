import React from 'react';
import {
  CheckCircle2,
  Box,
  FlaskConical,
  Ban,
  ShieldCheck,
  Sparkles,
  Music2,
  Clock,
} from 'lucide-react';
import type {
  EmoteResourceState,
  QualityTier,
  SkinResourceState,
} from '../types/cosmetics';

export const QualityTierBadge: React.FC<{
  tier?: QualityTier | string | null;
  compact?: boolean;
}> = ({ tier, compact = false }) => {
  const map: Record<string, { label: string; classes: string; icon: React.ReactNode }> = {
    game_extracted: {
      label: 'Modelo del juego (Paks)',
      classes: 'bg-emerald-950/90 border-emerald-400/60 text-emerald-100',
      icon: <ShieldCheck className="w-3.5 h-3.5 text-emerald-300 shrink-0" />,
    },
    original_authorized: {
      label: 'Original autorizado',
      classes: 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200',
      icon: <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
    },
    external_verified_license: {
      label: 'Externo con licencia verificada',
      classes: 'bg-cyan-950/90 border-cyan-400/50 text-cyan-200',
      icon: <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />,
    },
    external_recreation_authorized: {
      label: 'Recreación externa autorizada',
      classes: 'bg-indigo-950/90 border-indigo-400/50 text-indigo-200',
      icon: <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />,
    },
    alternative_animation: {
      label: 'Animación alternativa',
      classes: 'bg-violet-950/90 border-violet-400/50 text-violet-200',
      icon: <Music2 className="w-3.5 h-3.5 text-violet-400 shrink-0" />,
    },
    demo: {
      label: 'Demostración',
      classes: 'bg-amber-950/90 border-amber-400/50 text-amber-200',
      icon: <FlaskConical className="w-3.5 h-3.5 text-amber-400 shrink-0" />,
    },
    pending: {
      label: 'Pendiente de conseguir',
      classes: 'bg-slate-900/90 border-slate-600 text-slate-300',
      icon: <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />,
    },
  };

  const entry = map[tier || 'pending'] ?? map.pending;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg border font-bold backdrop-blur-md ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } ${entry.classes}`}
    >
      {entry.icon}
      <span>{entry.label}</span>
    </span>
  );
};

interface SkinStatusBadgeProps {
  state: SkinResourceState;
  compact?: boolean;
}

export const SkinStatusBadge: React.FC<SkinStatusBadgeProps> = ({ state, compact = false }) => {
  const config: Record<
    SkinResourceState,
    { label: string; classes: string; icon: React.ReactNode }
  > = {
    original_available: {
      label: 'Modelo 3D original disponible',
      classes: 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200',
      icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
    },
    imported_available: {
      label: 'Modelo 3D importado disponible',
      classes: 'bg-cyan-950/90 border-cyan-400/50 text-cyan-200',
      icon: <Box className="w-3.5 h-3.5 text-cyan-400 shrink-0" />,
    },
    demo: {
      label: 'Modelo de demostración',
      classes: 'bg-amber-950/90 border-amber-400/50 text-amber-200',
      icon: <FlaskConical className="w-3.5 h-3.5 text-amber-400 shrink-0" />,
    },
    unavailable: {
      label: 'Modelo 3D no disponible',
      classes: 'bg-rose-950/90 border-rose-500/50 text-rose-200',
      icon: <Ban className="w-3.5 h-3.5 text-rose-400 shrink-0" />,
    },
  };

  const c = config[state];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg border font-bold backdrop-blur-md ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } ${c.classes}`}
    >
      {c.icon}
      <span>{c.label}</span>
    </span>
  );
};

interface EmoteStatusBadgeProps {
  state: EmoteResourceState;
  compact?: boolean;
}

export const EmoteStatusBadge: React.FC<EmoteStatusBadgeProps> = ({ state, compact = false }) => {
  const config: Record<
    EmoteResourceState,
    { label: string; classes: string; icon: React.ReactNode }
  > = {
    original_available: {
      label: 'Animación original disponible',
      classes: 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200',
      icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
    },
    imported_available: {
      label: 'Animación importada disponible',
      classes: 'bg-cyan-950/90 border-cyan-400/50 text-cyan-200',
      icon: <Box className="w-3.5 h-3.5 text-cyan-400 shrink-0" />,
    },
    demo: {
      label: 'Animación de demostración',
      classes: 'bg-amber-950/90 border-amber-400/50 text-amber-200',
      icon: <FlaskConical className="w-3.5 h-3.5 text-amber-400 shrink-0" />,
    },
    unavailable: {
      label: 'Animación no disponible',
      classes: 'bg-rose-950/90 border-rose-500/50 text-rose-200',
      icon: <Ban className="w-3.5 h-3.5 text-rose-400 shrink-0" />,
    },
  };

  const c = config[state];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg border font-bold backdrop-blur-md ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } ${c.classes}`}
    >
      {c.icon}
      <span>{c.label}</span>
    </span>
  );
};

export const ModelOriginBadge: React.FC<{
  origin?: string | null;
  stale?: boolean;
  reason?: string | null;
  compact?: boolean;
}> = ({ origin, stale = false, reason, compact = false }) => {
  if (!origin) return null;
  const map: Record<string, { label: string; classes: string }> = {
    game_asset: {
      label: 'Asset del juego (glTF)',
      classes: 'bg-emerald-950/90 border-emerald-400/60 text-emerald-200',
    },
    same_build_cache: {
      label: 'Caché misma build',
      classes: 'bg-emerald-950/80 border-emerald-500/40 text-emerald-300',
    },
    previous_build_outdated: {
      label: 'Asset del juego (desactualizado)',
      classes: 'bg-amber-950/90 border-amber-400/50 text-amber-200',
    },
    external_fallback: {
      label: 'Externo (respaldo)',
      classes: 'bg-cyan-950/90 border-cyan-400/50 text-cyan-200',
    },
    non_modelable: {
      label: 'No modelable',
      classes: 'bg-slate-900/90 border-slate-600 text-slate-300',
    },
    unavailable: {
      label: 'Sin modelo 3D',
      classes: 'bg-rose-950/90 border-rose-500/50 text-rose-200',
    },
  };
  const cfg = map[origin] ?? {
    label: stale ? 'Desactualizado' : origin,
    classes: 'bg-slate-900/90 border-slate-700 text-slate-300',
  };
  return (
    <span
      title={reason || undefined}
      className={`inline-flex items-center gap-1 rounded-lg border font-bold backdrop-blur-md ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } ${cfg.classes}`}
    >
      <span>{cfg.label}</span>
    </span>
  );
};
