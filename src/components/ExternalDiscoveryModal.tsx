import React, { useEffect, useState } from 'react';
import {
  X,
  Search,
  Download,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Bone,
  Sparkles,
  RefreshCw,
  ThumbsDown,
} from 'lucide-react';
import type {
  CosmeticItem,
  ExternalCandidate,
  ExternalSearchResult,
  LocalAsset3D,
} from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { QualityTierBadge } from './ResourceStatusBadge';

interface ExternalDiscoveryModalProps {
  cosmetic: CosmeticItem | null;
  onClose: () => void;
  onAssetInstalled: (asset: LocalAsset3D) => void;
  onNotify: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
}

export const ExternalDiscoveryModal: React.FC<ExternalDiscoveryModalProps> = ({
  cosmetic,
  onClose,
  onAssetInstalled,
  onNotify,
}) => {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ExternalSearchResult | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runSearch = async () => {
    if (!cosmetic) return;
    setLoading(true);
    setError(null);
    try {
      const res = await tauriApi.searchExternalResources(cosmetic.id);
      setResult(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (cosmetic) {
      runSearch();
    } else {
      setResult(null);
    }
  }, [cosmetic?.id]);

  if (!cosmetic) return null;

  const handleApprove = async (cand: ExternalCandidate) => {
    setBusyId(cand.id);
    try {
      const [updated, installedAsset] = await tauriApi.approveExternalCandidate(cand.id);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              candidates: prev.candidates.map((c) => (c.id === cand.id ? updated : c)),
            }
          : prev
      );

      if (installedAsset) {
        onNotify(
          'Recurso externo instalado y vinculado',
          `"${installedAsset.displayName}" (${installedAsset.licenseName}) vinculado a ${cosmetic.name}.`,
          'success'
        );
        onAssetInstalled(installedAsset);
        onClose();
      } else {
        window.open(cand.sourceUrl, '_blank', 'noopener,noreferrer');
        onNotify(
          'Aprobado — descarga manual en la fuente oficial',
          `Se abrió ${cand.provider}. Verifica la licencia en la web oficial, descarga el archivo GLB/glTF/FBX e impórtalo con el botón "Importar".`,
          'info'
        );
      }
    } catch (err) {
      onNotify('No se pudo aprobar/instalar', String(err), 'warning');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (cand: ExternalCandidate) => {
    try {
      await tauriApi.rejectExternalCandidate(cand.id);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              candidates: prev.candidates.filter((c) => c.id !== cand.id),
            }
          : prev
      );
    } catch (err) {
      onNotify('Error', String(err), 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl gaming-panel border border-cyan-500/35 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-start justify-between gap-4 bg-slate-950/70">
          <div className="flex items-center gap-3.5 min-w-0">
            {cosmetic.iconUrl && (
              <img
                src={cosmetic.iconUrl}
                alt={cosmetic.name}
                className="w-12 h-12 rounded-xl object-contain bg-slate-900 border border-slate-700 p-1 shrink-0"
              />
            )}
            <div className="min-w-0">
              <div className="text-[11px] font-bold uppercase tracking-wider text-cyan-400">
                Opción A — Búsqueda multi-fuente con verificación de licencias
              </div>
              <h3 className="text-lg font-black text-white truncate">
                Mejores alternativas 3D para "{cosmetic.name}"
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Prioriza modelos/animaciones con licencia verificada y esqueleto compatible. Nunca
                presenta modelos externos como originales de Fortnite.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={runSearch}
              disabled={loading}
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 cursor-pointer"
              title="Volver a buscar"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {result && (
            <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-slate-400 pb-1">
              <span>
                Fuentes consultadas:{' '}
                <strong className="text-slate-200">{result.providersQueried.join(' • ')}</strong>
              </span>
              <span>{result.candidates.length} coincidencia(s) encontradas</span>
            </div>
          )}

          {loading && (
            <div className="py-16 flex flex-col items-center justify-center gap-3">
              <Search className="w-8 h-8 text-cyan-400 animate-pulse" />
              <span className="text-xs text-slate-300 font-semibold">
                Consultando Sketchfab API v3, Quaternius CC0, Kenney CC0, Fab y repositorios
                abiertos...
              </span>
            </div>
          )}

          {error && (
            <div className="p-4 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
              {error}
            </div>
          )}

          {!loading &&
            result &&
            result.candidates.map((cand) => (
              <div
                key={cand.id}
                className="p-4 rounded-xl bg-slate-950/85 border border-slate-800 hover:border-cyan-500/40 transition-all flex flex-col md:flex-row gap-4"
              >
                {/* Thumbnail */}
                <div className="w-full md:w-28 h-24 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                  {cand.thumbnailUrl ? (
                    <img
                      src={cand.thumbnailUrl}
                      alt={cand.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="text-center p-2">
                      <Sparkles className="w-6 h-6 text-cyan-400 mx-auto" />
                      <div className="text-[10px] font-bold text-slate-400 mt-1">
                        {cand.provider.split(' ')[0]}
                      </div>
                    </div>
                  )}
                </div>

                {/* Details */}
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <QualityTierBadge tier={cand.qualityTier} compact />
                        {cand.licenseVerified ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-bold">
                            <CheckCircle2 className="w-3 h-3" />
                            {cand.licenseName}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[10px] font-bold">
                            <AlertTriangle className="w-3 h-3" />
                            Aprobación manual: {cand.licenseName}
                          </span>
                        )}
                      </div>
                      <h4 className="text-sm font-bold text-white">{cand.title}</h4>
                      <div className="text-[11px] text-slate-400">
                        Procedencia: <strong className="text-slate-200">{cand.provider}</strong> •
                        Autor: <strong className="text-slate-200">{cand.author}</strong> • Formato:{' '}
                        <span className="uppercase font-mono text-cyan-300">.{cand.format}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 text-[11px] shrink-0">
                      <span className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-cyan-300 font-bold">
                        Afinidad {cand.visualMatchScore}%
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-emerald-300 font-bold flex items-center gap-1">
                        <Bone className="w-3 h-3" />
                        Rig {cand.compatibilityScore}%
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-300">
                    {cand.matchReasons.map((r, i) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 rounded bg-slate-900/90 border border-slate-800"
                      >
                        {r}
                      </span>
                    ))}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                    <span className="text-[11px] text-slate-400">
                      Esqueleto: {cand.skeletonCompatibility}
                    </span>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleReject(cand)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-rose-950/60 border border-slate-700 text-slate-400 hover:text-rose-300 text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <ThumbsDown className="w-3.5 h-3.5" />
                        <span>Descartar</span>
                      </button>

                      {cand.downloadUrl ? (
                        <button
                          onClick={() => handleApprove(cand)}
                          disabled={busyId === cand.id}
                          className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>
                            {busyId === cand.id
                              ? 'Descargando GLB...'
                              : 'Aprobar, descargar y vincular'}
                          </span>
                        </button>
                      ) : (
                        <button
                          onClick={() => handleApprove(cand)}
                          disabled={busyId === cand.id}
                          className="px-3.5 py-1.5 rounded-lg bg-violet-600/25 hover:bg-violet-600/40 border border-violet-400/40 text-violet-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Aprobar y abrir fuente oficial</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
};
