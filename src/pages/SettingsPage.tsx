import React, { useEffect, useState } from 'react';
import {
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  Database,
  Save,
  RotateCcw,
  WifiOff,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  FileJson,
  Gamepad2,
  Rocket,
  Clock,
  Activity,
  Keyboard,
  KeyRound,
  Copy,
  Trash2,
  DownloadCloud,
  GitBranch,
  Loader2,
} from 'lucide-react';
import {
  DEFAULT_VIEWER_HOTKEYS,
  formatViewerHotkeyLabel,
  getAllViewerHotkeys,
  setViewerHotkey,
  type ViewerHotkeyAction,
  type ViewerHotkeysMap,
} from '../hooks/useViewerFullscreen';
import {
  formatBytes,
  formatDateTime,
  type AppSettings,
  type AppUpdateInfo,
  type AppUpdateProgressEvent,
  type ContentStatusSnapshot,
  type DashboardStats,
  type FortniteInstallation,
  type KeyValidationReport,
  type PakKeyStatus,
  type PipelineStatus,
  type StorageInfo,
} from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { ResourceLibraryManager } from '../components/ResourceLibraryManager';

interface SettingsPageProps {
  installation: FortniteInstallation | null;
  stats: DashboardStats | null;
  onInstallationChange: (inst: FortniteInstallation) => void;
  onSettingsSaved: () => void;
  onNotify: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
  appUpdateInfo?: AppUpdateInfo | null;
  appUpdateProgress?: AppUpdateProgressEvent | null;
  appUpdating?: boolean;
  onAppUpdateFound?: (info: AppUpdateInfo) => void;
  onInstallAppUpdate?: () => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  installation,
  stats,
  onInstallationChange,
  onSettingsSaved,
  onNotify,
  appUpdateInfo = null,
  appUpdateProgress = null,
  appUpdating = false,
  onAppUpdateFound,
  onInstallAppUpdate,
}) => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [pipelineStatus, setPipelineStatus] = useState<PipelineStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [githubRepo, setGithubRepo] = useState('');
  const [savingRepo, setSavingRepo] = useState(false);
  const [checkingAppUpdate, setCheckingAppUpdate] = useState(false);
  const [localAppUpdate, setLocalAppUpdate] = useState<AppUpdateInfo | null>(appUpdateInfo);
  const [manualAesKey, setManualAesKey] = useState('');
  const [applyingManualAes, setApplyingManualAes] = useState(false);
  const [keyValidationReport, setKeyValidationReport] = useState<KeyValidationReport | null>(null);
  const [validatingKeys, setValidatingKeys] = useState(false);
  const [contentStatus, setContentStatus] = useState<ContentStatusSnapshot | null>(null);
  const [selectedCacheBuild, setSelectedCacheBuild] = useState<string>('');
  const [cacheWarnLimitMb, setCacheWarnLimitMb] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('fn_cache_warn_limit_mb'));
      return Number.isFinite(saved) && saved >= 100 ? saved : 5120;
    } catch {
      return 5120;
    }
  });
  const [retryingPak, setRetryingPak] = useState<string | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [viewerHotkeys, setViewerHotkeysState] = useState<ViewerHotkeysMap>(() =>
    getAllViewerHotkeys()
  );
  const [capturingAction, setCapturingAction] = useState<ViewerHotkeyAction | null>(null);

  useEffect(() => {
    if (appUpdateInfo) setLocalAppUpdate(appUpdateInfo);
  }, [appUpdateInfo]);

  useEffect(() => {
    if (!capturingAction) return;
    const actionLabels: Record<ViewerHotkeyAction, string> = {
      exitFullscreen: 'restaurar HUD y salir de pantalla completa',
      gliderRedeploy: 'redesplegar el ala delta',
      recordToggle: 'iniciar / detener la grabación del visor 3D',
      replayAction: 'repetir el gesto, baile o gesto de compañero desde el principio',
    };
    const onCaptureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // Ignore bare modifier keys so user can press an actual trigger key
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
        return;
      }
      const nextCode = e.code || e.key || DEFAULT_VIEWER_HOTKEYS[capturingAction];
      const saved = setViewerHotkey(capturingAction, nextCode);
      setViewerHotkeysState(getAllViewerHotkeys());
      setCapturingAction(null);
      onNotify(
        'Tecla del visor 3D actualizada',
        `Pulsa "${formatViewerHotkeyLabel(saved)}" para ${actionLabels[capturingAction]}.`,
        'success'
      );
    };
    window.addEventListener('keydown', onCaptureKey, { capture: true });
    return () => window.removeEventListener('keydown', onCaptureKey, { capture: true });
  }, [capturingAction, onNotify]);

  const loadContentStatus = async (buildOverride?: string | null, limitMb = cacheWarnLimitMb) => {
    try {
      const snap = await tauriApi.getContentStatus(buildOverride ?? (selectedCacheBuild || null), limitMb);
      setContentStatus(snap);
      if (!selectedCacheBuild && snap.selectedBuild) {
        setSelectedCacheBuild(snap.selectedBuild);
      }
    } catch {
      // non-blocking
    }
  };

  const handleRetryContentPak = async (pakName?: string | null) => {
    setRetryingPak(pakName ?? '__all__');
    try {
      const snap = await tauriApi.retryContentPak(
        pakName ?? null,
        true,
        selectedCacheBuild || null,
        cacheWarnLimitMb
      );
      setContentStatus(snap);
      onNotify(
        pakName ? `Pak reintentado: ${pakName}` : 'Paks y dynamicKeys reintentados',
        `${snap.validPaks} válidos · ${snap.missingDynamicKeyPaks} sin dynamicKey · ${snap.corruptPaks} corruptos`,
        snap.mode === 'ERROR' ? 'error' : 'info'
      );
    } catch (err) {
      onNotify('Error reintentando pak', String(err), 'error');
    } finally {
      setRetryingPak(null);
    }
  };

  const handleClearBuildCache = async (buildToClear?: string | null) => {
    setClearingCache(true);
    try {
      const snap = await tauriApi.clearBuildCacheManual(buildToClear ?? null, cacheWarnLimitMb);
      setContentStatus(snap);
      onNotify(
        buildToClear ? `Caché borrada (${buildToClear})` : 'Todas las cachés borradas',
        'Limpieza manual completada.',
        'success'
      );
    } catch (err) {
      onNotify('Error borrando caché', String(err), 'error');
    } finally {
      setClearingCache(false);
    }
  };

  const loadAll = () => {
    tauriApi.getSettings().then(setSettings).catch(() => {});
    tauriApi.getStorageInfo().then(setStorage).catch(() => {});
    tauriApi.getPipelineStatus().then(setPipelineStatus).catch(() => {});
    tauriApi.getGithubUpdateRepo().then(setGithubRepo).catch(() => {});
    void loadContentStatus();
  };

  const handleRunKeyValidation = async (overrideKey?: string) => {
    setValidatingKeys(true);
    try {
      const keyToTest = (overrideKey ?? manualAesKey).trim() || null;
      const report = await tauriApi.validateAesKeyDiagnostics(keyToTest, null);
      setKeyValidationReport(report);
    } catch (err) {
      onNotify('Error validando clave AES', String(err), 'error');
    } finally {
      setValidatingKeys(false);
    }
  };

  const handleCopyValidationReport = async () => {
    if (!keyValidationReport?.textReport) return;
    try {
      await navigator.clipboard.writeText(keyValidationReport.textReport);
      onNotify(
        'Informe copiado',
        'Se ha copiado el informe completo de validación AES al portapapeles.',
        'success'
      );
    } catch (err) {
      onNotify('Error copiando informe', String(err), 'error');
    }
  };

  const statusBadgeClass = (st: PakKeyStatus): string => {
    switch (st) {
      case 'VALID':
        return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
      case 'PAK_NOT_ENCRYPTED':
        return 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40';
      case 'DYNAMIC_KEY_MISSING':
      case 'KEY_STALE_BUILD':
        return 'bg-amber-500/20 text-amber-200 border-amber-500/40';
      default:
        return 'bg-rose-500/20 text-rose-200 border-rose-500/40';
    }
  };

  const handleApplyManualAes = async () => {
    const trimmed = manualAesKey.trim();
    if (!trimmed) return;
    setApplyingManualAes(true);
    try {
      const updatedStatus = await tauriApi.applyManualAesKey(trimmed);
      setPipelineStatus(updatedStatus);
      setManualAesKey('');
      onNotify(
        'Clave AES validada y aplicada',
        `Clave aplicada para Fortnite ${updatedStatus.publishedBuild ?? updatedStatus.detectedBuild ?? ''}.`,
        'success'
      );
      onSettingsSaved();
      void handleRunKeyValidation('');
    } catch (err) {
      onNotify('Clave AES rechazada', String(err), 'error');
      void handleRunKeyValidation(trimmed);
    } finally {
      setApplyingManualAes(false);
    }
  };

  const handleSaveGithubRepo = async () => {
    setSavingRepo(true);
    try {
      const normalized = await tauriApi.setGithubUpdateRepo(githubRepo);
      setGithubRepo(normalized);
      onNotify(
        normalized ? 'Repositorio de GitHub guardado' : 'Repositorio restablecido',
        normalized
          ? `La app comprobará actualizaciones automáticamente en github.com/${normalized}`
          : 'Se borró el repositorio personalizado.',
        'success'
      );
      if (normalized) {
        await handleCheckAppUpdate();
      }
    } catch (err) {
      onNotify('Repositorio inválido', String(err), 'error');
    } finally {
      setSavingRepo(false);
    }
  };

  const handleCheckAppUpdate = async () => {
    setCheckingAppUpdate(true);
    try {
      const info = await tauriApi.checkAppGithubUpdate();
      setLocalAppUpdate(info);
      onAppUpdateFound?.(info);
      onNotify(
        info.updateAvailable
          ? '¡Nueva actualización disponible!'
          : info.ciBuilding
            ? 'Compilación en curso en GitHub'
            : 'Comprobación completada',
        info.statusMessage,
        info.updateAvailable ? 'success' : 'info'
      );
    } catch (err) {
      onNotify('Error comprobando GitHub', String(err), 'error');
    } finally {
      setCheckingAppUpdate(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleAutoDetect = async () => {
    try {
      const inst = await tauriApi.detectFortniteInstallation();
      onInstallationChange(inst);
      loadAll();
      onSettingsSaved();
      onNotify(
        inst.detected ? 'Fortnite detectado automáticamente' : 'Fortnite no detectado',
        inst.detected
          ? `Versión ${inst.appVersion} en ${inst.installLocation}`
          : inst.note || 'No se encontró Fortnite en installations.jsonl ni manifiestos .item.',
        inst.detected ? 'success' : 'warning'
      );
    } catch (err) {
      onNotify('Error de detección', String(err), 'error');
    }
  };

  const handleSelectManualFolder = async () => {
    try {
      const folder = await tauriApi.pickFolder('Seleccionar carpeta de instalación de Fortnite');
      if (!folder) return;
      const inst = await tauriApi.setManualFortniteFolder(folder);
      onInstallationChange(inst);
      loadAll();
      onSettingsSaved();
      onNotify(
        'Carpeta de Fortnite guardada',
        `Ruta recordada en modo estrictamente solo lectura: ${folder}`,
        'success'
      );
    } catch (err) {
      onNotify('Error seleccionando carpeta', String(err), 'error');
    }
  };

  const handleClearManualFolder = async () => {
    try {
      const inst = await tauriApi.clearManualFortniteFolder();
      onInstallationChange(inst);
      loadAll();
      onSettingsSaved();
      onNotify('Ruta manual restablecida', 'Se volvió a la detección automática de Epic.', 'info');
    } catch (err) {
      onNotify('Error', String(err), 'error');
    }
  };

  const handleSelect3DFolder = async () => {
    if (!settings) return;
    const folder = await tauriApi.pickFolder(
      'Seleccionar carpeta de modelos y animaciones 3D autorizados (.glb/.gltf/.fbx)'
    );
    if (!folder) return;
    setSettings({ ...settings, authorized3dFolder: folder });
  };

  const handleSaveSettings = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const saved = await tauriApi.saveSettings(settings);
      setSettings(saved);
      onSettingsSaved();
      onNotify('Configuración guardada', 'Los cambios se han aplicado y guardado en SQLite.', 'success');
    } catch (err) {
      onNotify('Error guardando ajustes', String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const syncStatusLabel = !stats
    ? 'Comprobando...'
    : stats.offlineMode
      ? `Offline listo (${stats.totalCosmetics.toLocaleString('es-ES')} cosméticos en SQLite)`
      : stats.totalCosmetics > 0
        ? `Sincronizado (${stats.totalCosmetics.toLocaleString('es-ES')} cosméticos en SQLite)`
        : 'Pendiente de sincronizar';

  return (
    <div className="space-y-5 pb-8 max-w-5xl">
      {/* 1. Diagnóstico Visual y Detección Automática de Fortnite */}
      <section className="rounded-2xl gaming-panel p-5 space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-lg font-black text-white">
              Diagnóstico y Detección Automática de Fortnite
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Compatible con el nuevo Epic Games Launcher (<code className="text-cyan-300">installations.jsonl</code>),
              Registro de Windows, manifiestos <code className="text-cyan-300">.item</code> clásicos y selección manual.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleAutoDetect}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-cyan-400" />
              <span>Re-detectar Epic</span>
            </button>
            <button
              onClick={handleSelectManualFolder}
              className="px-3 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 text-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Seleccionar carpeta manual</span>
            </button>
            {settings?.manualFortnitePath && (
              <button
                onClick={handleClearManualFolder}
                className="px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-400 flex items-center gap-1 cursor-pointer"
                title="Volver a detección automática"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Automático</span>
              </button>
            )}
          </div>
        </div>

        {/* 3 Tarjetas de Diagnóstico de Componentes Epic */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {/* Epic Games Launcher */}
          <div
            className={`p-3.5 rounded-xl border space-y-1.5 ${
              installation?.launcherDetected
                ? 'bg-emerald-950/25 border-emerald-500/35'
                : 'bg-slate-950/85 border-slate-800'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-bold text-slate-200">
                <Rocket className="w-4 h-4 text-cyan-400" />
                Epic Games Launcher
              </span>
              {installation?.launcherDetected ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[10px] flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  Detectado
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 font-semibold text-[10px] flex items-center gap-1">
                  <XCircle className="w-3 h-3" />
                  No detectado
                </span>
              )}
            </div>
            <div
              className="text-[11px] font-mono text-slate-400 truncate"
              title={installation?.launcherPath || ''}
            >
              {installation?.launcherPath || 'No localizado en LOCALAPPDATA / Program Files'}
            </div>
          </div>

          {/* Archivo installations.jsonl */}
          <div
            className={`p-3.5 rounded-xl border space-y-1.5 ${
              installation?.installationsJsonlDetected
                ? 'bg-emerald-950/25 border-emerald-500/35'
                : 'bg-slate-950/85 border-slate-800'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-bold text-slate-200">
                <FileJson className="w-4 h-4 text-violet-400" />
                installations.jsonl
              </span>
              {installation?.installationsJsonlDetected ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[10px] flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  Detectado
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 font-semibold text-[10px] flex items-center gap-1">
                  <XCircle className="w-3 h-3" />
                  No detectado
                </span>
              )}
            </div>
            <div
              className="text-[11px] font-mono text-slate-400 truncate"
              title={installation?.installationsJsonlPath || ''}
            >
              {installation?.installationsJsonlPath ||
                'Se usan manifiestos .item clásicos si están disponibles'}
            </div>
          </div>

          {/* Fortnite */}
          <div
            className={`p-3.5 rounded-xl border space-y-1.5 ${
              installation?.detected
                ? 'bg-emerald-950/25 border-emerald-500/35'
                : 'bg-amber-950/25 border-amber-500/35'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-bold text-slate-200">
                <Gamepad2 className="w-4 h-4 text-emerald-400" />
                Fortnite
              </span>
              {installation?.detected ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[10px] flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  Detectado
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold text-[10px] flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" />
                  No detectado
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-300 truncate">
              {installation?.detected
                ? installation.paksDirExists
                  ? 'Estructura FortniteGame\\Content\\Paks validada'
                  : 'Carpeta encontrada (sin Paks)'
                : 'Selecciona una carpeta manual como alternativa'}
            </div>
          </div>
        </div>

        {/* Detalle Completo de Instalación, Versión, Último Escaneo y Sincronización */}
        <div className="p-4 rounded-xl bg-slate-950/85 border border-slate-800 space-y-2.5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-slate-300">
            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Ruta de instalación</div>
              <code className="text-slate-100 break-all font-mono">
                {installation?.detected
                  ? installation.installLocation
                  : 'No detectada'}
              </code>
            </div>

            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Versión instalada</div>
              <code className="text-cyan-300 font-bold font-mono break-all">
                {installation?.detected
                  ? installation.appVersion
                  : 'No detectada'}
              </code>
            </div>

            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Sistema de detección</div>
              <div className="text-slate-200 font-semibold">
                {installation?.detectionMethodLabel || 'No detectado'}
              </div>
            </div>

            {pipelineStatus && (
              <div className="space-y-0.5">
                <div className="text-[11px] text-slate-500">Pipeline AES / Mappings</div>
                <div className="text-slate-200 font-semibold">
                  Build {pipelineStatus.detectedBuild || 'N/D'} (UE {pipelineStatus.expectedUeVersion || '?'}) •{' '}
                  {pipelineStatus.keyValidated ? `Key OK (${pipelineStatus.keyProvider})` : 'Sin key validada'} •{' '}
                  {pipelineStatus.cachedModelsCount} modelos cacheados
                </div>
              </div>
            )}

            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Registro AppDataPath</div>
              <div className="text-slate-400 font-mono text-[11px] truncate">
                {installation?.registryAppDataPath ||
                  'No definido en el Registro (usando alternativa %LOCALAPPDATA%)'}
              </div>
            </div>

            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                <Clock className="w-3 h-3 text-amber-400" />
                <span>Último escaneo</span>
              </div>
              <div className="text-slate-200 font-semibold">
                {formatDateTime(stats?.lastScanAt || settings?.lastScanAt)}
              </div>
            </div>

            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                <Activity className="w-3 h-3 text-emerald-400" />
                <span>Estado de sincronización</span>
              </div>
              <div className="text-emerald-300 font-semibold">{syncStatusLabel}</div>
            </div>
          </div>

          {installation?.note && (
            <p className="text-slate-400 leading-relaxed pt-2 border-t border-slate-800/80">
              {installation.note}
            </p>
          )}
        </div>
      </section>

      {/* 2. Updates, Offline Mode & Authorized 3D Library */}
      {settings && (
        <section className="rounded-2xl gaming-panel p-5 space-y-4">
          <h3 className="text-base font-black text-white">
            Actualizaciones automáticas, modo offline y biblioteca 3D autorizada
          </h3>

          <div className="space-y-3 text-xs">
            {/* Authorized 3D Folder */}
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0 flex-1">
                <div className="font-bold text-slate-200">
                  Carpeta de modelos y animaciones 3D estándar (.glb, .gltf, .fbx)
                </div>
                <div className="text-slate-400 truncate mt-0.5">
                  {settings.authorized3dFolder ||
                    'No configurada (puedes añadir una carpeta con modelos autorizados para indexarlos automáticamente)'}
                </div>
              </div>
              <button
                onClick={handleSelect3DFolder}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
                <span>Elegir carpeta</span>
              </button>
            </div>

            {/* Periodic Auto-check */}
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-3 flex-wrap">
              <div>
                <div className="font-bold text-slate-200">
                  Comprobación periódica de actualizaciones de Fortnite
                </div>
                <div className="text-slate-400 mt-0.5">
                  Comprueba en segundo plano cambios en el manifiesto de Epic o nuevas builds de
                  Fortnite-API y actualiza el índice automáticamente.
                </div>
              </div>
              <div className="flex items-center gap-3">
                <select
                  value={settings.autoCheckIntervalMinutes}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      autoCheckIntervalMinutes: parseInt(e.target.value, 10),
                    })
                  }
                  disabled={!settings.autoCheckEnabled}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 disabled:opacity-40"
                >
                  <option value={15}>Cada 15 min</option>
                  <option value={30}>Cada 30 min</option>
                  <option value={60}>Cada 60 min</option>
                  <option value={180}>Cada 3 horas</option>
                </select>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.autoCheckEnabled}
                    onChange={(e) =>
                      setSettings({ ...settings, autoCheckEnabled: e.target.checked })
                    }
                    className="w-4 h-4 accent-cyan-500"
                  />
                  <span className="font-semibold text-slate-200">Activo</span>
                </label>
              </div>
            </div>

            {/* 3D Viewer Customizable Hotkeys */}
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-cyan-400 shrink-0" />
                <div className="font-bold text-slate-200">
                  Atajos de teclado del Visor 3D (personalizables)
                </div>
              </div>
              <div className="space-y-2.5">
                {(
                  [
                    {
                      action: 'exitFullscreen' as ViewerHotkeyAction,
                      title: 'Restaurar HUD y salir de pantalla completa',
                      desc: 'Minimiza el visor 3D y muestra de nuevo toda la información cuando ocultas el HUD o estás en pantalla completa.',
                    },
                    {
                      action: 'gliderRedeploy' as ViewerHotkeyAction,
                      title: 'Redesplegar ala delta',
                      desc: 'Vuelve a reproducir la animación de despliegue, efectos VFX y sonido original del ala delta en el visor 3D o Estudio.',
                    },
                    {
                      action: 'recordToggle' as ViewerHotkeyAction,
                      title: 'Iniciar / detener grabación del visor 3D',
                      desc: 'Pulsa una vez para empezar a grabar el visor 3D en vídeo (MP4/WebM) y vuelve a pulsar la misma tecla para detener y guardar.',
                    },
                    {
                      action: 'replayAction' as ViewerHotkeyAction,
                      title: 'Repetir gesto, baile o gesto de compañero',
                      desc: 'Reinicia desde el principio (t = 0) el baile, gesto o gesto de compañero activo junto con sus efectos y audio original.',
                    },
                  ] as const
                ).map(({ action, title, desc }) => {
                  const currentCode = viewerHotkeys[action];
                  const defaultCode = DEFAULT_VIEWER_HOTKEYS[action];
                  const isCapturing = capturingAction === action;
                  return (
                    <div
                      key={action}
                      className="p-2.5 rounded-lg bg-slate-900/60 border border-slate-800/90 flex items-center justify-between gap-3 flex-wrap"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-slate-200">{title}</div>
                        <div className="text-slate-400 text-[11px] mt-0.5">{desc}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="px-3 py-1.5 rounded-lg bg-slate-950 border border-cyan-500/40 font-mono font-bold text-cyan-300">
                          {isCapturing ? 'Pulsa una tecla...' : formatViewerHotkeyLabel(currentCode)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setCapturingAction(isCapturing ? null : action)}
                          className={`px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                            isCapturing
                              ? 'bg-amber-500/20 border-amber-400 text-amber-200 animate-pulse'
                              : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                          }`}
                        >
                          {isCapturing ? 'Esperando tecla...' : 'Cambiar tecla'}
                        </button>
                        {currentCode !== defaultCode && (
                          <button
                            type="button"
                            onClick={() => {
                              setViewerHotkey(action, defaultCode);
                              setViewerHotkeysState(getAllViewerHotkeys());
                              setCapturingAction(null);
                              onNotify(
                                'Tecla restablecida',
                                `Se ha restaurado la tecla por defecto (${formatViewerHotkeyLabel(defaultCode)}).`,
                                'info'
                              );
                            }}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                            title={`Restablecer a ${formatViewerHotkeyLabel(defaultCode)}`}
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{formatViewerHotkeyLabel(defaultCode)}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Manual AES Key (Optional, always validated via KeyValidator) */}
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <KeyRound className="w-4 h-4 text-cyan-400 mt-0.5 shrink-0" />
                <div>
                  <div className="font-bold text-slate-200">
                    Clave AES manual (opcional, validada antes de guardar)
                  </div>
                  <div className="text-slate-400 mt-0.5">
                    Si sale un parche nuevo y ya tienes la mainKey (64 caracteres hex) antes de que
                    se publique en las APIs, pégala aquí. La app la validará contra tus .pak con
                    CUE4Parse antes de aplicarla.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="text"
                  value={manualAesKey}
                  onChange={(e) => setManualAesKey(e.target.value)}
                  placeholder="0x... (64 caracteres hexadecimales)"
                  className="flex-1 min-w-[260px] px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400/60"
                />
                <button
                  type="button"
                  onClick={() => void handleApplyManualAes()}
                  disabled={applyingManualAes || manualAesKey.trim().length < 64}
                  className="px-3.5 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/50 text-cyan-100 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                >
                  {applyingManualAes ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5" />
                  )}
                  <span>{applyingManualAes ? 'Validando…' : 'Validar y aplicar'}</span>
                </button>
              </div>

              {/* Panel: Validación de clave */}
              <div className="mt-3 pt-3 border-t border-slate-800/90 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-200">Validación de clave</span>
                    {keyValidationReport && (
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[11px] font-mono font-bold ${statusBadgeClass(keyValidationReport.globalStatus)}`}
                      >
                        {keyValidationReport.globalStatus}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleRunKeyValidation()}
                      disabled={validatingKeys}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${validatingKeys ? 'animate-spin' : ''}`} />
                      <span>Revalidar</span>
                    </button>
                    {keyValidationReport && (
                      <button
                        type="button"
                        onClick={() => void handleCopyValidationReport()}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Copiar informe</span>
                      </button>
                    )}
                  </div>
                </div>

                {keyValidationReport && (
                  <div className="space-y-2">
                    <div className="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800 text-slate-200 space-y-1">
                      <div className="font-semibold">{keyValidationReport.globalMessage}</div>
                      <div className="text-[11px] text-slate-400 font-mono flex items-center gap-3 flex-wrap">
                        <span>Build local: {keyValidationReport.localBuild ?? 'N/D'}</span>
                        <span>Build clave: {keyValidationReport.keyBuild ?? 'N/D'}</span>
                        <span>Prefijo: {keyValidationReport.keyPrefix ?? 'ninguno'}</span>
                        <span>
                          Paks: {keyValidationReport.totalPaks} ({keyValidationReport.validCount} válidos,{' '}
                          {keyValidationReport.unencryptedCount} sin cifrar,{' '}
                          {keyValidationReport.failedCount} con fallo)
                        </span>
                      </div>
                    </div>

                    {keyValidationReport.paks.length > 0 && (
                      <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/90">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-slate-900/90 text-slate-400 sticky top-0">
                            <tr>
                              <th className="px-2.5 py-1.5 font-semibold">Pak</th>
                              <th className="px-2.5 py-1.5 font-semibold">Estado</th>
                              <th className="px-2.5 py-1.5 font-semibold">GUID</th>
                              <th className="px-2.5 py-1.5 font-semibold">Detalle</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70">
                            {keyValidationReport.paks.map((p) => (
                              <tr key={p.pakPath} className="hover:bg-slate-900/50">
                                <td className="px-2.5 py-1.5 font-mono text-slate-200 whitespace-nowrap">
                                  {p.pakName}
                                  {p.isWitness && (
                                    <span className="ml-1.5 px-1 py-0.2 rounded bg-cyan-500/20 text-cyan-300 text-[10px]">
                                      testigo
                                    </span>
                                  )}
                                </td>
                                <td className="px-2.5 py-1.5 whitespace-nowrap">
                                  <span
                                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-bold ${statusBadgeClass(p.status)}`}
                                  >
                                    {p.status}
                                  </span>
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-slate-400 whitespace-nowrap">
                                  {p.guid.slice(0, 12)}…
                                </td>
                                <td className="px-2.5 py-1.5 text-slate-300">{p.message}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Panel: Estado de contenido (Modo degradado + Caché por build + DynamicKeys por GUID) */}
              {contentStatus && (
                <div className="mt-3 pt-3 border-t border-slate-800/90 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-200">Estado de contenido</span>
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[11px] font-mono font-bold ${
                          contentStatus.mode === 'OK'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : contentStatus.mode === 'DEGRADADO'
                              ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                              : 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                        }`}
                      >
                        {contentStatus.mode}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void handleRetryContentPak(null)}
                        disabled={retryingPak !== null}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 text-cyan-400 ${retryingPak === '__all__' ? 'animate-spin' : ''}`}
                        />
                        <span>Reintentar todos</span>
                      </button>
                      <a
                        href="https://fnlookup.github.io/aes/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <span>Abrir fnlookup</span>
                      </a>
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-300">{contentStatus.reason}</p>

                  {/* Counters */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800">
                      <div className="text-[10px] text-slate-400">Paks válidos</div>
                      <div className="font-mono font-black text-emerald-300 text-sm">
                        {contentStatus.validPaks + contentStatus.unencryptedPaks}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800">
                      <div className="text-[10px] text-slate-400">Omitidos (sin dynamicKey)</div>
                      <div className="font-mono font-black text-amber-300 text-sm">
                        {contentStatus.missingDynamicKeyPaks + contentStatus.wrongDynamicKeyPaks}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800">
                      <div className="text-[10px] text-slate-400">Paks corruptos</div>
                      <div className="font-mono font-black text-rose-300 text-sm">
                        {contentStatus.corruptPaks}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800">
                      <div className="text-[10px] text-slate-400">DynamicKeys (keys.db)</div>
                      <div className="font-mono font-black text-cyan-300 text-sm">
                        {contentStatus.dynamicKeysStored}
                      </div>
                    </div>
                  </div>

                  {/* Build selector + cache status + manual cleanup */}
                  <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-slate-200">Build:</span>
                        <select
                          value={selectedCacheBuild || contentStatus.selectedBuild || ''}
                          onChange={(e) => {
                            const nextBuild = e.target.value;
                            setSelectedCacheBuild(nextBuild);
                            void loadContentStatus(nextBuild, cacheWarnLimitMb);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-slate-100"
                        >
                          {Array.from(
                            new Set([
                              ...(contentStatus.localBuild ? [contentStatus.localBuild] : []),
                              ...contentStatus.cachedBuilds.map((b) => b.build),
                            ])
                          ).map((b) => {
                            const cachedInfo = contentStatus.cachedBuilds.find((cb) => cb.build === b);
                            return (
                              <option key={b} value={b}>
                                {b} — Caché: {cachedInfo?.manifestValid ? 'Sí' : 'No'}
                              </option>
                            );
                          })}
                        </select>
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold border ${
                            contentStatus.hasValidCache
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          Caché disponible: {contentStatus.hasValidCache ? 'Sí' : 'No'}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <label className="text-[11px] text-slate-400 flex items-center gap-1">
                          <span>Aviso límite (MB):</span>
                          <input
                            type="number"
                            min={100}
                            step={256}
                            value={cacheWarnLimitMb}
                            onChange={(e) => {
                              const v = Math.max(100, Number(e.target.value) || 5120);
                              setCacheWarnLimitMb(v);
                              try {
                                window.localStorage.setItem('fn_cache_warn_limit_mb', String(v));
                              } catch {
                                // ignore
                              }
                              void loadContentStatus(selectedCacheBuild || null, v);
                            }}
                            className="w-20 px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-xs font-mono text-slate-200"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={clearingCache || !(selectedCacheBuild || contentStatus.selectedBuild)}
                          onClick={() =>
                            void handleClearBuildCache(selectedCacheBuild || contentStatus.selectedBuild)
                          }
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-400/50 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-45"
                        >
                          <Trash2 className="w-3 h-3 text-rose-400" />
                          <span>Borrar caché de esta build</span>
                        </button>
                        <button
                          type="button"
                          disabled={clearingCache || contentStatus.cachedBuilds.length === 0}
                          onClick={() => void handleClearBuildCache(null)}
                          className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-400/50 text-slate-300 text-[11px] font-semibold cursor-pointer disabled:opacity-45"
                        >
                          Borrar todas
                        </button>
                      </div>
                    </div>

                    {contentStatus.cachedBuilds.some((b) => b.exceedsWarnLimit) && (
                      <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded px-2.5 py-1.5">
                        Aviso: una o más cachés superan el límite configurado ({cacheWarnLimitMb} MB).
                        No se borra automáticamente; usa los botones manuales si deseas liberar espacio.
                      </div>
                    )}
                  </div>

                  {/* Per-pak table with GUID, status, and individual Retry */}
                  {contentStatus.paks.length > 0 && (
                    <div className="max-h-60 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/90">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-slate-900/90 text-slate-400 sticky top-0">
                          <tr>
                            <th className="px-2.5 py-1.5 font-semibold">Pak</th>
                            <th className="px-2.5 py-1.5 font-semibold">GUID</th>
                            <th className="px-2.5 py-1.5 font-semibold">Estado</th>
                            <th className="px-2.5 py-1.5 font-semibold">Acción</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {contentStatus.paks.map((p) => (
                            <tr key={p.pakPath} className="hover:bg-slate-900/50">
                              <td className="px-2.5 py-1.5 font-mono text-slate-200 whitespace-nowrap">
                                {p.pakName}
                              </td>
                              <td className="px-2.5 py-1.5 font-mono text-slate-400 whitespace-nowrap">
                                {p.guid}
                              </td>
                              <td className="px-2.5 py-1.5 whitespace-nowrap">
                                <span
                                  className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-bold ${statusBadgeClass(p.status)}`}
                                  title={p.message}
                                >
                                  {p.status}
                                </span>
                              </td>
                              <td className="px-2.5 py-1.5 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => void handleRetryContentPak(p.pakName)}
                                  disabled={retryingPak !== null}
                                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] font-semibold text-cyan-200 cursor-pointer disabled:opacity-45"
                                >
                                  {retryingPak === p.pakName ? '…' : 'Reintentar'}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Offline Mode */}
            <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2.5">
                <WifiOff className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <div className="font-bold text-slate-200">Modo sin conexión (Offline)</div>
                  <div className="text-slate-400 mt-0.5">
                    Usa exclusivamente la base de datos local SQLite sin realizar peticiones a
                    Fortnite-API.
                  </div>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.offlineMode}
                  onChange={(e) => setSettings({ ...settings, offlineMode: e.target.checked })}
                  className="w-4 h-4 accent-amber-500"
                />
                <span className="font-semibold text-slate-200">
                  {settings.offlineMode ? 'Offline' : 'Online'}
                </span>
              </label>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              onClick={handleSaveSettings}
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white text-xs font-bold flex items-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Guardando...' : 'Guardar configuración'}</span>
            </button>
          </div>
        </section>
      )}

      {/* 2b. Actualizaciones automáticas de la aplicación desde GitHub */}
      <section className="rounded-2xl gaming-panel p-5 space-y-4 border-cyan-500/25">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-cyan-400" />
              <span>Actualizaciones automáticas de la aplicación (GitHub)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Cada vez que subas un cambio a tu repositorio de GitHub, GitHub Actions compila
              automáticamente el nuevo ejecutable y tus amigos reciben un aviso para actualizar con
              1 clic (verificado con SHA-256).
            </p>
          </div>
          <button
            type="button"
            onClick={handleCheckAppUpdate}
            disabled={checkingAppUpdate || appUpdating}
            className="px-3.5 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-200 text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {checkingAppUpdate ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{checkingAppUpdate ? 'Comprobando...' : 'Buscar actualizaciones en GitHub'}</span>
          </button>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="text"
              value={githubRepo}
              onChange={(e) => setGithubRepo(e.target.value)}
              placeholder="usuario/fortnite-cosmetics-explorer (o pega la URL de GitHub)"
              className="flex-1 min-w-[240px] px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-cyan-400"
            />
            <button
              type="button"
              onClick={handleSaveGithubRepo}
              disabled={savingRepo}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-cyan-400" />
              <span>{savingRepo ? 'Guardando...' : 'Guardar repo'}</span>
            </button>
          </div>

          {localAppUpdate && (
            <div
              className={`p-3 rounded-xl border space-y-2 ${
                localAppUpdate.updateAvailable
                  ? 'bg-cyan-950/40 border-cyan-400/50 text-cyan-100'
                  : localAppUpdate.ciBuilding
                    ? 'bg-amber-950/35 border-amber-500/40 text-amber-100'
                    : 'bg-slate-900/70 border-slate-800 text-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-bold">{localAppUpdate.statusMessage}</span>
                <span className="text-[11px] font-mono text-slate-400">
                  Local: v{localAppUpdate.currentVersion} ({localAppUpdate.currentCommit.slice(0, 7)})
                </span>
              </div>
              {localAppUpdate.updateAvailable && onInstallAppUpdate && (
                <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
                  <div className="text-[11px] text-cyan-200/90">
                    {appUpdating && appUpdateProgress
                      ? appUpdateProgress.message
                      : `Descarga segura desde github.com/${localAppUpdate.repo}${
                          localAppUpdate.sizeBytes
                            ? ` (${formatBytes(localAppUpdate.sizeBytes)})`
                            : ''
                        }`}
                  </div>
                  <button
                    type="button"
                    onClick={onInstallAppUpdate}
                    disabled={appUpdating}
                    className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-400 to-blue-500 hover:from-cyan-300 hover:to-blue-400 disabled:opacity-50 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg cursor-pointer"
                  >
                    {appUpdating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <DownloadCloud className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {appUpdating
                        ? `${Math.round(appUpdateProgress?.percent ?? 0)}% Actualizando...`
                        : 'Descargar y actualizar ahora'}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 3. Sistema completo de Biblioteca de Recursos 3D */}
      <ResourceLibraryManager
        onLibraryChanged={() => {
          loadAll();
          onSettingsSaved();
        }}
        onNotify={onNotify}
      />

      {/* 4. SQLite Storage & Strict Security Guarantees */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-2xl gaming-panel p-5 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-white text-sm">
            <Database className="w-4 h-4 text-cyan-400" />
            <span>Base de datos SQLite local</span>
          </div>
          <div className="text-slate-400">
            Ubicación: <code className="text-slate-200 break-all">{storage?.databasePath || '...'}</code>
          </div>
          <div className="text-slate-400">
            Tamaño actual:{' '}
            <strong className="text-cyan-300">{formatBytes(storage?.databaseSizeBytes)}</strong>
          </div>
        </div>

        <div className="rounded-2xl gaming-panel p-5 space-y-2 text-xs border-emerald-500/25">
          <div className="flex items-center gap-2 font-bold text-emerald-300 text-sm">
            <ShieldCheck className="w-4 h-4" />
            <span>Garantías de seguridad y estabilidad</span>
          </div>
          <ul className="space-y-1 text-slate-300 list-disc pl-4">
            <li>Solo lectura estricta sobre archivos de Fortnite (apertura compartida en Windows).</li>
            <li>No modifica archivos del juego, no inyecta código y no toca Easy Anti-Cheat.</li>
            <li>Extracción 100% local en disco; nunca sube tus archivos del juego a servidores externos.</li>
            <li>Todos los escaneos pueden cancelarse al instante sin bloquear actualizaciones.</li>
          </ul>
        </div>
      </section>
    </div>
  );
};
