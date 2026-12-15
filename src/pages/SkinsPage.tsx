import React, { useEffect, useState } from 'react';
import {
  Search,
  Layers,
  Heart,
  Clapperboard,
  Info,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  SERIES_CATEGORIES,
  getRarityPalette,
  type CosmeticItem,
  type CosmeticVariant,
} from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { CosmeticCard } from '../components/CosmeticCard';
import { SkinViewer3D } from '../components/SkinViewer3D';
import {
  AdvancedFiltersBar,
  DEFAULT_ADVANCED_FILTERS,
  type AdvancedFilterState,
} from '../components/AdvancedFiltersBar';

interface SkinsPageProps {
  initialQuery?: string;
  initialSeries?: string;
  onToggleFavorite: (item: CosmeticItem) => void;
  onOpenDetail: (item: CosmeticItem) => void;
  onSendToStudio: (skin: CosmeticItem) => void;
  onNotify: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
  refreshToken: number;
}

const PAGE_SIZE = 30;

export const SkinsPage: React.FC<SkinsPageProps> = ({
  initialQuery = '',
  initialSeries = 'all',
  onToggleFavorite,
  onOpenDetail,
  onSendToStudio,
  onNotify,
  refreshToken,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [seriesFilter, setSeriesFilter] = useState(initialSeries || 'all');
  const [sortBy, setSortBy] = useState<'relevance' | 'newest' | 'name_asc' | 'rarity'>('relevance');
  const [advFilters, setAdvFilters] = useState<AdvancedFilterState>(DEFAULT_ADVANCED_FILTERS);
  const [page, setPage] = useState(0);

  const [items, setItems] = useState<CosmeticItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selectedSkin, setSelectedSkin] = useState<CosmeticItem | null>(null);
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string>>({});
  const [resolvedVariants, setResolvedVariants] = useState<CosmeticVariant[]>([]);
  const [loadingVariants, setLoadingVariants] = useState(false);

  useEffect(() => {
    if (initialQuery !== undefined) setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    if (initialSeries) setSeriesFilter(initialSeries);
  }, [initialSeries]);

  useEffect(() => {
    setPage(0);
  }, [query, seriesFilter, sortBy, advFilters]);

  const fetchSkins = () => {
    setLoading(true);
    tauriApi
      .searchCosmetics({
        query: query.trim() || undefined,
        cosmeticType: 'outfit',
        seriesCategory: seriesFilter !== 'all' ? seriesFilter : undefined,
        rarity: advFilters.rarity !== 'all' ? advFilters.rarity : undefined,
        introChapter: advFilters.introChapter !== 'all' ? advFilters.introChapter : undefined,
        introSeason: advFilters.introSeason !== 'all' ? advFilters.introSeason : undefined,
        setQuery: advFilters.setQuery.trim() || undefined,
        hasVariants: advFilters.hasVariants || undefined,
        onlyNew: advFilters.onlyNew || undefined,
        onlyFavorites: advFilters.onlyFavorites || undefined,
        onlyReactive: advFilters.onlyReactive || undefined,
        hasBuiltInEmote: advFilters.hasBuiltInEmote || undefined,
        onlyWithAudio: advFilters.onlyWithAudio || undefined,
        onlyWith3d: advFilters.onlyWith3d || undefined,
        sortBy,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      })
      .then((res) => {
        setItems(res.items);
        setTotal(res.total);
        if (res.items.length > 0 && !selectedSkin) {
          setSelectedSkin(res.items[0]);
        } else if (selectedSkin) {
          const updated = res.items.find((i) => i.id === selectedSkin.id);
          if (updated) setSelectedSkin(updated);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    const t = setTimeout(fetchSkins, 120);
    return () => clearTimeout(t);
  }, [query, seriesFilter, sortBy, advFilters, page, refreshToken]);

  const handleSelectSkin = (skin: CosmeticItem) => {
    setSelectedSkin(skin);
    setSelectedVariants({});
  };

  // Resolve multi-channel variants (SQLite metadata + live Fortnite pak inspection fallback)
  useEffect(() => {
    let cancelled = false;
    if (!selectedSkin) {
      setResolvedVariants([]);
      return;
    }
    if (selectedSkin.variants && selectedSkin.variants.length > 0) {
      setResolvedVariants(selectedSkin.variants);
      setLoadingVariants(false);
      return;
    }
    setResolvedVariants([]);
    setLoadingVariants(true);
    tauriApi
      .getCosmeticVariants(selectedSkin.id)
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
  }, [selectedSkin?.id]);

  const activeVariantTags = Object.entries(selectedVariants).map(([channel, tag]) => {
    const ch = channel.split('.').pop() || channel;
    return `${ch}:${tag}`;
  });

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const palette = selectedSkin
    ? getRarityPalette(selectedSkin.rarityValue, selectedSkin.seriesColors)
    : null;

  return (
    <div className="h-full flex flex-col gap-4 min-h-0">
      {/* Header & Filter Bar */}
      <div className="rounded-2xl gaming-panel p-4 flex flex-wrap items-center gap-3 shrink-0">
        <div className="relative flex-1 min-w-[230px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar skin por nombre real, alias o ID (Spider-Man, Goku, Kratos...)"
            className="w-full pl-10 pr-3 py-2 rounded-xl bg-slate-950/90 border border-slate-700/80 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
        </div>

        <select
          value={seriesFilter}
          onChange={(e) => setSeriesFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-slate-950/90 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
        >
          <option value="all">Todas las series</option>
          {SERIES_CATEGORIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
          className="px-3 py-2 rounded-xl bg-slate-950/90 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
        >
          <option value="relevance">Relevancia / Recientes</option>
          <option value="newest">Más recientes</option>
          <option value="name_asc">Nombre (A-Z)</option>
          <option value="rarity">Rareza</option>
        </select>

        <div className="text-xs text-slate-400 ml-auto font-medium">
          {loading ? 'Buscando...' : `${total.toLocaleString('es-ES')} skins`}
        </div>

        <AdvancedFiltersBar value={advFilters} onChange={setAdvFilters} showAudioToggle={false} />
      </div>

      {/* Main Split: Catalog Grid + 3D Skin Viewer */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-0">
        {/* Left: Skins Grid */}
        <div className="lg:col-span-6 xl:col-span-5 flex flex-col min-h-0 rounded-2xl gaming-panel p-3.5">
          <div className="flex-1 overflow-y-auto pr-1">
            {items.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {items.map((skin) => (
                  <CosmeticCard
                    key={skin.id}
                    item={skin}
                    compact
                    selected={selectedSkin?.id === skin.id}
                    onSelect={handleSelectSkin}
                    onToggleFavorite={onToggleFavorite}
                  />
                ))}
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-center p-8 text-xs text-slate-400">
                No se encontraron skins con los filtros actuales.
              </div>
            )}
          </div>

          {/* Pagination */}
          <div className="pt-3 mt-2 border-t border-slate-800 flex items-center justify-between text-xs">
            <span className="text-slate-400">
              Página {page + 1} de {totalPages}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-700 disabled:opacity-40 text-slate-200 hover:border-cyan-400 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                disabled={page + 1 >= totalPages}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-700 disabled:opacity-40 text-slate-200 hover:border-cyan-400 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Right: 3D Viewer + Skin Metadata & Variants */}
        <div className="lg:col-span-6 xl:col-span-7 flex flex-col gap-3 min-h-0">
          <div className="flex-1 min-h-[360px]">
            <SkinViewer3D
              skin={selectedSkin}
              selectedVariantTags={activeVariantTags}
              onAssetLinked={fetchSkins}
              onNotify={onNotify}
            />
          </div>

          {/* Selected Skin Details & Multi-Channel Variants Strip */}
          {selectedSkin && palette && (
            <div className="rounded-2xl gaming-panel p-4 space-y-3 shrink-0 max-h-64 overflow-y-auto">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-lg font-black text-white">{selectedSkin.name}</h3>
                    <span
                      className="text-[11px] font-bold px-2 py-0.5 rounded-md"
                      style={{ backgroundColor: palette.badgeBg, color: palette.accentHex }}
                    >
                      {selectedSkin.seriesCategory}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>Rareza: <strong className="text-slate-200">{selectedSkin.rarityDisplay}</strong></span>
                    {selectedSkin.setValue && (
                      <span>Conjunto: <strong className="text-slate-200">{selectedSkin.setValue}</strong></span>
                    )}
                    {selectedSkin.introChapter && (
                      <span>
                        Temporada:{' '}
                        <strong className="text-slate-200">
                          Cap. {selectedSkin.introChapter} - Temp. {selectedSkin.introSeason ?? '?'}
                        </strong>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onToggleFavorite(selectedSkin)}
                    className={`p-2 rounded-xl border cursor-pointer ${
                      selectedSkin.isFavorite
                        ? 'bg-rose-500/20 border-rose-400/50 text-rose-300'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                    }`}
                    title="Favorito"
                  >
                    <Heart className={`w-4 h-4 ${selectedSkin.isFavorite ? 'fill-current' : ''}`} />
                  </button>
                  <button
                    onClick={() => onOpenDetail(selectedSkin)}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Info className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Ficha</span>
                  </button>
                  <button
                    onClick={() => onSendToStudio(selectedSkin)}
                    className="px-3 py-2 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-600 hover:from-violet-500 hover:to-cyan-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Clapperboard className="w-3.5 h-3.5" />
                    <span>Combinar con baile</span>
                  </button>
                </div>
              </div>

              {/* Multi-Channel Variants / Phases / Styles */}
              {(resolvedVariants.length > 0 || loadingVariants) && (
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-cyan-400" />
                      <span>
                        Estilos, fases y variantes{' '}
                        {resolvedVariants.length > 0 ? `(${resolvedVariants.length} canales)` : ''}
                      </span>
                    </div>
                    {activeVariantTags.length > 0 && (
                      <button
                        onClick={() => setSelectedVariants({})}
                        className="px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-cyan-200 font-semibold cursor-pointer"
                      >
                        Restablecer estilo base
                      </button>
                    )}
                  </div>

                  {loadingVariants && resolvedVariants.length === 0 ? (
                    <div className="text-[11px] text-slate-400">
                      Consultando estilos y fases en los archivos del juego...
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {resolvedVariants.map((v, idx) => {
                        const activeInChannel = selectedVariants[v.channel];
                        return (
                          <div key={`${v.channel}-${idx}`} className="space-y-1">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                              {v.type || v.channel} ({v.options.length})
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {v.options.map((opt) => {
                                const isSelected = activeInChannel === opt.tag;
                                return (
                                  <button
                                    key={`${v.channel}-${opt.tag}`}
                                    onClick={() =>
                                      setSelectedVariants((prev) => {
                                        const next = { ...prev };
                                        if (isSelected) delete next[v.channel];
                                        else next[v.channel] = opt.tag;
                                        return next;
                                      })
                                    }
                                    className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs transition-all cursor-pointer ${
                                      isSelected
                                        ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100 font-semibold shadow-sm'
                                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                                    }`}
                                  >
                                    {opt.image && (
                                      <img
                                        src={opt.image}
                                        alt={opt.name || opt.tag}
                                        className="w-4 h-4 rounded object-cover"
                                      />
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
          )}
        </div>
      </div>
    </div>
  );
};
