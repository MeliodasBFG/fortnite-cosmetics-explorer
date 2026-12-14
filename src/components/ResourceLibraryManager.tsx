import React, { useEffect, useState } from 'react';
import {
  Box,
  Upload,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Link2,
  Trash2,
  Search,
  Bone,
  Image as ImageIcon,
  ExternalLink,
  X,
  Download,
  ThumbsDown,
} from 'lucide-react';
import {
  formatBytes,
  type CosmeticItem,
  type ExternalCandidate,
  type LocalAsset3D,
  type ResourceLibraryAudit,
} from '../types/cosmetics';
import { tauriApi } from '../services/tauriApi';
import { load3DAssetFromLocalPath } from '../three/modelLoader';
import { QualityTierBadge } from './ResourceStatusBadge';

interface ResourceLibraryManagerProps {
  onLibraryChanged: () => void;
  onNotify: (title: string, description: string, variant?: 'success' | 'error' | 'info' | 'warning') => void;
}

const VALIDATION_BADGES: Record<string, { label: string; cls: string }> = {
  valid: {
    label: 'Válido',
    cls: 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300',
  },
  pending: {
    label: 'Pendiente de inspección',
    cls: 'bg-slate-800 border-slate-600 text-slate-300',
  },
  duplicate: {
    label: 'Duplicado detectado',
    cls: 'bg-amber-500/20 border-amber-500/40 text-amber-300',
  },
  mislinked: {
    label: 'Asociación incorrecta',
    cls: 'bg-rose-500/20 border-rose-500/40 text-rose-300',
  },
  missing_file: {
    label: 'Archivo no encontrado',
    cls: 'bg-rose-500/20 border-rose-500/40 text-rose-300',
  },
  no_animation_tracks: {
    label: 'Sin pistas de animación',
    cls: 'bg-rose-500/20 border-rose-500/40 text-rose-300',
  },
  no_skeleton: {
    label: 'Sin esqueleto (estático)',
    cls: 'bg-amber-500/20 border-amber-500/40 text-amber-300',
  },
};

const SOURCE_LABELS: Record<string, string> = {
  original_authorized: 'Recurso original autorizado',
  imported_user: 'Importado por el usuario',
  demo_sandbox: 'Demostración técnica',
};

const KIND_LABELS: Record<string, string> = {
  skin_model: 'Modelo de Skin',
  emote_animation: 'Animación de Baile',
  prop_model: 'Accesorio / Prop 3D',
};

