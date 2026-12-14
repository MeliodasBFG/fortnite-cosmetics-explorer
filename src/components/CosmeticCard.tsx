import React from 'react';
import { Heart, Box, Sparkles, Layers } from 'lucide-react';
import { getRarityPalette, type CosmeticItem } from '../types/cosmetics';

interface CosmeticCardProps {
  item: CosmeticItem;
  selected?: boolean;
  compact?: boolean;
  onSelect: (item: CosmeticItem) => void;
  onToggleFavorite?: (item: CosmeticItem, e: React.MouseEvent) => void;
}

export const CosmeticCard: React.FC<CosmeticCardProps> = ({
  item,
  selected = false,
  compact = false,
  onSelect,
  onToggleFavorite,
}) => {
  const palette = getRarityPalette(item.rarityValue, item.seriesColors);
  const imgSrc = item.iconUrl || item.smallIconUrl || item.featuredUrl;

  return (
    <div
      onClick={() => onSelect(item)}
      style={{
        borderColor: selected ? '#00e5ff' : palette.border,
        background: palette.gradient,
      }}
      className={`relative rounded-xl border overflow-hidden transition-all duration-200 cursor-pointer group hover:-translate-y-0.5 hover:shadow-xl ${
        selected ? 'ring-2 ring-cyan-400/70 shadow-lg shadow-cyan-500/20' : ''
      }`}
    >
      {/* Top badges */}
      <div className="absolute top-2 left-2 right-2 z-10 flex items-center justify-between gap-1 pointer-events-none">
        <div className="flex items-center gap-1 flex-wrap">
          {item.isNew && (
            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-emerald-500 text-slate-950 shadow">
              Nuevo
            </span>
          )}
          {item.localAssetPath && (
            <span
              className="px-1.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-cyan-500/90 text-slate-950 flex items-center gap-0.5 shadow"
              title={`Modelo 3D local autorizado (.${item.localAssetFormat})`}
            >
              <Box className="w-2.5 h-2.5" />
              3D
            </span>
          )}
          {item.variants.length > 0 && (
            <span
              className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-950/75 text-slate-200 border border-white/15 flex items-center gap-0.5"
              title={`${item.variants.reduce((acc, v) => acc + v.options.length, 0)} estilos`}
            >
              <Layers className="w-2.5 h-2.5 text-cyan-300" />
              {item.variants.reduce((acc, v) => acc + v.options.length, 0)}
            </span>
          )}
        </div>

        {onToggleFavorite && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(item, e);
            }}
            className={`pointer-events-auto p-1.5 rounded-lg backdrop-blur-md transition-all cursor-pointer ${
              item.isFavorite
                ? 'bg-rose-500/30 text-rose-400 border border-rose-400/50'
                : 'bg-slate-950/55 text-slate-400 hover:text-rose-300 border border-white/10 opacity-80 group-hover:opacity-100'
            }`}
            title={item.isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
          >
            <Heart className={`w-3.5 h-3.5 ${item.isFavorite ? 'fill-current' : ''}`} />
          </button>
        )}
      </div>

      {/* Image */}
      <div
        className={`w-full flex items-center justify-center overflow-hidden bg-slate-950/35 ${
          compact ? 'h-28' : 'h-40'
        }`}
      >
        {imgSrc ? (
          <img
            src={imgSrc}
            alt={item.name}
            loading="lazy"
            className="w-full h-full object-contain p-2 transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <Sparkles className="w-10 h-10 text-slate-600" />
        )}
      </div>

      {/* Info Footer */}
      <div className="p-2.5 bg-slate-950/85 backdrop-blur-sm border-t border-white/5">
        <div className="text-xs font-bold text-white truncate" title={item.name}>
          {item.name}
        </div>
        <div className="flex items-center justify-between gap-1.5 mt-1">
          <span
            className="text-[10px] font-semibold px-1.5 py-0.5 rounded truncate max-w-[70%]"
            style={{
              backgroundColor: palette.badgeBg,
              color: palette.accentHex,
            }}
          >
            {item.seriesCategory !== 'Sin serie identificada'
              ? item.seriesCategory
              : item.rarityDisplay || item.rarityValue}
          </span>
          <span className="text-[10px] text-slate-400 truncate">
            {item.introChapter ? `C${item.introChapter}T${item.introSeason ?? '?'}` : item.typeDisplay}
          </span>
        </div>
      </div>
    </div>
  );
};
