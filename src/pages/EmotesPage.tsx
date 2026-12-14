import React, { useEffect, useState } from 'react';
import {
  Search,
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
} from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { CosmeticCard } from '../components/CosmeticCard';
import { EmoteViewer3D } from '../components/EmoteViewer3D';
import {
  AdvancedFiltersBar,
  DEFAULT_ADVANCED_FILTERS,
  type AdvancedFilterState,
} from '../components/AdvancedFiltersBar';

interface EmotesPageProps {
  initialQuery?: string;
  onToggleFavorite: (item: CosmeticItem) => void;
  onOpenDetail: (item: CosmeticItem) => void;
  onSendToStudio: (emote: CosmeticItem) => void;
  onNotify: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
  refreshToken: number;
}

const PAGE_SIZE = 30;

export const EmotesPage: React.FC<EmotesPageProps> = ({
  initialQuery = '',
  onToggleFavorite,
  onOpenDetail,
  onSendToStudio,
  onNotify,
  refreshToken,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [seriesFilter, setSeriesFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'relevance' | 'newest' | 'name_asc'>('relevance');
  const [advFilters, setAdvFilters] = useState<AdvancedFilterState>(DEFAULT_ADVANCED_FILTERS);
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<CosmeticItem[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedEmote, setSelectedEmote] = useState<CosmeticItem | null>(null);

  useEffect(() => {
    if (initialQuery !== undefined) setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setPage(0);
  }, [query, seriesFilter, sortBy, advFilters]);

  const fetchEmotes = () => {
    tauriApi
      .searchCosmetics({
        query: query.trim() || undefined,
        cosmeticType: 'emote',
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
        onlyWith3d: advFilters.onlyWith3d || undefined,
        sortBy,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      })
      .then((res) => {
        setItems(res.items);
        setTotal(res.total);
        if (res.items.length > 0 && !selectedEmote) {
          setSelectedEmote(res.items[0]);
        } else if (selectedEmote) {
          const updated = res.items.find((i) => i.id === selectedEmote.id);
          if (updated) setSelectedEmote(updated);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    const t = setTimeout(fetchEmotes, 120);
    return () => clearTimeout(t);
  }, [query, seriesFilter, sortBy, advFilters, page, refreshToken]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const palette = selectedEmote
    ? getRarityPalette(selectedEmote.rarityValue, selectedEmote.seriesColors)
    : null;

  return (
    <div className="h-full flex flex-col gap-4 min-h-0">
      {/* Search & Filters */}
      <div className="rounded-2xl gaming-panel p-4 flex flex-wrap items-center gap-3 shrink-0">
        <div className="relative flex-1 min-w-[230px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar baile o gesto por nombre real, alias o ID..."
            className="w-full pl-10 pr-3 py-2 rounded-xl bg-slate-950/90 border border-slate-700/80 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-400"
          />
        </div>

        <select
          value={seriesFilter}
          onChange={(e) => setSeriesFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-slate-950/90 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-violet-400"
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
          className="px-3 py-2 rounded-xl bg-slate-950/90 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-violet-400"
        >
          <option value="relevance">Relevancia / Recientes</option>
          <option value="newest">Más recientes</option>
          <option value="name_asc">Nombre (A-Z)</option>
        </select>

        <div className="text-xs text-slate-400 ml-auto font-medium">
          {total.toLocaleString('es-ES')} bailes y gestos
        </div>

        <AdvancedFiltersBar
          value={advFilters}
          onChange={setAdvFilters}
          showVariantsToggle={false}
          showAudioToggle={false}
        />
      </div>

      {/* Main Split */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-0">
        {/* Emotes Grid */}
        <div className="lg:col-span-5 flex flex-col min-h-0 rounded-2xl gaming-panel p-3.5">
          <div className="flex-1 overflow-y-auto pr-1">
            {items.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {items.map((emote) => (
                  <CosmeticCard
                    key={emote.id}
                    item={emote}
                    compact
                    selected={selectedEmote?.id === emote.id}
                    onSelect={setSelectedEmote}
                    onToggleFavorite={onToggleFavorite}
                  />
                ))}
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400 p-8 text-center">
                No se encontraron bailes con estos filtros.
              </div>
            )}
          </div>

          <div className="pt-3 mt-2 border-t border-slate-800 flex items-center justify-between text-xs">
            <span className="text-slate-400">
              Página {page + 1} de {totalPages}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                disabled={page + 1 >= totalPages}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* 3D Animation Player + Metadata */}
        <div className="lg:col-span-7 flex flex-col gap-3 min-h-0">
          <div className="flex-1 min-h-[380px]">
            <EmoteViewer3D
              emote={selectedEmote}
              onAssetLinked={fetchEmotes}
              onNotify={onNotify}
            />
          </div>

          {selectedEmote && palette && (
            <div className="rounded-2xl gaming-panel p-4 flex items-center justify-between gap-4 flex-wrap shrink-0">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-black text-white">{selectedEmote.name}</h3>
                  <span
                    className="text-[11px] font-bold px-2 py-0.5 rounded-md"
                    style={{ backgroundColor: palette.badgeBg, color: palette.accentHex }}
                  >
                    {selectedEmote.seriesCategory}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  {selectedEmote.typeDisplay} • {selectedEmote.rarityDisplay}
                  {selectedEmote.setValue ? ` • Conjunto: ${selectedEmote.setValue}` : ''}
                  {selectedEmote.introChapter
                    ? ` • Cap. ${selectedEmote.introChapter} Temp. ${selectedEmote.introSeason ?? '?'}`
                    : ''}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => onToggleFavorite(selectedEmote)}
                  className={`p-2 rounded-xl border cursor-pointer ${
                    selectedEmote.isFavorite
                      ? 'bg-rose-500/20 border-rose-400/50 text-rose-300'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  <Heart className={`w-4 h-4 ${selectedEmote.isFavorite ? 'fill-current' : ''}`} />
                </button>
                <button
                  onClick={() => onOpenDetail(selectedEmote)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Info className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Ficha</span>
                </button>
                <button
                  onClick={() => onSendToStudio(selectedEmote)}
                  className="px-3 py-2 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-600 hover:from-violet-500 hover:to-cyan-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Clapperboard className="w-3.5 h-3.5" />
                  <span>Probar con una Skin</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
