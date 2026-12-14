import React, { useEffect, useState } from 'react';
import {
  Search,
  Database,
  RefreshCw,
  Gamepad2,
  Clock,
  UserCheck,
  Music,
  Backpack,
  Hammer,
  Sparkles,
  Clapperboard,
  ArrowRight,
  Layers,
  CloudDownload,
  WifiOff,
  CheckCircle2,
} from 'lucide-react';
import {
  formatDateTime,
  type CosmeticItem,
  type DashboardStats,
  type FortniteInstallation,
  type NavSection,
} from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { CosmeticCard } from '../components/CosmeticCard';

interface HomePageProps {
  stats: DashboardStats | null;
  installation: FortniteInstallation | null;
  scanRunning: boolean;
  onNavigate: (section: NavSection, initialQuery?: string, initialSeries?: string) => void;
  onSelectCosmetic: (item: CosmeticItem) => void;
  onToggleFavorite: (item: CosmeticItem) => void;
  onSyncApi: () => void;
  onManualScan: () => void;
}

const EXAMPLE_REAL_NAMES = [
  'Spider-Man',
  'Iron Man',
  'Batman',
  'Goku',
  'Master Chief',
  'Kratos',
];

export const HomePage: React.FC<HomePageProps> = ({
  stats,
  installation,
  scanRunning,
  onNavigate,
  onSelectCosmetic,
  onToggleFavorite,
  onSyncApi,
  onManualScan,
}) => {
  const [heroQuery, setHeroQuery] = useState('');
  const [latestItems, setLatestItems] = useState<CosmeticItem[]>([]);
  const [searchPreview, setSearchPreview] = useState<CosmeticItem[]>([]);
  const [searching, setSearching] = useState(false);

  // Load latest added cosmetics from SQLite
  useEffect(() => {
    tauriApi
      .searchCosmetics({
        sortBy: 'newest',
        limit: 12,
        offset: 0,
      })
      .then((res) => setLatestItems(res.items))
      .catch(() => {});
  }, [stats?.totalCosmetics, stats?.lastApiSyncAt]);

  // Live instant real-name preview on Home search input
  useEffect(() => {
    const q = heroQuery.trim();
    if (!q) {
      setSearchPreview([]);
      return;
    }
    const timer = setTimeout(() => {
      setSearching(true);
      tauriApi
        .searchCosmetics({ query: q, limit: 12, offset: 0, sortBy: 'relevance' })
        .then((res) => setSearchPreview(res.items))
        .catch(() => {})
        .finally(() => setSearching(false));
    }, 180);
    return () => clearTimeout(timer);
  }, [heroQuery]);

  const categories: Array<{
    id: NavSection;
    title: string;
    subtitle: string;
    count?: number;
    icon: React.FC<{ className?: string }>;
    gradient: string;
  }> = [
    {
      id: 'skins',
      title: 'Skins 3D',
      subtitle: 'Visor 3D, estilos y variantes',
      count: stats?.skinsCount,
      icon: UserCheck,
      gradient: 'from-cyan-500/25 to-blue-600/20 border-cyan-500/30',
    },
    {
      id: 'bailes',
      title: 'Bailes',
      subtitle: 'Animaciones 3D y velocidad',
      count: stats?.emotesCount,
      icon: Music,
      gradient: 'from-violet-500/25 to-fuchsia-600/20 border-violet-500/30',
    },
    {
      id: 'estudio',
      title: 'Estudio de combinaciones',
      subtitle: 'Combina cualquier skin + baile',
      icon: Clapperboard,
      gradient: 'from-amber-500/25 to-rose-600/20 border-amber-500/35',
    },
    {
      id: 'mochilas',
      title: 'Mochilas',
      subtitle: 'Accesorios mochileros y mascotas',
      count: stats?.backpacksCount,
      icon: Backpack,
      gradient: 'from-emerald-500/20 to-teal-600/20 border-emerald-500/30',
    },
    {
      id: 'picos',
      title: 'Picos',
      subtitle: 'Herramientas de recolección',
      count: stats?.pickaxesCount,
      icon: Hammer,
      gradient: 'from-sky-500/20 to-indigo-600/20 border-sky-500/30',
    },
    {
      id: 'accesorios',
      title: 'Accesorios',
      subtitle: 'Ala deltas, envoltorios, música y más',
      count: stats?.accessoriesCount,
      icon: Sparkles,
      gradient: 'from-pink-500/20 to-purple-600/20 border-pink-500/30',
    },
  ];

  return (
    <div className="space-y-6 pb-8">
      {/* Hero Banner + Real-name Search */}
      <section className="rounded-2xl gaming-panel p-6 relative overflow-hidden border-cyan-500/25">
        <div className="absolute -right-16 -top-16 w-72 h-72 rounded-full bg-cyan-500/10 blur-3xl pointer-events-none" />
        <div className="absolute right-24 -bottom-20 w-72 h-72 rounded-full bg-violet-600/15 blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/30 text-cyan-300 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Base de datos SQLite offline + Visores 3D + Retargeting</span>
            </div>
            <h2 className="text-2xl lg:text-3xl font-black tracking-tight text-white">
              Fortnite Cosmetics Explorer
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Explora skins, bailes, mochilas, picos, alas delta, zapatillas y pistas de música buscando por su{' '}
              <strong className="text-white">nombre real</strong>, con modelos 3D, estilos/fases, objetos,
              efectos VFX y audio original extraídos en solo lectura desde tu Fortnite instalado.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={onSyncApi}
              disabled={scanRunning}
              className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-cyan-500/20 cursor-pointer"
            >
              <CloudDownload className="w-4 h-4" />
              <span>Sincronizar Fortnite-API</span>
            </button>
            <button
              onClick={onManualScan}
              disabled={scanRunning}
              className="px-4 py-2.5 rounded-xl bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 disabled:opacity-50 text-slate-200 text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${scanRunning ? 'animate-spin text-cyan-400' : ''}`} />
              <span>Escaneo completo</span>
            </button>
          </div>
        </div>

        {/* Hero Real-name search input */}
        <div className="relative z-10 mt-5">
          <div className="relative">
            <Search className="w-5 h-5 text-cyan-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={heroQuery}
              onChange={(e) => setHeroQuery(e.target.value)}
              placeholder="Escribe un nombre real, alias o identificador (Spider-Man, Iron Man, Batman, Goku, Master Chief, Kratos)..."
              className="w-full pl-12 pr-4 py-3.5 rounded-xl bg-slate-950/90 border border-slate-700/80 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/20"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap mt-3">
            <span className="text-[11px] text-slate-400">Búsquedas rápidas:</span>
            {EXAMPLE_REAL_NAMES.map((example) => (
              <button
                key={example}
                onClick={() => setHeroQuery(example)}
                className="px-2.5 py-1 rounded-lg bg-slate-900/90 hover:bg-cyan-500/20 border border-slate-800 hover:border-cyan-400/40 text-xs text-slate-300 hover:text-cyan-200 transition-all cursor-pointer"
              >
                {example}
              </button>
            ))}
            {heroQuery && (
              <button
                onClick={() => setHeroQuery('')}
                className="px-2.5 py-1 rounded-lg bg-slate-800 text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                Limpiar
              </button>
            )}
          </div>
        </div>

        {/* Instant Search Results Preview */}
        {heroQuery.trim() && (
          <div className="relative z-10 mt-5 pt-5 border-t border-slate-800/80">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-white">
                Resultados para "{heroQuery.trim()}" {searching && '(buscando...)'}
              </h3>
              <button
                onClick={() => onNavigate('skins', heroQuery.trim())}
                className="text-xs text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
              >
                <span>Ver en explorador de Skins</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            {searchPreview.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
                {searchPreview.map((item) => (
                  <CosmeticCard
                    key={item.id}
                    item={item}
                    compact
                    onSelect={onSelectCosmetic}
                    onToggleFavorite={onToggleFavorite}
                  />
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 py-4">
                {stats?.totalCosmetics === 0
                  ? 'Aún no hay cosméticos descargados. Pulsa "Sincronizar Fortnite-API" arriba para llenar la biblioteca.'
                  : 'No se encontraron cosméticos con ese término.'}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Telemetry KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl gaming-panel p-4 flex items-center gap-4">
          <div className="w-11 h-11 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
            <Database className="w-5 h-5 text-cyan-400" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-400">Cosméticos indexados</div>
            <div className="text-2xl font-black text-white">
              {(stats?.totalCosmetics ?? 0).toLocaleString('es-ES')}
            </div>
            <div className="text-[11px] text-cyan-400 truncate">
              {stats?.newCosmeticsCount ?? 0} añadidos recientemente
            </div>
          </div>
        </div>

        <div className="rounded-2xl gaming-panel p-4 flex items-center gap-4">
          <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
            {stats?.offlineMode ? (
              <WifiOff className="w-5 h-5 text-amber-400" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-400">Estado de sincronización</div>
            <div className="text-base font-bold text-white truncate">
              {stats?.totalCosmetics
                ? stats.offlineMode
                  ? 'Biblioteca Offline Lista'
                  : 'Sincronizado (SQLite)'
                : 'Pendiente de sincronizar'}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              API: {stats?.apiBuildVersion || 'Sin datos aún'}
            </div>
          </div>
        </div>

        <div className="rounded-2xl gaming-panel p-4 flex items-center gap-4">
          <div className="w-11 h-11 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center shrink-0">
            <Gamepad2 className="w-5 h-5 text-violet-400" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-400">Versión de Fortnite detectada</div>
            <div className="text-sm font-bold font-mono text-white truncate">
              {installation?.detected ? installation.appVersion : 'No detectado'}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {installation?.detected
                ? installation.detectionMethodLabel
                : 'Configurar carpeta en Ajustes'}
            </div>
          </div>
        </div>

        <div className="rounded-2xl gaming-panel p-4 flex items-center gap-4">
          <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5 text-amber-400" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-400">Último escaneo</div>
            <div className="text-sm font-bold text-white truncate">
              {formatDateTime(stats?.lastScanAt || stats?.lastApiSyncAt)}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {stats?.indexedFilesCount ?? 0} archivos • {stats?.local3dAssetsCount ?? 0} modelos 3D
            </div>
          </div>
        </div>
      </section>

      {/* Quick Category Access */}
      <section className="space-y-3">
        <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300">
          Acceso rápido por categoría
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {categories.map((cat) => {
            const Icon = cat.icon;
            return (
              <button
                key={cat.id}
                onClick={() => onNavigate(cat.id)}
                className={`text-left p-4 rounded-2xl border bg-gradient-to-br ${cat.gradient} hover:scale-[1.01] transition-all cursor-pointer group flex items-center justify-between gap-3`}
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-slate-950/60 border border-white/10 flex items-center justify-center shrink-0">
                    <Icon className="w-5 h-5 text-white" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white">{cat.title}</div>
                    <div className="text-xs text-slate-300 truncate">{cat.subtitle}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {typeof cat.count === 'number' && (
                    <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-slate-950/60 text-white">
                      {cat.count.toLocaleString('es-ES')}
                    </span>
                  )}
                  <ArrowRight className="w-4 h-4 text-slate-300 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 9 Official Series Classification Breakdown */}
      {stats && stats.seriesBreakdown.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Layers className="w-4 h-4 text-cyan-400" />
              <span>Clasificación fiable por series</span>
            </h3>
            <span className="text-[11px] text-slate-400">
              Basado en metadatos oficiales (sin inventar series)
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            {stats.seriesBreakdown.map((s) => (
              <button
                key={s.category}
                onClick={() => onNavigate('skins', '', s.category)}
                className="p-3 rounded-xl gaming-panel hover:border-cyan-400/50 text-left transition-all cursor-pointer flex flex-col justify-between gap-1"
              >
                <span className="text-xs font-semibold text-slate-200 line-clamp-1">
                  {s.category}
                </span>
                <span className="text-lg font-black text-cyan-400">
                  {s.count.toLocaleString('es-ES')}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Latest Added Cosmetics */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300">
            Últimos cosméticos añadidos
          </h3>
          <button
            onClick={() => onNavigate('actualizaciones')}
            className="text-xs text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
          >
            <span>Ver panel de actualizaciones</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {latestItems.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3.5">
            {latestItems.map((item) => (
              <CosmeticCard
                key={item.id}
                item={item}
                onSelect={onSelectCosmetic}
                onToggleFavorite={onToggleFavorite}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl gaming-panel p-8 text-center space-y-3">
            <CloudDownload className="w-10 h-10 text-cyan-400 mx-auto" />
            <h4 className="text-base font-bold text-white">Biblioteca local lista para sincronizar</h4>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Sincroniza tu catálogo desde los archivos locales de Fortnite y Fortnite-API para explorar
              todos los cosméticos reales con nombres en español, estilos/fases, 3D y audio original.
            </p>
            <button
              onClick={onSyncApi}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              Descargar catálogo ahora
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
