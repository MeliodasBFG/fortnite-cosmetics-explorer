import React, { useEffect, useState } from 'react';
import {
  X,
  Heart,
  Tag,
  Layers,
  Calendar,
  Hash,
  FolderOpen,
  Clapperboard,
  CheckCircle2,
  ShieldAlert,
  Sparkles,
  Box,
  Image as ImageIcon,
  Crosshair,
  Car,
  Music2,
} from 'lucide-react';
import { getRarityPalette, type CosmeticItem, type CosmeticVariant } from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { SkinViewer3D } from './SkinViewer3D';
import { ContrailViewer3D } from './ContrailViewer3D';
import { CosmeticAudioBar } from './CosmeticAudioBar';

interface CosmeticDetailModalProps {
  item: CosmeticItem | null;
  onClose: () => void;
  onToggleFavorite: (item: CosmeticItem) => void;
  onSendToStudio?: (item: CosmeticItem) => void;
  onPlayBackgroundMusic?: (item: CosmeticItem) => void;
  onAssetLinked?: () => void;
  onNotify?: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
}

const WRAP_PREVIEW_TARGETS = [
  { key: 'rifle', label: 'Rifle de asalto' },
  { key: 'shotgun', label: 'Escopeta' },
  { key: 'pistol', label: 'Pistola' },
  { key: 'vehicle', label: 'Vehículo' },
] as const;

