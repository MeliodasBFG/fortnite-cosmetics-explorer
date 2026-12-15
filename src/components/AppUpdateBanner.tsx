import React from 'react';
import { DownloadCloud, Loader2, Sparkles, X, GitCommitHorizontal } from 'lucide-react';
import {
  formatBytes,
  type AppUpdateInfo,
  type AppUpdateProgressEvent,
} from '../types/cosmetics';

interface AppUpdateBannerProps {
  updateInfo: AppUpdateInfo | null;
  progress: AppUpdateProgressEvent | null;
  installing: boolean;
  checking?: boolean;
  onInstall: () => void;
  onRetryCheck?: () => void;
  onDismiss: () => void;
}

export const AppUpdateBanner: React.FC<AppUpdateBannerProps> = ({
  updateInfo,
  progress,
  installing,
  checking = false,
  onInstall,
  onRetryCheck,
  onDismiss,
}) => {
  if (!updateInfo || (!updateInfo.updateAvailable && !updateInfo.ciBuilding)) return null;

  const pct = Math.max(0, Math.min(100, progress?.percent ?? 0));

  if (!updateInfo.updateAvailable && updateInfo.ciBuilding) {
    return (
      <div className="px-4 py-2 bg-gradient-to-r from-amber-950/90 via-slate-900/95 to-amber-950/85 border-b border-amber-400/40 shrink-0 z-30 shadow-lg">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Loader2 className="w-4 h-4 text-amber-300 animate-spin shrink-0" />
            <div className="text-xs text-amber-100 truncate">
              <strong className="text-white">Nuevo cambio detectado en GitHub:</strong>{' '}
              {updateInfo.commitMessage || 'GitHub Actions está compilando la actualización...'}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onRetryCheck && (
              <button
                type="button"
                onClick={onRetryCheck}
                disabled={checking}
                className="px-3 py-1 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-400/50 text-amber-100 text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                {checking ? 'Comprobando...' : 'Comprobar ahora'}
              </button>
            )}
            <button
              type="button"
              onClick={onDismiss}
              className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800/80 cursor-pointer"
              title="Ocultar aviso"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 py-2.5 bg-gradient-to-r from-cyan-950/95 via-blue-950/95 to-violet-950/95 border-b border-cyan-400/40 shrink-0 z-30 shadow-lg">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-8 h-8 rounded-xl bg-cyan-500/20 border border-cyan-400/50 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-cyan-300" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-black text-white">
                ¡Nueva actualización disponible en GitHub!
              </span>
              {updateInfo.remoteVersion && (
                <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/40 text-[10px] font-bold text-cyan-200">
                  v{updateInfo.remoteVersion}
                </span>
              )}
              {updateInfo.remoteShortCommit && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-[10px] font-mono text-violet-300">
                  <GitCommitHorizontal className="w-3 h-3" />
                  {updateInfo.remoteShortCommit}
                </span>
              )}
              {updateInfo.sizeBytes ? (
                <span className="text-[10px] text-slate-300">
                  ({formatBytes(updateInfo.sizeBytes)})
                </span>
              ) : null}
            </div>
            <div className="text-[11px] text-cyan-100/90 truncate mt-0.5">
              {installing && progress
                ? progress.message
                : updateInfo.commitMessage ||
                  `Actualización lista desde ${updateInfo.repo} — descarga automática verificada por SHA-256.`}
            </div>
            {installing && (
              <div className="mt-1.5 w-full max-w-md h-1.5 rounded-full bg-slate-900/90 overflow-hidden border border-cyan-500/30">
                <div
                  className="h-full bg-gradient-to-r from-cyan-400 to-violet-400 transition-all duration-200"
                  style={{ width: `${Math.max(4, pct)}%` }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={onInstall}
            disabled={installing}
            className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-blue-500 hover:from-cyan-300 hover:to-blue-400 disabled:opacity-60 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg cursor-pointer"
          >
            {installing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{pct > 0 ? `${Math.round(pct)}%` : 'Actualizando...'}</span>
              </>
            ) : (
              <>
                <DownloadCloud className="w-3.5 h-3.5" />
                <span>Actualizar ahora</span>
              </>
            )}
          </button>
          {!installing && (
            <button
              onClick={onDismiss}
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800/80 cursor-pointer"
              title="Recordar más tarde"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
