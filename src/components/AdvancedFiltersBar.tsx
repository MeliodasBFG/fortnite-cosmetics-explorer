import React, { useEffect, useState } from 'react';
import {
  Filter,
  X,
  Sparkles,
  Layers,
  Heart,
  Volume2,
  Zap,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
} from 'lucide-react';
import type { FilterFacets } from '../types/cosmetics';
import { isTauriRuntime, tauriApi } from '../services/tauriApi';

export interface AdvancedFilterState {
  rarity: string;
  introChapter: string;
  introSeason: string;
  setQuery: string;
  hasVariants: boolean;
  onlyNew: boolean;
  onlyFavorites: boolean;
  onlyReactive: boolean;
  hasBuiltInEmote: boolean;
  onlyWithAudio: boolean;
  onlyWith3d: boolean;
}

export const DEFAULT_ADVANCED_FILTERS: AdvancedFilterState = {
  rarity: 'all',
  introChapter: 'all',
  introSeason: 'all',
  setQuery: '',
  hasVariants: false,
  onlyNew: false,
  onlyFavorites: false,
  onlyReactive: false,
  hasBuiltInEmote: false,
  onlyWithAudio: false,
  onlyWith3d: false,
};

let cachedFacets: FilterFacets | null = null;

export function countActiveAdvancedFilters(f: AdvancedFilterState): number {
  let c = 0;
  if (f.rarity !== 'all') c++;
  if (f.introChapter !== 'all') c++;
  if (f.introSeason !== 'all') c++;
  if (f.setQuery.trim() !== '') c++;
  if (f.hasVariants) c++;
  if (f.onlyNew) c++;
  if (f.onlyFavorites) c++;
  if (f.onlyReactive) c++;
  if (f.hasBuiltInEmote) c++;
  if (f.onlyWithAudio) c++;
  if (f.onlyWith3d) c++;
  return c;
}

interface AdvancedFiltersBarProps {
  value: AdvancedFilterState;
  onChange: (next: AdvancedFilterState) => void;
  show3dToggle?: boolean;
  showAudioToggle?: boolean;
  showVariantsToggle?: boolean;
}

export const AdvancedFiltersBar: React.FC<AdvancedFiltersBarProps> = ({
  value,
  onChange,
  show3dToggle = true,
  showAudioToggle = true,
  showVariantsToggle = true,
}) => {
  const [facets, setFacets] = useState<FilterFacets | null>(cachedFacets);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (cachedFacets || !isTauriRuntime()) return;
    tauriApi
      .getFilterFacets()
      .then((res) => {
        cachedFacets = res;
        setFacets(res);
      })
      .catch(() => {});
  }, []);

  const activeCount = countActiveAdvancedFilters(value);
  const patch = (partial: Partial<AdvancedFilterState>) => onChange({ ...value, ...partial });

  return (
    <div className="w-full space-y-2">
      {/* Quick Tag Pills Row */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          onClick={() => setExpanded((e) => !e)}
          className={`px-2.5 py-1 rounded-xl border text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
            expanded || activeCount > 0
              ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
              : 'bg-slate-950/80 border-slate-700 text-slate-300 hover:text-white'
          }`}
        >
          <Filter className="w-3.5 h-3.5" />
          <span>Filtros avanzados</span>
          {activeCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-cyan-400 text-slate-950 text-[10px] font-black">
              {activeCount}
            </span>
          )}
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>

        {showVariantsToggle && (
          <button
            onClick={() => patch({ hasVariants: !value.hasVariants })}
            className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
              value.hasVariants
                ? 'bg-violet-500/25 border-violet-400 text-violet-100'
                : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <Layers className="w-3 h-3" />
            <span>Con estilos</span>
          </button>
        )}

        <button
          onClick={() => patch({ onlyNew: !value.onlyNew })}
          className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
            value.onlyNew
              ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100'
              : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          <Sparkles className="w-3 h-3" />
          <span>Nuevos</span>
        </button>

        <button
          onClick={() => patch({ onlyFavorites: !value.onlyFavorites })}
          className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
            value.onlyFavorites
              ? 'bg-rose-500/25 border-rose-400 text-rose-100'
              : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          <Heart className={`w-3 h-3 ${value.onlyFavorites ? 'fill-current' : ''}`} />
          <span>Favoritos</span>
        </button>

        <button
          onClick={() => patch({ onlyReactive: !value.onlyReactive })}
          className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
            value.onlyReactive
              ? 'bg-amber-500/25 border-amber-400 text-amber-100'
              : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          <Zap className="w-3 h-3" />
          <span>Reactivos</span>
        </button>

        {showAudioToggle && (
          <button
            onClick={() => patch({ onlyWithAudio: !value.onlyWithAudio })}
            className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
              value.onlyWithAudio
                ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100'
                : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <Volume2 className="w-3 h-3" />
            <span>Con audio</span>
          </button>
        )}

        {show3dToggle && (
          <button
            onClick={() => patch({ onlyWith3d: !value.onlyWith3d })}
            className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
              value.onlyWith3d
                ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100'
                : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>Con 3D cacheado</span>
          </button>
        )}

        {activeCount > 0 && (
          <button
            onClick={() => onChange(DEFAULT_ADVANCED_FILTERS)}
            className="px-2 py-1 rounded-xl bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/40 text-[11px] font-semibold text-rose-200 flex items-center gap-1 cursor-pointer ml-auto"
          >
            <X className="w-3 h-3" />
            <span>Limpiar ({activeCount})</span>
          </button>
        )}
      </div>

      {/* Expanded Facet Dropdowns (Rarity, Chapter, Season, Set) */}
      {expanded && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 p-2.5 rounded-xl bg-slate-950/85 border border-slate-800">
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              Rareza / Serie
            </label>
            <select
              value={value.rarity}
              onChange={(e) => patch({ rarity: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
            >
              <option value="all">Todas las rarezas</option>
              {(facets?.rarities ?? []).map((r) => (
                <option key={r.value} value={r.value}>
                  {r.display} ({r.count})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              Capítulo
            </label>
            <select
              value={value.introChapter}
              onChange={(e) => patch({ introChapter: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
            >
              <option value="all">Todos los capítulos</option>
              {(facets?.chapters ?? []).map((ch) => (
                <option key={ch} value={ch}>
                  Capítulo {ch}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              Temporada
            </label>
            <select
              value={value.introSeason}
              onChange={(e) => patch({ introSeason: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
            >
              <option value="all">Todas las temporadas</option>
              {(facets?.seasons ?? []).map((s) => (
                <option key={s} value={s}>
                  Temporada {s}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              Conjunto / Set
            </label>
            <input
              type="text"
              list="fn-sets-datalist"
              value={value.setQuery}
              onChange={(e) => patch({ setQuery: e.target.value })}
              placeholder="Ej. Dragon Ball, FNCS, Los Siete..."
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <datalist id="fn-sets-datalist">
              {(facets?.topSets ?? []).map((st) => (
                <option key={st.value} value={st.value}>
                  {st.value} ({st.count})
                </option>
              ))}
            </datalist>
          </div>
        </div>
      )}
    </div>
  );
};