export const CosmeticDetailModal: React.FC<CosmeticDetailModalProps> = ({
  item,
  onClose,
  onToggleFavorite,
  onSendToStudio,
  onPlayBackgroundMusic,
  onAssetLinked,
  onNotify,
}) => {
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string>>({});
  const [resolvedVariants, setResolvedVariants] = useState<CosmeticVariant[]>([]);
  const [loadingVariants, setLoadingVariants] = useState(false);
  const [wrapTarget, setWrapTarget] = useState<'rifle' | 'shotgun' | 'pistol' | 'vehicle'>('rifle');
  const [companionEmoteNonce, setCompanionEmoteNonce] = useState(0);
  const isModelable3D = Boolean(
    item &&
      (item.typeValue === 'wrap' ||
        (item.modelability !== 'non_modelable' &&
          ['outfit', 'backpack', 'pet', 'petcarrier', 'pickaxe', 'glider', 'shoe', 'toy', 'sidekick', 'sprite'].includes(
            item.typeValue
          )))
  );
  const isContrail = item?.typeValue === 'contrail';
  const has3DPreview = isModelable3D || isContrail;
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d');

  useEffect(() => {
    let cancelled = false;
    setSelectedVariants({});
    setCompanionEmoteNonce(0);
    setViewMode(has3DPreview ? '3d' : '2d');
    if (!item) {
      setResolvedVariants([]);
      return;
    }
    if (item.variants && item.variants.length > 0) {
      setResolvedVariants(item.variants);
      setLoadingVariants(false);
      return;
    }
    setResolvedVariants([]);
    setLoadingVariants(true);
    tauriApi
      .getCosmeticVariants(item.id)
      .then((vars) => {
        if (!cancelled) setResolvedVariants(vars || []);
      })
      .catch(() => {
        if (!cancelled) setResolvedVariants([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingVariants(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item?.id, isModelable3D]);

  if (!item) return null;

  const activeVariantTags = Object.entries(selectedVariants).map(([channel, tag]) => {
    const ch = channel.split('.').pop() || channel;
    return `${ch}:${tag}`;
  });
  const activeVariantMeta = (() => {
    let img: string | null = null;
    const names: string[] = [];
    for (const v of resolvedVariants) {
      const tag = selectedVariants[v.channel];
      if (!tag) continue;
      const opt = v.options.find((o) => o.tag === tag);
      if (opt) {
        if (opt.image) img = opt.image;
        names.push(opt.name || opt.tag);
      }
    }
    return { img, label: names.length > 0 ? names.join(' + ') : null };
  })();

  const palette = getRarityPalette(item.rarityValue, item.seriesColors);
  const mainImage =
    activeVariantMeta.img || item.featuredUrl || item.iconUrl || item.smallIconUrl;

  const handleLinkLocal3D = async () => {
    try {
      const filePath = await tauriApi.pick3DModelFile(
        `Vincular modelo 3D autorizado (.glb/.gltf/.fbx) a ${item.name}`
      );
      if (!filePath) return;
      const kind =
        item.typeValue === 'emote'
          ? 'emote_animation'
          : item.typeValue === 'outfit'
            ? 'skin_model'
            : 'prop_model';
      await tauriApi.registerLocal3DAsset(filePath, kind, item.id, item.name);
      onNotify?.(
        'Recurso 3D vinculado',
        `Se asoció el archivo local autorizado a "${item.name}".`,
        'success'
      );
      onAssetLinked?.();
    } catch (err) {
      onNotify?.('Error vinculando modelo 3D', String(err), 'error');
    }
  };

  const seriesSourceLabel =
    item.seriesSource === 'api_series'
      ? 'Serie oficial de Fortnite-API'
      : item.seriesSource === 'verified_set'
        ? 'Conjunto oficial verificado'
        : 'Sin serie oficial identificada';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-2xl gaming-panel border shadow-2xl"
        style={{ borderColor: palette.border }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="p-5 flex items-start justify-between gap-4 border-b border-slate-800/80"
          style={{ background: palette.gradient }}
        >
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full"
                style={{ backgroundColor: palette.badgeBg, color: palette.accentHex }}
              >
                {item.seriesCategory}
              </span>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-950/60 text-slate-300 border border-white/10">
                {item.typeDisplay || item.typeValue}
              </span>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-950/60 text-slate-300 border border-white/10">
                {item.rarityDisplay || item.rarityValue}
              </span>
            </div>
            <h2 className="text-2xl font-extrabold text-white mt-2">{item.name}</h2>
            {item.nameEn && item.nameEn.toLowerCase() !== item.name.toLowerCase() && (
              <p className="text-xs text-slate-300 mt-0.5">Nombre original (EN): {item.nameEn}</p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onToggleFavorite(item)}
              className={`p-2 rounded-xl border transition-all cursor-pointer ${
                item.isFavorite
                  ? 'bg-rose-500/25 border-rose-400/50 text-rose-300'
                  : 'bg-slate-900/70 border-slate-700 text-slate-300 hover:text-white'
              }`}
              title="Favorito"
            >
              <Heart className={`w-5 h-5 ${item.isFavorite ? 'fill-current' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-900/70 border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 grid grid-cols-1 md:grid-cols-12 gap-6">
          {/* 3D Model Viewer / 2D Preview */}
          <div className="md:col-span-6 flex flex-col gap-3">
            {has3DPreview && (
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setViewMode('3d')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer ${
                    viewMode === '3d'
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                >
                  <Box className="w-3.5 h-3.5" />
                  <span>{isContrail ? 'Animación 3D (caída libre)' : 'Modelo 3D del juego'}</span>
                </button>
                <button
                  onClick={() => setViewMode('2d')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer ${
                    viewMode === '2d'
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Vista previa 2D</span>
                </button>
              </div>
            )}

            {isModelable3D && item.typeValue === 'wrap' && viewMode === '3d' && (
              <div className="flex items-center gap-1.5 flex-wrap p-2 rounded-xl bg-slate-900/90 border border-cyan-500/30">
                <span className="text-[11px] font-bold text-cyan-300 mr-1 flex items-center gap-1">
                  <Crosshair className="w-3.5 h-3.5" />
                  Aplicar sobre:
                </span>
                {WRAP_PREVIEW_TARGETS.map((t) => (
                  <button
                    key={t.key}
                    onClick={() => setWrapTarget(t.key)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all flex items-center gap-1 cursor-pointer ${
                      wrapTarget === t.key
                        ? 'bg-cyan-500/25 border-cyan-400 text-white'
                        : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-white'
                    }`}
                  >
                    {t.key === 'vehicle' && <Car className="w-3 h-3" />}
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            )}

            {isContrail && viewMode === '3d' ? (
              <ContrailViewer3D contrail={item} />
            ) : isModelable3D && viewMode === '3d' ? (
              <div className="h-[430px] w-full">
                <SkinViewer3D
                  skin={item}
                  selectedVariantTags={
                    item.typeValue === 'wrap'
                      ? [`wrap_target:${wrapTarget}`]
                      : activeVariantTags
                  }
                  companionEmoteTrigger={companionEmoteNonce}
                  hideAudioBar
                  onAssetLinked={onAssetLinked}
                  onNotify={onNotify}
                />
              </div>
            ) : (
              <div className="aspect-square rounded-2xl bg-slate-950/80 border border-slate-800 flex items-center justify-center overflow-hidden p-4 relative">
                {mainImage ? (
                  <img
                    src={mainImage}
                    alt={item.name}
                    className="w-full h-full object-contain drop-shadow-2xl"
                  />
                ) : (
                  <Sparkles className="w-16 h-16 text-slate-700" />
                )}
                {activeVariantMeta.label && (
                  <div className="absolute bottom-2 left-2 right-2 text-center text-xs font-semibold bg-slate-950/85 border border-cyan-500/30 text-cyan-200 py-1 px-2 rounded-lg">
                    Estilo: {activeVariantMeta.label}
                  </div>
                )}
              </div>
            )}

            {/* Original Fortnite Game Audio (Music Packs, Pickaxes, Gliders, Contrails, Emotes, Toys, Skins) */}
            <CosmeticAudioBar
              cosmetic={item}
              autoPlay={item.typeValue === 'music' || item.typeValue === 'contrail'}
            />

            {/* Action buttons */}
            <div className="flex flex-col gap-2">
              {item.typeValue === 'music' && onPlayBackgroundMusic && (
                <button
                  onClick={() => onPlayBackgroundMusic(item)}
                  className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 text-xs font-black flex items-center justify-center gap-2 shadow-lg cursor-pointer"
                >
                  <Music2 className="w-4 h-4" />
                  <span>Poner como Música de Sala en segundo plano</span>
                </button>
              )}

              {['outfit', 'emote', 'backpack', 'pet', 'petcarrier', 'pickaxe', 'shoe', 'glider', 'sidekick'].includes(
                item.typeValue
              ) &&
                onSendToStudio && (
                  <button
                    onClick={() => {
                      onSendToStudio(item);
                      onClose();
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-600 hover:from-violet-500 hover:to-cyan-500 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-lg cursor-pointer"
                  >
                    <Clapperboard className="w-4 h-4" />
                    <span>
                      {item.typeValue === 'outfit' || item.typeValue === 'emote'
                        ? 'Abrir en Taquilla 3D / Estudio'
                        : 'Equipar en Taquilla Completa 3D'}
                    </span>
                  </button>
                )}

              <button
                onClick={handleLinkLocal3D}
                className="w-full py-2 px-4 rounded-xl bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <FolderOpen className="w-4 h-4 text-cyan-400" />
                <span>Vincular archivo 3D local (.glb / .gltf / .fbx)</span>
              </button>
            </div>
          </div>

          {/* Metadata & Variants */}
          <div className="md:col-span-6 space-y-4">
            {item.description && (
              <p className="text-sm text-slate-300 leading-relaxed italic border-l-2 border-cyan-500/50 pl-3">
                "{item.description}"
              </p>
            )}

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="flex items-center gap-1.5 text-slate-400 mb-1">
                  <Hash className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Identificador interno</span>
                </div>
                <code className="text-slate-100 font-mono text-[11px] break-all">{item.id}</code>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="flex items-center gap-1.5 text-slate-400 mb-1">
                  <Tag className="w-3.5 h-3.5 text-violet-400" />
                  <span>Conjunto</span>
                </div>
                <div className="text-slate-100 font-semibold">
                  {item.setValue || 'Sin conjunto'}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="flex items-center gap-1.5 text-slate-400 mb-1">
                  <Calendar className="w-3.5 h-3.5 text-amber-400" />
                  <span>Temporada de introducción</span>
                </div>
                <div className="text-slate-100 font-semibold">
                  {item.introText ||
                    (item.introChapter
                      ? `Capítulo ${item.introChapter} - Temporada ${item.introSeason ?? '?'}`
                      : 'No especificada')}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                <div className="flex items-center gap-1.5 text-slate-400 mb-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Origen de la serie</span>
                </div>
                <div className="text-slate-100 font-semibold">{seriesSourceLabel}</div>
              </div>
            </div>

            {/* Local 3D asset status */}
            <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 text-xs">
              {item.localAssetPath ? (
                <div className="flex items-start gap-2 text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-semibold">
                      Modelo 3D autorizado vinculado (.{item.localAssetFormat})
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      {item.localAssetPath}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2 text-slate-400">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-cyan-400" />
                  <div>
                    {isModelable3D
                      ? 'El modelo 3D se extrae automáticamente en caché local desde tus archivos de Fortnite al abrir la vista 3D.'
                      : item.typeValue === 'contrail'
                        ? 'Las estelas son efectos de partículas Niagara en caída libre (sin malla 3D estática).'
                        : 'Este cosmético es un elemento 2D/audio y no dispone de malla 3D en el juego.'}
                  </div>
                </div>
              )}
            </div>

            {/* Multi-Channel Variants / Phases / Styles */}
            {(resolvedVariants.length > 0 || loadingVariants) && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                    <Layers className="w-4 h-4 text-cyan-400" />
                    <span>Estilos, fases y variantes</span>
                  </div>
                  {activeVariantTags.length > 0 && (
                    <button
                      onClick={() => setSelectedVariants({})}
                      className="px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-cyan-200 font-semibold cursor-pointer"
                    >
                      Restablecer base
                    </button>
                  )}
                </div>

                {loadingVariants && resolvedVariants.length === 0 ? (
                  <div className="text-xs text-slate-400">
                    Inspeccionando estilos y variantes desde los archivos del juego...
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                    {resolvedVariants.map((variant, idx) => {
                      const activeTag = selectedVariants[variant.channel];
                      const isCompanionEmoteChannel =
                        item.typeValue === 'sidekick' &&
                        (variant.channel.toLowerCase().includes('emote') ||
                          (variant.type || '').toLowerCase().includes('gesto'));
                      return (
                        <div
                          key={`${variant.channel}-${idx}`}
                          className="p-3 rounded-xl bg-slate-900/70 border border-slate-800"
                        >
                          <div className="text-[11px] font-semibold text-slate-400 mb-2">
                            {variant.type || variant.channel} ({variant.options.length})
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {variant.options.map((opt) => {
                              const isSelected = activeTag === opt.tag;
                              return (
                                <button
                                  key={opt.tag}
                                  onClick={() => {
                                    if (isCompanionEmoteChannel) {
                                      setViewMode('3d');
                                      if (variant.options.length > 1) {
                                        setSelectedVariants((prev) => ({
                                          ...prev,
                                          [variant.channel]: opt.tag,
                                        }));
                                      }
                                      setCompanionEmoteNonce((n) => n + 1);
                                      return;
                                    }
                                    setSelectedVariants((prev) => {
                                      const next = { ...prev };
                                      if (isSelected) delete next[variant.channel];
                                      else next[variant.channel] = opt.tag;
                                      return next;
                                    });
                                  }}
                                  className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs transition-all cursor-pointer ${
                                    isCompanionEmoteChannel
                                      ? 'bg-violet-500/20 border-violet-400/60 text-violet-100 hover:bg-violet-500/35 font-semibold'
                                      : isSelected
                                        ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100 font-semibold'
                                        : 'bg-slate-950/70 border-slate-700/80 text-slate-300 hover:border-slate-500'
                                  }`}
                                >
                                  {opt.image && (
                                    <img
                                      src={opt.image}
                                      alt={opt.name || opt.tag}
                                      className="w-5 h-5 rounded object-cover"
                                    />
                                  )}
                                  {isCompanionEmoteChannel && (
                                    <Sparkles className="w-3.5 h-3.5 text-pink-300 shrink-0" />
                                  )}
                                  <span>{opt.name || opt.tag}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
