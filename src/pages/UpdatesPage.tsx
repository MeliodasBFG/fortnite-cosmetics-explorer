import React, { useEffect, useState } from 'react';
import {
  RefreshCw,
  Square,
  CheckCircle2,
  Clock,
  Gamepad2,
  SearchCheck,
  HardDrive,
  AlertCircle,
  Sparkles,
  ShieldCheck,
  GitCompare,
  Plus,
  Minus,
  Layers,
  Camera,
} from 'lucide-react';
import {
  formatBytes,
  formatDateTime,
  type BuildDiffResult,
  type BuildSnapshotSummary,
  type CosmeticItem,
  type DashboardStats,
  type FortniteInstallation,
  type PatchHighlightsResult,
  type PipelineStatus,
  type ScanProgressEvent,
  type ScanResult,
  type UpdateCheckResult,
} from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { CosmeticCard } from '../components/CosmeticCard';

interface UpdatesPageProps {
  stats: DashboardStats | null;
  installation: FortniteInstallation | null;
  scanRunning: boolean;
  scanProgress: ScanProgressEvent | null;
  onStartScan: (syncApi: boolean) => void;
  onCancelScan: () => void;
  onSelectCosmetic: (item: CosmeticItem) => void;
  onToggleFavorite: (item: CosmeticItem) => void;
  onNotify: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
  refreshToken: number;
}

const SMART_UPDATE_STEPS = [
  '1. Detectar nueva versión de Fortnite',
  '2. Comprobar archivos modificados (omitir intactos)',
  '3. Actualizar índice local en SQLite',
  '4. Actualizar catálogo de cosméticos (Fortnite-API)',
  '5. Indexar nuevos nombres reales y alias',
  '6. Actualizar categorías y clasificación de series',
  '7. Notificar actualización de la biblioteca',
];