export const ResourceLibraryManager: React.FC<ResourceLibraryManagerProps> = ({
  onLibraryChanged,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<'library' | 'approval'>('library');
  const [assets, setAssets] = useState<LocalAsset3D[]>([]);
  const [candidates, setCandidates] = useState<ExternalCandidate[]>([]);
  const [audit, setAudit] = useState<ResourceLibraryAudit | null>(null);
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [auditing, setAuditing] = useState(false);
  const [discovering, setDiscovering] = useState(false);

  // Modal de vinculación manual a cualquier cosmético
  const [linkingAsset, setLinkingAsset] = useState<LocalAsset3D | null>(null);
  const [cosmeticSearch, setCosmeticSearch] = useState('');
  const [cosmeticResults, setCosmeticResults] = useState<CosmeticItem[]>([]);

  const reload = () => {
    tauriApi
      .listLocal3DAssets(kindFilter === 'all' ? undefined : kindFilter)
      .then(setAssets)
      .catch(() => {});
    tauriApi
      .listExternalCandidates(null, 'pending_approval', 80)
      .then(setCandidates)
      .catch(() => {});
  };

  useEffect(() => {
    reload();
  }, [kindFilter]);

  useEffect(() => {
    if (!linkingAsset) return;
    const targetType =
      linkingAsset.assetKind === 'emote_animation'
        ? 'emote'
        : linkingAsset.assetKind === 'skin_model'
          ? 'outfit'
          : undefined;
    const t = setTimeout(() => {
      tauriApi
        .searchCosmetics({
          query: cosmeticSearch.trim() || undefined,
          cosmeticType: targetType,
          sortBy: cosmeticSearch.trim() ? 'relevance' : 'newest',
          limit: 18,
        })
        .then((res) => setCosmeticResults(res.items))
        .catch(() => {});
    }, 120);
    return () => clearTimeout(t);
  }, [linkingAsset, cosmeticSearch]);

  const handleRunAudit = async () => {
    setAuditing(true);
    try {
      const result = await tauriApi.validateLocal3DLibrary();
      setAudit(result);
      reload();
      onLibraryChanged();
      onNotify(
        'Auditoría de recursos 3D completada',
        `${result.totalAssets} recursos revisados: ${result.validCount} válidos, ${result.duplicateCount} duplicados, ${result.mislinkedCount} mal asociados, ${result.missingFileCount} archivos ausentes.`,
        result.issues.length > 0 ? 'warning' : 'success'
      );
    } catch (err) {
      onNotify('Error auditando biblioteca', String(err), 'error');
    } finally {
      setAuditing(false);
    }
  };

  const handleImportNewAsset = async (
    kind: 'skin_model' | 'emote_animation' | 'prop_model'
  ) => {
    try {
      const path = await tauriApi.pick3DModelFile(
        `Importar ${KIND_LABELS[kind]} (.glb, .gltf, .fbx)`
      );
      if (!path) return;

      // Inspeccionar realmente el archivo con Three.js (esqueleto, texturas PBR, clips)
      const parsed = await load3DAssetFromLocalPath(path);
      if (kind === 'emote_animation' && parsed.animations.length === 0) {
        onNotify(
          'Sin pistas de animación',
          'Este archivo no contiene ningún AnimationClip; se registrará con advertencia de validación.',
          'warning'
        );
      }

      const saved = await tauriApi.registerLocal3DAsset(path, kind, null, parsed.sourceName, {
        resourceSource: 'imported_user',
        skeletonProfile: parsed.skeletonInfo.profile,
        textures: parsed.textureLabels,
        animationClipsCount: parsed.animations.length,
        meshCount: parsed.meshCount,
        clipName: parsed.animations[0]?.name ?? null,
      });
      reload();
      onLibraryChanged();
      setLinkingAsset(saved);
      setCosmeticSearch('');
      onNotify(
        'Recurso 3D registrado e inspeccionado',
        `${parsed.sourceName}: ${parsed.skeletonInfo.profile}, ${parsed.textures.length} texturas PBR, ${parsed.animations.length} clip(s). Selecciona el cosmético a vincular.`,
        'success'
      );
    } catch (err) {
      onNotify('Error importando recurso 3D', String(err), 'error');
    }
  };

  const handleLinkToCosmetic = async (cosmetic: CosmeticItem | null) => {
    if (!linkingAsset) return;
    try {
      const updated = await tauriApi.linkLocal3DAssetToCosmetic(
        linkingAsset.id,
        cosmetic?.id ?? null,
        null
      );
      setLinkingAsset(null);
      reload();
      onLibraryChanged();
      if (updated.validationStatus === 'duplicate' || updated.validationStatus === 'mislinked') {
        onNotify('Advertencia de validación', updated.validationMessage, 'warning');
      } else {
        onNotify(
          cosmetic ? 'Recurso vinculado' : 'Vínculo eliminado',
          cosmetic
            ? `"${updated.displayName}" vinculado a ${cosmetic.name} (${cosmetic.id}).`
            : `"${updated.displayName}" desvinculado del cosmético.`,
          'success'
        );
      }
    } catch (err) {
      onNotify('Error vinculando recurso', String(err), 'error');
    }
  };

  const handleAutoDiscoverNew = async () => {
    setDiscovering(true);
    try {
      const found = await tauriApi.runAutoDiscoveryNewCosmetics(6);
      reload();
      setActiveTab('approval');
      onNotify(
        'Búsqueda automática completada',
        `Se encontraron ${found} candidatos externos para revisión en la Cola de Aprobación Manual.`,
        'success'
      );
    } catch (err) {
      onNotify('Error buscando recursos externos', String(err), 'error');
    } finally {
      setDiscovering(false);
    }
  };

  return (
    <section className="rounded-2xl gaming-panel p-5 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <Box className="w-5 h-5 text-cyan-400" />
            <span>Opción A — Biblioteca 3D y Aprobación de Fuentes ({assets.length})</span>
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Clasificación de calidad en 6 niveles, verificación de licencias, procedencia y cola de
            aprobación manual para modelos externos (Sketchfab, Quaternius, Kenney, Fab y GLB
            abiertos).
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={handleAutoDiscoverNew}
            disabled={discovering}
            className="px-3 py-1.5 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-400/40 text-indigo-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{discovering ? 'Buscando...' : 'Buscar para cosméticos nuevos'}</span>
          </button>
          <button
            onClick={() => handleImportNewAsset('skin_model')}
            className="px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 text-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Importar Skin</span>
          </button>
          <button
            onClick={() => handleImportNewAsset('emote_animation')}
            className="px-3 py-1.5 rounded-xl bg-violet-500/20 hover:bg-violet-500/35 border border-violet-400/40 text-violet-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Importar Baile</span>
          </button>
          <button
            onClick={handleRunAudit}
            disabled={auditing}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>{auditing ? 'Auditando...' : 'Auditar'}</span>
          </button>
        </div>
      </div>

      {/* Main Switcher: Local Library vs Manual Approval Queue */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
        <button
          onClick={() => setActiveTab('library')}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
            activeTab === 'library'
              ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          Biblioteca 3D local ({assets.length})
        </button>
        <button
          onClick={() => setActiveTab('approval')}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
            activeTab === 'approval'
              ? 'bg-amber-500/20 border-amber-400 text-amber-200'
              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          Cola de aprobación manual ({candidates.length})
        </button>
      </div>

      {/* Audit Summary Banner */}
      {audit && (
        <div
          className={`p-3.5 rounded-xl border text-xs space-y-2 ${
            audit.issues.length > 0
              ? 'bg-amber-950/30 border-amber-500/40'
              : 'bg-emerald-950/25 border-emerald-500/35'
          }`}
        >
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="font-bold text-white flex items-center gap-1.5">
              {audit.issues.length > 0 ? (
                <AlertTriangle className="w-4 h-4 text-amber-400" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              )}
              Resultado de auditoría: {audit.validCount} válidos • {audit.duplicateCount} duplicados •{' '}
              {audit.mislinkedCount} mal asociados • {audit.missingFileCount} ausentes
            </span>
          </div>
          {audit.issues.length > 0 && (
            <ul className="space-y-1 text-[11px] text-amber-200 list-disc pl-4">
              {audit.issues.slice(0, 8).map((iss, i) => (
                <li key={i}>
                  <strong>{iss.displayName}:</strong> {iss.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Tab Content */}
      {activeTab === 'approval' ? (
        candidates.length > 0 ? (
          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {candidates.map((cand) => (
              <div
                key={cand.id}
                className="p-3.5 rounded-xl bg-slate-950/85 border border-slate-800 space-y-2 text-xs"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <QualityTierBadge tier={cand.qualityTier} compact />
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                          cand.licenseVerified
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            : 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                        }`}
                      >
                        {cand.licenseName}
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded bg-slate-900 text-cyan-300 font-bold">
                        Para: {cand.cosmeticName}
                      </span>
                    </div>
                    <div className="font-bold text-white text-sm">{cand.title}</div>
                    <div className="text-[11px] text-slate-400">
                      Proveedor: <strong className="text-slate-200">{cand.provider}</strong> • Autor:{' '}
                      <strong className="text-slate-200">{cand.author}</strong> • Afinidad{' '}
                      <strong className="text-cyan-300">{cand.visualMatchScore}%</strong> • Rig{' '}
                      <strong className="text-emerald-300">{cand.compatibilityScore}%</strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={async () => {
                        try {
                          const [, installed] = await tauriApi.approveExternalCandidate(cand.id);
                          reload();
                          onLibraryChanged();
                          if (installed) {
                            onNotify(
                              'Aprobado y descargado',
                              `"${installed.displayName}" vinculado a ${cand.cosmeticName}.`,
                              'success'
                            );
                          } else {
                            window.open(cand.sourceUrl, '_blank', 'noopener,noreferrer');
                            onNotify(
                              'Aprobado para descarga manual',
                              `Se abrió ${cand.provider} en el navegador.`,
                              'info'
                            );
                          }
                        } catch (err) {
                          onNotify('No se pudo aprobar', String(err), 'warning');
                        }
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 text-cyan-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      {cand.downloadUrl ? (
                        <Download className="w-3.5 h-3.5" />
                      ) : (
                        <ExternalLink className="w-3.5 h-3.5" />
                      )}
                      <span>{cand.downloadUrl ? 'Descargar y vincular' : 'Aprobar y abrir'}</span>
                    </button>
                    <button
                      onClick={async () => {
                        await tauriApi.rejectExternalCandidate(cand.id);
                        reload();
                      }}
                      className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-950/70 border border-slate-700 text-slate-400 hover:text-rose-300 cursor-pointer"
                      title="Descartar candidato"
                    >
                      <ThumbsDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-6 rounded-xl bg-slate-950/70 border border-slate-800 text-center text-xs text-slate-400">
            No hay candidatos pendientes de aprobación. Pulsa{' '}
            <strong>"Buscar para cosméticos nuevos"</strong> arriba o busca alternativas desde
            cualquier Skin o Baile.
          </div>
        )
      ) : (
        <>
          {/* Kind Filter Tabs */}
          <div className="flex items-center gap-1.5 flex-wrap text-xs">
            {[
              { id: 'all', label: 'Todos' },
              { id: 'skin_model', label: 'Modelos de Skins' },
              { id: 'emote_animation', label: 'Animaciones de Bailes' },
              { id: 'prop_model', label: 'Accesorios / Props' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setKindFilter(tab.id)}
                className={`px-3 py-1 rounded-lg border font-semibold cursor-pointer ${
                  kindFilter === tab.id
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Resource Cards showing all metadata + 6-level Quality Classification */}
          {assets.length > 0 ? (
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {assets.map((a) => {
                const valBadge = VALIDATION_BADGES[a.validationStatus] ?? VALIDATION_BADGES.pending;
                return (
                  <div
                    key={a.id}
                    className="p-3.5 rounded-xl bg-slate-950/85 border border-slate-800 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-white text-sm">{a.displayName}</span>
                          <QualityTierBadge tier={a.qualityTier} compact />
                          <span className="uppercase text-[10px] font-bold px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300">
                            .{a.format}
                          </span>
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                            {KIND_LABELS[a.assetKind] || a.assetKind}
                          </span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${valBadge.cls}`}>
                            {valBadge.label}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-[11px] text-slate-400 pt-1">
                          <div className="truncate">
                            <span className="text-slate-500">Procedencia: </span>
                            <strong className="text-slate-200">{a.providerName}</strong>
                          </div>
                          <div className="truncate">
                            <span className="text-slate-500">Licencia: </span>
                            <strong className="text-emerald-300">{a.licenseName}</strong>
                          </div>
                          <div className="truncate flex items-center gap-1">
                            <Bone className="w-3 h-3 text-cyan-400 shrink-0" />
                            <span>
                              {a.skeletonProfile}{' '}
                              {a.compatibilityScore > 0 ? `(${a.compatibilityScore}%)` : ''}
                            </span>
                          </div>
                          <div className="truncate flex items-center gap-1">
                            <ImageIcon className="w-3 h-3 text-emerald-400 shrink-0" />
                            <span>
                              Texturas: <strong className="text-slate-200">{a.textures.length}</strong>
                              {a.animationClipsCount > 0 ? ` • ${a.animationClipsCount} clip(s)` : ''}
                            </span>
                          </div>
                          <div className="truncate">
                            <span className="text-slate-500">Cosmético: </span>
                            <strong className={a.linkedCosmeticId ? 'text-cyan-300' : 'text-slate-500'}>
                              {a.linkedCosmeticName
                                ? `${a.linkedCosmeticName} (${a.linkedCosmeticId})`
                                : a.linkedCosmeticId || 'Sin vincular'}
                            </strong>
                          </div>
                          <div className="truncate">
                            <span className="text-slate-500">Autor / Fuente: </span>
                            <span className="text-slate-300">
                              {a.authorName} ({SOURCE_LABELS[a.resourceSource] || a.resourceSource})
                            </span>
                          </div>
                        </div>

                        <div className="text-[11px] font-mono text-slate-500 truncate" title={a.filePath}>
                          Ruta: {a.filePath} • {formatBytes(a.fileSize)}
                        </div>

                        {a.validationMessage && (
                          <div className="text-[11px] text-slate-400 italic">{a.validationMessage}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => {
                            setLinkingAsset(a);
                            setCosmeticSearch('');
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Link2 className="w-3.5 h-3.5" />
                          <span>Vincular</span>
                        </button>
                        <button
                          onClick={async () => {
                            await tauriApi.removeLocal3DAsset(a.id);
                            reload();
                            onLibraryChanged();
                          }}
                          className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-950/70 border border-slate-700 text-slate-400 hover:text-rose-300 cursor-pointer"
                          title="Quitar de la biblioteca (no borra el archivo del disco)"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-6 rounded-xl bg-slate-950/70 border border-slate-800 text-center text-xs text-slate-400">
              No hay recursos 3D externos registrados aún. Los modelos 3D oficiales se extraen
              automáticamente desde tus archivos de Fortnite al abrir cualquier cosmético, o puedes
              importar tus propios archivos <strong>.glb</strong>, <strong>.gltf</strong> o{' '}
              <strong>.fbx</strong>.
            </div>
          )}
        </>
      )}

      {/* Legal & Authorized 3D Sources Reference */}
      <div className="p-4 rounded-xl bg-slate-950/80 border border-cyan-500/20 text-xs space-y-2">
        <div className="font-bold text-cyan-300 flex items-center gap-1.5">
          <ExternalLink className="w-4 h-4" />
          <span>Fuentes legales y autorizadas de modelos 3D PBR y animaciones (.glb / .gltf / .fbx)</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-slate-300">
          <div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800">
            <strong className="text-white">Quaternius & KayKit (Licencia CC0)</strong>
            <p className="text-slate-400 mt-0.5">
              Personajes humanoides riggeados en GLB/FBX y más de 120 animaciones listas para
              retargeting sin restricciones de licencia.
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800">
            <strong className="text-white">Adobe Mixamo (Gratuito autorizado)</strong>
            <p className="text-slate-400 mt-0.5">
              Personajes con texturas PBR y miles de animaciones de baile en FBX totalmente
              compatibles con el motor de retargeting integrado.
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800">
            <strong className="text-white">Sketchfab (Filtro CC0 / CC-BY)</strong>
            <p className="text-slate-400 mt-0.5">
              Modelos descargables en formato GLB/glTF con texturas PBR incrustadas verificando la
              licencia Creative Commons de cada autor.
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800">
            <strong className="text-white">Fab / Unreal Engine / Blender propios</strong>
            <p className="text-slate-400 mt-0.5">
              Personajes con esqueleto UE Mannequin exportados a GLB/FBX desde Unreal Engine o
              Blender con tus licencias propias.
            </p>
          </div>
        </div>
      </div>

      {/* Manual Cosmetic Linker Modal */}
      {linkingAsset && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLinkingAsset(null)}
        >
          <div
            className="w-full max-w-xl rounded-2xl gaming-panel border border-cyan-500/40 p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-black text-white">
                  Vincular "{linkingAsset.displayName}" a un cosmético
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Tipo de recurso: {KIND_LABELS[linkingAsset.assetKind] || linkingAsset.assetKind} •
                  Esqueleto: {linkingAsset.skeletonProfile}
                </p>
              </div>
              <button
                onClick={() => setLinkingAsset(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={cosmeticSearch}
                onChange={(e) => setCosmeticSearch(e.target.value)}
                placeholder="Buscar cosmético por nombre real, alias o ID..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div className="max-h-64 overflow-y-auto space-y-1.5">
              {cosmeticResults.map((c) => (
                <button
                  key={c.id}
                  onClick={() => handleLinkToCosmetic(c)}
                  className="w-full p-2 rounded-xl bg-slate-950/80 hover:bg-cyan-500/15 border border-slate-800 hover:border-cyan-400/50 flex items-center gap-3 text-left cursor-pointer"
                >
                  {c.smallIconUrl || c.iconUrl ? (
                    <img
                      src={c.smallIconUrl || c.iconUrl || ''}
                      alt={c.name}
                      className="w-9 h-9 rounded-lg object-contain bg-slate-900 p-0.5"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-white truncate">{c.name}</div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {c.typeDisplay} • {c.seriesCategory} • <code>{c.id}</code>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              {linkingAsset.linkedCosmeticId ? (
                <button
                  onClick={() => handleLinkToCosmetic(null)}
                  className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Desvincular cosmético</span>
                </button>
              ) : (
                <span />
              )}
              <button
                onClick={() => setLinkingAsset(null)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
