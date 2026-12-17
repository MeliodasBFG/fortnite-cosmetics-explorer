import React from 'react';
import {
  Home,
  UserCheck,
  Music,
  Backpack,
  Hammer,
  Sparkles,
  Clapperboard,
  Map as MapIcon,
  Heart,
  RefreshCw,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import type { DashboardStats, NavSection } from '../types/cosmetics';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  stats: DashboardStats | null;
  scanRunning: boolean;
}

interface NavItemDef {
  id: NavSection;
  label: string;
  icon: React.FC<{ className?: string }>;
  badgeKey?: keyof DashboardStats;
  accent?: boolean;
}

const NAV_ITEMS: NavItemDef[] = [
  { id: 'inicio', label: 'Inicio', icon: Home },
  { id: 'skins', label: 'Skins', icon: UserCheck, badgeKey: 'skinsCount' },
  { id: 'bailes', label: 'Bailes', icon: Music, badgeKey: 'emotesCount' },
  { id: 'mochilas', label: 'Mochilas', icon: Backpack, badgeKey: 'backpacksCount' },
  { id: 'picos', label: 'Picos', icon: Hammer, badgeKey: 'pickaxesCount' },
  { id: 'espiritus', label: 'Espíritus', icon: Sparkles, badgeKey: 'spritesCount' },
  { id: 'accesorios', label: 'Accesorios', icon: Sparkles, badgeKey: 'accessoriesCount' },
  { id: 'estudio', label: 'Estudio de combinaciones', icon: Clapperboard, accent: true },
  { id: 'mapa', label: 'Mapa 2D', icon: MapIcon },
  { id: 'favoritos', label: 'Favoritos', icon: Heart, badgeKey: 'favoritesCount' },
  { id: 'actualizaciones', label: 'Actualizaciones', icon: RefreshCw, badgeKey: 'newCosmeticsCount' },
  { id: 'configuracion', label: 'Configuración', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelectSection,
  stats,
  scanRunning,
}) => {
  return (
    <aside className="w-64 shrink-0 h-screen flex flex-col border-r border-slate-800/80 bg-[#0a0f1d]/95 backdrop-blur-xl">
      {/* Brand header */}
      <div className="px-5 py-4 border-b border-slate-800/80 flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-400 via-blue-500 to-violet-600 flex items-center justify-center shadow-lg shadow-cyan-500/20 shrink-0">
          <span className="font-black text-lg tracking-tight text-white">FC</span>
        </div>
        <div className="min-w-0">
          <h1 className="text-sm font-bold tracking-wide text-white leading-tight truncate">
            FORTNITE
          </h1>
          <p className="text-[11px] font-medium text-cyan-400 tracking-wider uppercase truncate">
            Cosmetics Explorer
          </p>
        </div>
      </div>

      {/* Navigation items */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          const badgeVal =
            item.badgeKey && stats ? (stats[item.badgeKey] as number | undefined) : undefined;

          return (
            <button
              key={item.id}
              onClick={() => onSelectSection(item.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-sm font-medium transition-all cursor-pointer group ${
                isActive
                  ? item.accent
                    ? 'bg-gradient-to-r from-violet-600/35 to-cyan-500/25 text-white border border-violet-400/40 shadow-lg shadow-violet-500/15'
                    : 'bg-cyan-500/15 text-cyan-200 border border-cyan-400/35 shadow-md shadow-cyan-500/10'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  isActive
                    ? item.accent
                      ? 'text-violet-300'
                      : 'text-cyan-400'
                    : item.accent
                      ? 'text-violet-400/80 group-hover:text-violet-300'
                      : 'text-slate-500 group-hover:text-slate-200'
                } ${item.id === 'actualizaciones' && scanRunning ? 'animate-spin text-cyan-400' : ''}`}
              />
              <span className="flex-1 truncate">{item.label}</span>
              {typeof badgeVal === 'number' && badgeVal > 0 && (
                <span
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                    item.id === 'actualizaciones'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      : isActive
                        ? 'bg-cyan-400/20 text-cyan-200'
                        : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {badgeVal.toLocaleString('es-ES')}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Read-only safety badge & status */}
      <div className="p-3 border-t border-slate-800/80 space-y-2">
        <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3 py-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Modo Solo Lectura</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1 leading-snug">
            No modifica archivos de Fortnite ni interactúa con EAC o partidas online.
          </p>
        </div>
        <div className="flex items-center justify-between px-1 text-[11px] text-slate-500">
          <span>SQLite Offline</span>
          <span className="text-slate-400 font-medium">
            {stats ? `${stats.totalCosmetics.toLocaleString('es-ES')} ítems` : 'Cargando...'}
          </span>
        </div>
      </div>
    </aside>
  );
};