export const UpdatesPage: React.FC<UpdatesPageProps> = ({
  stats,
  installation,
  scanRunning,
  scanProgress,
  onStartScan,
  onCancelScan,
  onSelectCosmetic,
  onToggleFavorite,
  onNotify,
  refreshToken,
}) => {
  const [history, setHistory] = useState<ScanResult[]>([]);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [pipelineStatus, setPipelineStatus] = useState<PipelineStatus | null>(null);
  const [resolvingPipeline, setResolvingPipeline] = useState(false);

  // Patch Visual Diff & Build Snapshot Comparator state
  const [diffMode, setDiffMode] = useState<'highlights' | 'compare'>('highlights');
  const [snapshots, setSnapshots] = useState<BuildSnapshotSummary[]>([]);
  const [fromBuild, setFromBuild] = useState('');
  const [toBuild, setToBuild] = useState('');
  const [buildDiff, setBuildDiff] = useState<BuildDiffResult | null>(null);
  const [diffTab, setDiffTab] = useState<'added' | 'modified' | 'removed'>('added');
  const [patchHighlights, setPatchHighlights] = useState<PatchHighlightsResult | null>(null);
  const [patchCategory, setPatchCategory] = useState<string>('all');
  const [capturingSnapshot, setCapturingSnapshot] = useState(false);

  const loadPipelineStatus = () => {
    tauriApi.getPipelineStatus().then(setPipelineStatus).catch(() => {});
  };

  const loadSnapshotsAndHighlights = (cat: string) => {
    tauriApi
      .getCurrentPatchHighlights(cat === 'all' ? null : cat, 120)
      .then(setPatchHighlights)
      .catch(() => {});
    tauriApi
      .listBuildSnapshots()
      .then((list) => {
        setSnapshots(list);
        if (list.length >= 2) {
          setToBuild((prev) => prev || list[0].build);
          setFromBuild((prev) => prev || list[1].build);
        } else if (list.length === 1) {
          setToBuild((prev) => prev || list[0].build);
          setFromBuild((prev) => prev || list[0].build);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    tauriApi.getScanHistory(20).then(setHistory).catch(() => {});
    loadPipelineStatus();
    loadSnapshotsAndHighlights(patchCategory);
  }, [refreshToken, scanRunning]);

  useEffect(() => {
    tauriApi
      .getCurrentPatchHighlights(patchCategory === 'all' ? null : patchCategory, 120)
      .then(setPatchHighlights)
      .catch(() => {});
  }, [patchCategory]);

  useEffect(() => {
    if (diffMode !== 'compare' || !fromBuild || !toBuild) return;
    tauriApi
      .compareBuildSnapshots(fromBuild, toBuild, 150)
      .then(setBuildDiff)
      .catch(() => setBuildDiff(null));
  }, [diffMode, fromBuild, toBuild]);

  const handleCaptureSnapshot = async () => {
    setCapturingSnapshot(true);
    try {
      const snap = await tauriApi.captureCurrentBuildSnapshot();
      loadSnapshotsAndHighlights(patchCategory);
      onNotify(
        `Snapshot de build ${snap.build} guardado`,
        `${snap.cosmeticCount.toLocaleString('es-ES')} cosméticos archivados para futuras comparaciones de parches.`,
        'success'
      );
    } catch (err) {
      onNotify('Error guardando snapshot', String(err), 'error');
    } finally {
      setCapturingSnapshot(false);
    }
  };

  const handleResolvePipeline = async () => {
    setResolvingPipeline(true);
    try {
      const outcome = await tauriApi.triggerPipelineResolve(true);
      loadPipelineStatus();
      onNotify(
        outcome.degraded ? 'Pipeline en modo degradado' : 'Keys y mappings validados',
        outcome.message,
        outcome.degraded ? 'warning' : 'success'
      );
    } catch (err) {
      onNotify('Error ejecutando pipeline de keys', String(err), 'error');
    } finally {
      setResolvingPipeline(false);
    }
  };

  const handleCheckUpdates = async () => {
    setChecking(true);
    try {
      const res = await tauriApi.checkForUpdates();
      setCheckResult(res);
      onNotify(
        res.updateAvailable ? 'Actualización detectada' : 'Todo actualizado',
        res.message,
        res.updateAvailable ? 'info' : 'success'
      );
    } catch (err) {
      onNotify('Error comprobando actualizaciones', String(err), 'error');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-5 pb-8">
      {/* Top Control & Installation Banner */}
      <section className="rounded-2xl gaming-panel p-5 space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-xl font-black text-white">
              Centro de Actualizaciones y Escaneo Inteligente
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Detecta automáticamente nuevas versiones de Fortnite, procesa únicamente los archivos
              que cambiaron y actualiza el catálogo sin bloquear el juego.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={handleCheckUpdates}
              disabled={checking || scanRunning}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              <SearchCheck className="w-4 h-4 text-cyan-400" />
              <span>{checking ? 'Comprobando...' : 'Comprobar actualizaciones'}</span>
            </button>

            {scanRunning ? (
              <button
                onClick={onCancelScan}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-lg cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Detener escaneo</span>
              </button>
            ) : (
              <>
                <button
                  onClick={() => onStartScan(false)}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5 text-amber-400" />
                  <span>Escaneo local (Offline)</span>
                </button>
                <button
                  onClick={() => onStartScan(true)}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-cyan-500/20 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Escaneo manual completo</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Installation Detection Status Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
            <div className="flex items-center gap-1.5 text-slate-400">
              <Gamepad2 className="w-4 h-4 text-cyan-400" />
              <span>Instalación de Fortnite</span>
            </div>
            <div className="font-bold text-white font-mono">
              {installation?.detected ? installation.appVersion : 'No detectada'}
            </div>
            <div className="text-[11px] text-slate-400 truncate" title={installation?.installLocation}>
              {installation?.detected
                ? `${installation.installLocation} (${installation.detectionMethodLabel})`
                : 'Configura una carpeta en Ajustes si Epic no está instalado'}
            </div>
            {installation?.installSizeBytes ? (
              <div className="text-[11px] text-slate-500">
                Tamaño manifiesto: {formatBytes(installation.installSizeBytes)}
              </div>
            ) : null}
          </div>

          <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
            <div className="flex items-center gap-1.5 text-slate-400">
              <Clock className="w-4 h-4 text-amber-400" />
              <span>Último escaneo e índice</span>
            </div>
            <div className="font-bold text-white">
              {formatDateTime(stats?.lastScanAt)}
            </div>
            <div className="text-[11px] text-slate-400">
              {stats?.indexedFilesCount ?? 0} archivos indexados ({stats?.protectedArchivesCount ?? 0}{' '}
              archivos nativos de Fortnite en solo lectura)
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
            <div className="flex items-center gap-1.5 text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Build de Fortnite-API</span>
            </div>
            <div className="font-bold text-white font-mono truncate">
              {stats?.apiBuildVersion || 'Sin sincronizar'}
            </div>
            <div className="text-[11px] text-emerald-400">
              Acceso compartido de solo lectura (no bloquea actualizaciones)
            </div>
          </div>
        </div>

        {/* Update check notification */}
        {pipelineStatus && (
          <div
            className={`p-3.5 rounded-xl border text-xs space-y-2 ${
              pipelineStatus.degraded
                ? 'bg-amber-950/40 border-amber-500/40 text-amber-100'
                : 'bg-slate-950/85 border-slate-800 text-slate-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="font-bold">
                Pipeline desatendido AES + Mappings ({pipelineStatus.detectedBuild || 'sin build'})
              </div>
              <button
                onClick={handleResolvePipeline}
                disabled={resolvingPipeline}
                className="px-3 py-1 rounded-lg bg-cyan-600/30 hover:bg-cyan-600/50 border border-cyan-400/40 text-cyan-100 text-[11px] font-bold disabled:opacity-50 cursor-pointer"
              >
                {resolvingPipeline ? 'Resolviendo...' : 'Resolver keys + mappings'}
              </button>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] text-slate-300">
              <div>
                Proveedor key: <strong className="text-white">{pipelineStatus.keyProvider || 'N/D'}</strong>
              </div>
              <div>
                Key validada: <strong className="text-white">{pipelineStatus.keyValidated ? 'Sí' : 'No'}</strong>
              </div>
              <div>
                Mappings (.usmap): <strong className="text-white">{pipelineStatus.mappingsValid ? 'Coherente' : 'Pendiente'}</strong>
              </div>
              <div>
                Inventario juego: <strong className="text-white">{pipelineStatus.gameCosmeticsCount}</strong>
              </div>
            </div>
            {pipelineStatus.degraded && pipelineStatus.degradedWarning && (
              <div className="text-[11px] text-amber-200">{pipelineStatus.degradedWarning}</div>
            )}
          </div>
        )}

        {checkResult && (
          <div
            className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
              checkResult.updateAvailable
                ? 'bg-cyan-950/50 border-cyan-500/40 text-cyan-100'
                : 'bg-emerald-950/40 border-emerald-500/30 text-emerald-100'
            }`}
          >
            {checkResult.updateAvailable ? (
              <AlertCircle className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="font-bold">{checkResult.message}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Comprobado: {formatDateTime(checkResult.checkedAt)}
              </div>
            </div>
          </div>
        )}

        {/* 7-Step Smart Pipeline Progress */}
        <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-slate-200">
              Flujo inteligente de actualización (7 pasos)
            </span>
            <span className="font-mono text-cyan-400 font-bold">
              {scanProgress ? `${Math.round(scanProgress.percent)}%` : 'Listo'}
            </span>
          </div>

          <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-cyan-400 to-violet-500 transition-all duration-300"
              style={{ width: `${scanProgress?.percent ?? 0}%` }}
            />
          </div>

          {scanProgress && (
            <div className="text-xs text-cyan-200">
              <strong>{scanProgress.stage}:</strong> {scanProgress.message}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1">
            {SMART_UPDATE_STEPS.map((label, idx) => {
              const stepNum = idx + 1;
              const currentStep = scanProgress?.stepIndex ?? 0;
              const done = currentStep > stepNum || (currentStep === 7 && !scanRunning);
              const active = scanRunning && currentStep === stepNum;
              return (
                <div
                  key={label}
                  className={`px-2.5 py-2 rounded-lg border text-[11px] flex items-center gap-2 ${
                    active
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-100 font-semibold'
                      : done
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                        : 'bg-slate-900/70 border-slate-800 text-slate-400'
                  }`}
                >
                  <CheckCircle2
                    className={`w-3.5 h-3.5 shrink-0 ${
                      done ? 'text-emerald-400' : active ? 'text-cyan-400 animate-pulse' : 'text-slate-600'
                    }`}
                  />
                  <span className="leading-tight">{label}</span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Visual Patch Diff & Version Comparator */}
      <section className="rounded-2xl gaming-panel p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <GitCompare className="w-5 h-5 text-cyan-400" />
              <span>Comparador de Versiones y Diff Visual de Parches</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Explora todas las novedades por categoría del parche actual o compara dos builds
              guardadas para ver cosméticos añadidos, nuevos estilos y elementos retirados.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => setDiffMode('highlights')}
              className={`px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer ${
                diffMode === 'highlights'
                  ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                  : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 inline mr-1" />
              Novedades parche {patchHighlights?.build || ''}
            </button>
            <button
              onClick={() => setDiffMode('compare')}
              className={`px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer ${
                diffMode === 'compare'
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                  : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-white'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5 inline mr-1" />
              Comparar Builds ({snapshots.length})
            </button>
            <button
              onClick={handleCaptureSnapshot}
              disabled={capturingSnapshot}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
              title="Guardar una fotografía del inventario de la build actual en SQLite"
            >
              <Camera className="w-3.5 h-3.5 text-cyan-400" />
              <span>{capturingSnapshot ? 'Guardando...' : 'Guardar snapshot'}</span>
            </button>
          </div>
        </div>

        {diffMode === 'highlights' ? (
          <div className="space-y-3">
            {/* Category Breakdown Bar */}
            {patchHighlights && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  onClick={() => setPatchCategory('all')}
                  className={`px-2.5 py-1 rounded-xl border text-xs font-bold cursor-pointer ${
                    patchCategory === 'all'
                      ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100'
                      : 'bg-slate-950/80 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  Todos ({patchHighlights.totalNew})
                </button>
                {patchHighlights.byCategory.map((c) => (
                  <button
                    key={c.category}
                    onClick={() => setPatchCategory(c.category)}
                    className={`px-2.5 py-1 rounded-xl border text-xs font-semibold cursor-pointer ${
                      patchCategory === c.category
                        ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100'
                        : 'bg-slate-950/80 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {c.label} ({c.count})
                  </button>
                ))}
              </div>
            )}

            {patchHighlights && patchHighlights.items.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3 max-h-[540px] overflow-y-auto pr-1">
                {patchHighlights.items.map((item) => (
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
              <div className="p-8 rounded-xl bg-slate-950/70 border border-slate-800 text-center text-xs text-slate-400">
                No hay cosméticos marcados como nuevos en esta categoría.
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {/* Build A vs Build B Selectors */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                  Build A (Base / Anterior)
                </label>
                <select
                  value={fromBuild}
                  onChange={(e) => setFromBuild(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                >
                  {snapshots.map((s) => (
                    <option key={s.build} value={s.build}>
                      Build {s.build} — {s.cosmeticCount.toLocaleString('es-ES')} ítems ({formatDateTime(s.capturedAt)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                  Build B (Nueva / Destino)
                </label>
                <select
                  value={toBuild}
                  onChange={(e) => setToBuild(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                >
                  {snapshots.map((s) => (
                    <option key={s.build} value={s.build}>
                      Build {s.build} — {s.cosmeticCount.toLocaleString('es-ES')} ítems ({formatDateTime(s.capturedAt)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-[11px] text-slate-400 bg-slate-950/80 border border-slate-800 rounded-xl p-2.5">
                {snapshots.length < 2
                  ? 'Se guarda automáticamente un snapshot en cada actualización de Fortnite. Cuando llegue el próximo parche (ej. 44.10) podrás comparar ambos al instante.'
                  : `Comparando Build ${fromBuild} → Build ${toBuild} desde snapshots locales SQLite.`}
              </div>
            </div>

            {buildDiff && (
              <div className="space-y-3">
                {/* Summary KPI Tabs */}
                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    onClick={() => setDiffTab('added')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      diffTab === 'added'
                        ? 'bg-emerald-500/20 border-emerald-400'
                        : 'bg-slate-950/80 border-slate-800 hover:border-emerald-500/40'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                      <Plus className="w-4 h-4" />
                      <span>Añadidos</span>
                    </div>
                    <div className="text-2xl font-black text-white mt-0.5">
                      +{buildDiff.addedCount.toLocaleString('es-ES')}
                    </div>
                  </button>

                  <button
                    onClick={() => setDiffTab('modified')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      diffTab === 'modified'
                        ? 'bg-amber-500/20 border-amber-400'
                        : 'bg-slate-950/80 border-slate-800 hover:border-amber-500/40'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
                      <Layers className="w-4 h-4" />
                      <span>Nuevos estilos / Cambios</span>
                    </div>
                    <div className="text-2xl font-black text-white mt-0.5">
                      ~{buildDiff.modifiedCount.toLocaleString('es-ES')}
                    </div>
                  </button>

                  <button
                    onClick={() => setDiffTab('removed')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      diffTab === 'removed'
                        ? 'bg-rose-500/20 border-rose-400'
                        : 'bg-slate-950/80 border-slate-800 hover:border-rose-500/40'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-rose-300">
                      <Minus className="w-4 h-4" />
                      <span>Retirados</span>
                    </div>
                    <div className="text-2xl font-black text-white mt-0.5">
                      -{buildDiff.removedCount.toLocaleString('es-ES')}
                    </div>
                  </button>
                </div>

                {/* Diff Content Grid */}
                {diffTab === 'added' && (
                  buildDiff.added.length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3 max-h-[460px] overflow-y-auto pr-1">
                      {buildDiff.added.map((item) => (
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
                    <p className="text-xs text-slate-400 p-4 text-center bg-slate-950/60 rounded-xl">
                      No hay cosméticos añadidos entre Build {buildDiff.fromBuild} y Build {buildDiff.toBuild}.
                    </p>
                  )
                )}

                {diffTab === 'modified' && (
                  buildDiff.modified.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[460px] overflow-y-auto pr-1">
                      {buildDiff.modified.map((m) => (
                        <button
                          key={m.item.id}
                          onClick={() => onSelectCosmetic(m.item)}
                          className="flex items-center gap-3 p-2.5 rounded-xl bg-slate-950/85 border border-amber-500/30 hover:border-amber-400 text-left cursor-pointer"
                        >
                          {m.item.smallIconUrl || m.item.iconUrl ? (
                            <img
                              src={m.item.smallIconUrl || m.item.iconUrl || ''}
                              alt={m.item.name}
                              className="w-12 h-12 rounded-lg object-contain bg-slate-900 p-1 shrink-0"
                            />
                          ) : null}
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-white truncate">{m.item.name}</div>
                            <div className="text-[11px] text-amber-300 mt-0.5">{m.changeSummary}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400 p-4 text-center bg-slate-950/60 rounded-xl">
                      Sin cambios de estilos o metadatos entre Build {buildDiff.fromBuild} y Build {buildDiff.toBuild}.
                    </p>
                  )
                )}

                {diffTab === 'removed' && (
                  buildDiff.removed.length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-[420px] overflow-y-auto pr-1">
                      {buildDiff.removed.map((r) => (
                        <div
                          key={r.id}
                          className="p-2.5 rounded-xl bg-rose-950/30 border border-rose-500/30 flex items-center gap-2.5"
                        >
                          {r.iconUrl && (
                            <img
                              src={r.iconUrl}
                              alt={r.name}
                              className="w-10 h-10 rounded-lg object-contain bg-slate-900 p-1 shrink-0"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-rose-100 truncate">{r.name}</div>
                            <div className="text-[10px] text-rose-300/80 font-mono truncate">{r.id}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400 p-4 text-center bg-slate-950/60 rounded-xl">
                      No se retiró ningún cosmético entre Build {buildDiff.fromBuild} y Build {buildDiff.toBuild}.
                    </p>
                  )
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Scan History Table */}
      <section className="rounded-2xl gaming-panel p-5 space-y-3">
        <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300">
          Historial de escaneos y sincronizaciones
        </h3>

        {history.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">Fecha</th>
                  <th className="py-2 pr-3">Tipo</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Archivos (Omitidos / Cambiados)</th>
                  <th className="py-2 pr-3">Catálogo</th>
                  <th className="py-2 pr-3">Duración</th>
                  <th className="py-2">Resumen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {history.map((row) => (
                  <tr key={row.scanId} className="hover:bg-slate-900/50">
                    <td className="py-2.5 pr-3 text-slate-300 whitespace-nowrap">
                      {formatDateTime(row.finishedAt)}
                    </td>
                    <td className="py-2.5 pr-3 uppercase font-semibold text-slate-400">
                      {row.triggerType}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold text-[10px] uppercase ${
                          row.status === 'completed'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : row.status === 'cancelled'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-slate-300">
                      {row.filesTotal} ({row.filesUnchanged} sin cambios /{' '}
                      {row.filesAdded + row.filesModified + row.filesRemoved} cambios)
                    </td>
                    <td className="py-2.5 pr-3 text-cyan-300 font-semibold">
                      {row.cosmeticsSynced > 0
                        ? `${row.cosmeticsSynced.toLocaleString('es-ES')} (+${row.newCosmeticsDetected})`
                        : 'Solo local'}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-400 whitespace-nowrap">
                      {(row.durationMs / 1000).toFixed(2)}s
                    </td>
                    <td className="py-2.5 text-slate-300 max-w-sm truncate" title={row.summary}>
                      {row.summary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-slate-500 py-4">
            Todavía no hay escaneos registrados. Ejecuta un escaneo manual arriba para comenzar.
          </p>
        )}
      </section>
    </div>
  );
};
