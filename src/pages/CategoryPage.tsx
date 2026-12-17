import React, { useEffect, useState } from 'react';
import { Search, ChevronLeft, ChevronRight, Music2, Clapperboard } from 'lucide-react';
import { SERIES_CATEGORIES, type CosmeticItem } from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { CosmeticCard } from '../components/CosmeticCard';
import {
  AdvancedFiltersBar,
  DEFAULT_ADVANCED_FILTERS,
  type AdvancedFilterState,
} from '../components/AdvancedFiltersBar';

interface CategoryPageProps {
  mode: 'mochilas' | 'picos' | 'espiritus' | 'accesorios';
  onSelectCosmetic: (item: CosmeticItem) => void;
  onToggleFavorite: (item: CosmeticItem) => void;
  onSendToStudio?: (item: CosmeticItem) => void;
  onPlayBackgroundMusic?: (item: CosmeticItem) => void;
  refreshToken: number;
}

const BACKPACK_SUBTABS = [
  { id: 'backpack', label: 'Todas las mochilas' },
  { id: 'pet', label: 'Mascotas mochila (3D + Audio)' },
  { id: 'sidekick', label: 'Compañeros / Sidekicks (3D + Audio)' },
];

const ACCESSORY_SUBTABS = [
  { id: 'accessories', label: 'Todos los accesorios' },
  { id: 'sidekick', label: 'Compañeros (Sidekicks)' },
  { id: 'glider', label: 'Ala deltas' },
  { id: 'wrap', label: 'Envoltorios' },
  { id: 'contrail', label: 'Estelas' },
  { id: 'music', label: 'Música' },
  { id: 'loadingscreen', label: 'Pantallas de carga' },
  { id: 'spray', label: 'Grafitis' },
  { id: 'emoji', label: 'Emoticonos' },
  { id: 'aura', label: 'Auras' },
  { id: 'shoe', label: 'Calzado' },
  { id: 'toy', label: 'Juguetes' },
];

const PAGE_SIZE = 48;

export const CategoryPage: React.FC<CategoryPageProps> = ({
  mode,
  onSelectCosmetic,
  onToggleFavorite,
  onSendToStudio,
  onPlayBackgroundMusic,
  refreshToken,
}) => {
  const [query, setQuery] = useState('');
  const [seriesFilter, setSeriesFilter] = useState('all');
  const [subType, setSubType] = useState('accessories');
  const [backpackSubType, setBackpackSubType] = useState<'backpack' | 'pet' | 'sidekick'>('backpack');
  const [sortBy, setSortBy] = useState<'relevance' | 'newest' | 'name_asc' | 'rarity'>('relevance');
  const [advFilters, setAdvFilters] = useState<AdvancedFilterState>(DEFAULT_ADVANCED_FILTERS);
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<CosmeticItem[]>([]);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    setPage(0);
    setSubType('accessories');
    setBackpackSubType('backpack');
  }, [mode]);

  useEffect(() => {
    setPage(0);
  }, [query, seriesFilter, subType, backpackSubType, sortBy, advFilters]);

  useEffect(() => {
    const cosmeticType =
      mode === 'mochilas'
        ? backpackSubType
        : mode === 'picos'
          ? 'pickaxe'
          : mode === 'espiritus'
            ? 'sprite'
            : subType;

    const timer = setTimeout(() => {
      tauriApi
        .searchCosmetics({
          query: query.trim() || undefined,
          cosmeticType,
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
        })
        .catch(() => {});
    }, 120);

    return () => clearTimeout(timer);
  }, [mode, query, seriesFilter, subType, backpackSubType, sortBy, advFilters, page, refreshToken]);

  const titles = {
    mochilas: {
      title: 'Mochilas y Mascotas',
      desc: 'Accesorios mochileros, mascotas y transportadores indexados en SQLite.',
    },
    picos: {
      title: 'Picos',
      desc: 'Herramientas de recolección con sus estilos, conjuntos y series.',
    },
    espiritus: {
      title: 'Espíritus',
      desc: 'Espíritus (Sprites) con sus modelos 2D y 3D, variantes, animaciones y sonidos originales.',
    },
    accesorios: {
      title: 'Accesorios',
      desc: 'Ala deltas, envoltorios, estelas, pistas de música, pantallas de carga y más.',
    },
  }[mode];

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4 pb-8">
      <div className="rounded-2xl gaming-panel p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-xl font-black text-white">{titles.title}</h2>
            <p className="text-xs text-slate-400 mt-0.5">{titles.desc}</p>
          </div>
          <span className="px-3 py-1 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-xs font-bold text-cyan-300">
            {total.toLocaleString('es-ES')} resultados
          </span>
        </div>

        {/* Backpack / Pet sub-tabs */}
        {mode === 'mochilas' && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {BACKPACK_SUBTABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setBackpackSubType(tab.id as 'backpack' | 'pet')}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  backpackSubType === tab.id
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {/* Accessory sub-tabs */}
        {mode === 'accesorios' && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {ACCESSORY_SUBTABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setSubType(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  subType === tab.id
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por nombre real, conjunto, alias o ID..."
              className="w-full pl-10 pr-3 py-2 rounded-xl bg-slate-950/90 border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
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
        </div>

        <AdvancedFiltersBar value={advFilters} onChange={setAdvFilters} />
      </div>

      {/* Results Grid */}
      {items.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
          {items.map((item) => (
            <div key={item.id} className="relative group">
              <CosmeticCard
                item={item}
                onSelect={onSelectCosmetic}
                onToggleFavorite={onToggleFavorite}
              />
              {item.typeValue === 'music' && onPlayBackgroundMusic && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onPlayBackgroundMusic(item);
                  }}
                  className="absolute bottom-14 right-2 px-2 py-1 rounded-lg bg-emerald-500/90 hover:bg-emerald-400 text-slate-950 text-[10px] font-black shadow-lg flex items-center gap-1 opacity-95 group-hover:opacity-100 cursor-pointer"
                  title="Reproducir esta música de sala en segundo plano"
                >
                  <Music2 className="w-3 h-3" />
                  <span>Fondo</span>
                </button>
              )}
              {['pickaxe', 'backpack', 'pet', 'petcarrier', 'glider', 'shoe', 'sidekick'].includes(item.typeValue) &&
                onSendToStudio && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onSendToStudio(item);
                    }}
                    className="absolute bottom-14 right-2 px-2 py-1 rounded-lg bg-violet-600/90 hover:bg-violet-500 text-white text-[10px] font-bold shadow-lg flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    title="Equipar en Taquilla Completa 3D (con o sin skin)"
                  >
                    <Clapperboard className="w-3 h-3" />
                    <span>Taquilla</span>
                  </button>
                )}
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl gaming-panel p-12 text-center text-sm text-slate-400">
          No hay cosméticos que coincidan con tu búsqueda.
        </div>
      )}

      {/* Pagination */}
      {total > PAGE_SIZE && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={page === 0}
            className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 disabled:opacity-40 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            Anterior
          </button>
          <span className="text-xs text-slate-400">
            Página {page + 1} de {totalPages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            disabled={page + 1 >= totalPages}
            className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 disabled:opacity-40 text-xs text-slate-200 flex items-center gap-1 cursor-pointer"
          >
            Siguiente
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
