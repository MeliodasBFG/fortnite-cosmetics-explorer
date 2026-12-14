import React, { useEffect, useState } from 'react';
import { Heart, Clapperboard, Trash2, Play } from 'lucide-react';
import { formatDateTime, type CosmeticItem, type StudioPreset } from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { CosmeticCard } from '../components/CosmeticCard';

interface FavoritesPageProps {
  onSelectCosmetic: (item: CosmeticItem) => void;
  onToggleFavorite: (item: CosmeticItem) => void;
  onLoadPresetInStudio: (preset: StudioPreset) => void;
  refreshToken: number;
}

export const FavoritesPage: React.FC<FavoritesPageProps> = ({
  onSelectCosmetic,
  onToggleFavorite,
  onLoadPresetInStudio,
  refreshToken,
}) => {
  const [tab, setTab] = useState<'cosmetics' | 'combos'>('cosmetics');
  const [favorites, setFavorites] = useState<CosmeticItem[]>([]);
  const [presets, setPresets] = useState<StudioPreset[]>([]);

  const loadData = () => {
    tauriApi
      .searchCosmetics({ onlyFavorites: true, limit: 200, sortBy: 'name_asc' })
      .then((res) => setFavorites(res.items))
      .catch(() => {});

    tauriApi
      .listStudioPresets()
      .then(setPresets)
      .catch(() => {});
  };

  useEffect(() => {
    loadData();
  }, [refreshToken]);

  return (
    <div className="space-y-4 pb-8">
      <div className="rounded-2xl gaming-panel p-5 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-black text-white flex items-center gap-2">
            <Heart className="w-5 h-5 text-rose-400 fill-current" />
            <span>Favoritos y Combinaciones</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Todos tus favoritos y presets del Estudio se conservan localmente en SQLite incluso sin
            conexión o tras actualizar el catálogo.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setTab('cosmetics')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
              tab === 'cosmetics'
                ? 'bg-rose-500/20 border-rose-400/50 text-rose-200'
                : 'bg-slate-900 border-slate-700 text-slate-400'
            }`}
          >
            Cosméticos ({favorites.length})
          </button>
          <button
            onClick={() => setTab('combos')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
              tab === 'combos'
                ? 'bg-violet-500/20 border-violet-400/50 text-violet-200'
                : 'bg-slate-900 border-slate-700 text-slate-400'
            }`}
          >
            Combinaciones del Estudio ({presets.length})
          </button>
        </div>
      </div>

      {tab === 'cosmetics' ? (
        favorites.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
            {favorites.map((item) => (
              <CosmeticCard
                key={item.id}
                item={item}
                onSelect={onSelectCosmetic}
                onToggleFavorite={onToggleFavorite}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl gaming-panel p-12 text-center space-y-2">
            <Heart className="w-10 h-10 text-slate-700 mx-auto" />
            <div className="text-sm font-bold text-slate-300">Aún no tienes cosméticos favoritos</div>
            <p className="text-xs text-slate-500">
              Pulsa el icono de corazón en cualquier skin, baile, mochila, pico o accesorio para
              guardarlo aquí.
            </p>
          </div>
        )
      ) : presets.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {presets.map((preset) => (
            <div
              key={preset.id}
              className="rounded-2xl gaming-panel p-4 flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-center gap-2 text-violet-300 text-xs font-bold">
                  <Clapperboard className="w-4 h-4" />
                  <span>Combinación guardada</span>
                </div>
                <div className="text-sm font-bold text-white mt-1.5">{preset.skinName}</div>
                <div className="text-xs text-cyan-300 mt-0.5">+ {preset.emoteName}</div>
                <div className="text-[11px] text-slate-500 mt-2">
                  Velocidad: {preset.speed.toFixed(2)}x • {formatDateTime(preset.createdAt)}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2 border-t border-slate-800">
                <button
                  onClick={() => onLoadPresetInStudio(preset)}
                  className="flex-1 py-2 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Abrir en Estudio</span>
                </button>
                <button
                  onClick={async () => {
                    await tauriApi.deleteStudioPreset(preset.id);
                    loadData();
                  }}
                  className="p-2 rounded-xl bg-slate-900 hover:bg-rose-950/70 border border-slate-700 text-slate-400 hover:text-rose-300 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl gaming-panel p-12 text-center space-y-2">
          <Clapperboard className="w-10 h-10 text-slate-700 mx-auto" />
          <div className="text-sm font-bold text-slate-300">No hay combinaciones guardadas</div>
          <p className="text-xs text-slate-500">
            Crea una combinación de Skin + Baile en el Estudio y pulsa "Guardar combinación".
          </p>
        </div>
      )}
    </div>
  );
};
