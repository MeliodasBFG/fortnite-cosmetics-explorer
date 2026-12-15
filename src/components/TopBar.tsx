import React from 'react';
import {
  Search,
  RefreshCw,
  Square,
  WifiOff,
  CheckCircle2,
  Gamepad2,
  DownloadCloud,
  Loader2,
} from 'lucide-react';
import type {
  AppUpdateInfo,
  DashboardStats,
  FortniteInstallation,
  ScanProgressEvent,
} from '../types/cosmetics';

interface TopBarProps {
  globalSearch: string;
  onGlobalSearchChange: (value: string) => void;
  onGlobalSearchSubmit: () => void;
  stats: DashboardStats | null;
  installation: FortniteInstallation | null;
  scanRunning: boolean;
  scanProgress: ScanProgressEvent | null;
  onManualScan: () => void;
  onCancelScan: () => void;
  appUpdateInfo?: AppUpdateInfo | null;
  checkingAppUpdate?: boolean;
  appUpdating?: boolean;
  onCheckAppUpdate?: () => void;
  onInstallAppUpdate?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  globalSearch,
  onGlobalSearchChange,
  onGlobalSearchSubmit,
  stats,
  installation,
  scanRunning,
  scanProgress,
  onManualScan,
  onCancelScan,
  appUpdateInfo = null,
  checkingAppUpdate = false,
  appUpdating = false,
  onCheckAppUpdate,
  onInstallAppUpdate,
}) => {
  const versionText =
    installation?.detected && installation.appVersion
      ? installation.appVersion
      : stats?.detectedFortniteVersion || 'Fortnite no detectado';

  return (
    <header className="h-16 shrink-0 border-b border-slate-800/80 bg-[#0a0f1d]/85 backdrop-blur-xl px-6 flex items-center justify-between gap-4">
      {/* Quick real-name search */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onGlobalSearchSubmit();
        }}
        className="flex-1 max-w-xl relative"
      >
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={globalSearch}
          onChange={(e) => onGlobalSearchChange(e.target.value)}
          placeholder="Buscar por nombre real, alias o ID (ej. Spider-Man, Goku, Master Chief, Kratos, Batman)..."
          className="w-full pl-10 pr-4 py-2 rounded-xl bg-slate-900/90 border border-slate-700/70 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400/70 focus:ring-2 focus:ring-cyan-500/20 transition-all"
        />
      </form>

      {/* Right telemetry & scan action */}
      <div className="flex items-center gap-3">
        {/* Detected Fortnite Version Pill */}
        <div
          className="hidden xl:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-xs"
          title={
            installation?.detected
              ? `Carpeta: ${installation.installLocation}`
              : 'Puedes seleccionar la carpeta manualmente en Configuración'
          }
        >
          <Gamepad2
            className={`w-3.5 h-3.5 ${installation?.detected ? 'text-emerald-400' : 'text-slate-500'}`}
          />
          <span className="text-slate-400">Fortnite:</span>
          <span className="font-mono text-slate-200 max-w-[200px] truncate">{versionText}</span>
        </div>

        {/* Sync status */}
        <div className="hidden lg:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-xs">
          {stats?.offlineMode ? (
            <>
              <WifiOff className="w-3.5 h-3.5 text-amber-400" />
              <span className="text-amber-300 font-medium">Offline</span>
            </>
          ) : (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400" />
              <span className="text-slate-300 font-medium">
                {stats?.totalCosmetics ? 'Sincronizado' : 'Sin sincronizar'}
              </span>
            </>
          )}
        </div>

        {/* App Update (GitHub) quick button */}
        {(onCheckAppUpdate || onInstallAppUpdate) && (
          <button
            type="button"
            onClick={
              appUpdateInfo?.updateAvailable && onInstallAppUpdate
                ? onInstallAppUpdate
                : onCheckAppUpdate
            }
            disabled={checkingAppUpdate || appUpdating}
            title={
              appUpdateInfo?.updateAvailable
                ? `Descargar e instalar actualización desde GitHub (${appUpdateInfo.remoteShortCommit || appUpdateInfo.remoteVersion || 'nueva versión'})`
                : appUpdateInfo?.ciBuilding
                  ? 'GitHub Actions está compilando el último cambio — pulsa para comprobar si ya terminó'
                  : 'Buscar actualizaciones de la aplicación en GitHub'
            }
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer disabled:opacity-60 whitespace-nowrap ${
              appUpdateInfo?.updateAvailable
                ? 'bg-gradient-to-r from-emerald-400 to-cyan-400 hover:from-emerald-300 hover:to-cyan-300 border-emerald-300 text-slate-950 shadow-lg shadow-emerald-500/25'
                : appUpdateInfo?.ciBuilding
                  ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/50 text-amber-200'
                  : 'bg-slate-900/90 hover:bg-slate-800 border-slate-700 hover:border-cyan-400/60 text-slate-200 hover:text-white'
            }`}
          >
            {checkingAppUpdate || appUpdating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <DownloadCloud
                className={`w-3.5 h-3.5 ${
                  appUpdateInfo?.updateAvailable
                    ? 'text-slate-950'
                    : appUpdateInfo?.ciBuilding
                      ? 'text-amber-300'
                      : 'text-cyan-400'
                }`}
              />
            )}
            <span>
              {appUpdating
                ? 'Actualizando...'
                : checkingAppUpdate
                  ? 'Buscando...'
                  : appUpdateInfo?.updateAvailable
                    ? 'Actualizar app'
                    : appUpdateInfo?.ciBuilding
                      ? 'Compilando...'
                      : 'Actualizar app'}
            </span>
          </button>
        )}

        {/* Manual Scan / Cancel button */}
        {scanRunning ? (
          <div className="flex items-center gap-2">
            <div className="hidden md:flex flex-col items-end text-[11px] leading-tight">
              <span className="text-cyan-300 font-semibold truncate max-w-[180px]">
                {scanProgress?.stage || 'Escaneando...'}
              </span>
              <span className="text-slate-400">{Math.round(scanProgress?.percent ?? 0)}%</span>
            </div>
            <button
              onClick={onCancelScan}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 text-rose-200 text-xs font-semibold transition-all cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Detener</span>
            </button>
          </div>
        ) : (
          <button
            onClick={onManualScan}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white text-xs font-semibold shadow-lg shadow-cyan-500/20 transition-all cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Escaneo manual</span>
          </button>
        )}
      </div>
    </header>
  );
};
