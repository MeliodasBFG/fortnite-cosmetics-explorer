import React, { useCallback, useEffect, useState } from 'react';
import type {
  AppUpdateInfo,
  AppUpdateProgressEvent,
  CosmeticItem,
  DashboardStats,
  FortniteInstallation,
  NavSection,
  ScanProgressEvent,
  StudioPreset,
  ToastMessage,
} from './types/cosmetics';
import { isTauriRuntime, tauriApi } from './services/tauriApi';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { ToastContainer } from './components/ToastContainer';
import { CosmeticDetailModal } from './components/CosmeticDetailModal';
import { LobbyMusicPlayer } from './components/LobbyMusicPlayer';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HomePage } from './pages/HomePage';
import { SkinsPage } from './pages/SkinsPage';
import { EmotesPage } from './pages/EmotesPage';
import { CategoryPage } from './pages/CategoryPage';
import { StudioPage } from './pages/StudioPage';
import { MapPage } from './pages/MapPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { UpdatesPage } from './pages/UpdatesPage';
import { SettingsPage } from './pages/SettingsPage';

export function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('inicio');
  const [globalSearch, setGlobalSearch] = useState('');
  const [routedQuery, setRoutedQuery] = useState('');
  const [routedSeries, setRoutedSeries] = useState('all');

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [installation, setInstallation] = useState<FortniteInstallation | null>(null);
  const [scanRunning, setScanRunning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgressEvent | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const [detailModalItem, setDetailModalItem] = useState<CosmeticItem | null>(null);
  const [studioSkin, setStudioSkin] = useState<CosmeticItem | null>(null);
  const [studioEmote, setStudioEmote] = useState<CosmeticItem | null>(null);
  const [studioLockerItem, setStudioLockerItem] = useState<CosmeticItem | null>(null);
  const [studioPreset, setStudioPreset] = useState<StudioPreset | null>(null);
  const [bgMusicTrack, setBgMusicTrack] = useState<CosmeticItem | null>(null);
  const [bgMusicNonce, setBgMusicNonce] = useState(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [appUpdateInfo, setAppUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [appUpdateProgress, setAppUpdateProgress] = useState<AppUpdateProgressEvent | null>(null);
  const [appUpdating, setAppUpdating] = useState(false);
  const [checkingAppUpdate, setCheckingAppUpdate] = useState(false);
  const [appUpdateDismissed, setAppUpdateDismissed] = useState(false);

  const pushToast = useCallback(
    (
      title: string,
      description?: string,
      variant: ToastMessage['variant'] = 'info'
    ) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, description, variant }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 6000);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshTelemetry = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const [st, inst] = await Promise.all([
        tauriApi.getDashboardStats(),
        tauriApi.detectFortniteInstallation(),
      ]);
      setStats(st);
      setInstallation(inst);
    } catch (err) {
      console.error('Error cargando telemetría:', err);
    }
  }, []);

  // Initial bootstrap: detect Fortnite, load SQLite stats, and auto-sync catalog on very first run
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlistenProgress: (() => void) | undefined;
    let unlistenFinished: (() => void) | undefined;
    let unlistenUpdate: (() => void) | undefined;
    let unlistenPipelineWarn: (() => void) | undefined;
    let unlistenPipelineOk: (() => void) | undefined;
    let unlistenAppUpdate: (() => void) | undefined;
    let unlistenAppUpdateProgress: (() => void) | undefined;

    (async () => {
      unlistenAppUpdate = await tauriApi.onAppUpdateAvailable((info) => {
        setAppUpdateInfo(info);
        setAppUpdateDismissed(false);
        if (info.updateAvailable) {
          pushToast(
            '¡Nueva versión de la app en GitHub!',
            info.commitMessage || info.statusMessage,
            'info'
          );
          tauriApi.sendDesktopNotification(
            'Actualización disponible — Fortnite Cosmetics Explorer',
            info.commitMessage || info.statusMessage
          );
        }
      });

      unlistenAppUpdateProgress = await tauriApi.onAppUpdateProgress((evt) => {
        setAppUpdateProgress(evt);
      });
      unlistenPipelineWarn = await tauriApi.onPipelineWarning((outcome) => {
        pushToast(
          'Pipeline en modo degradado',
          outcome.message,
          'warning'
        );
      });

      unlistenPipelineOk = await tauriApi.onPipelineResolved((outcome) => {
        setRefreshToken((n) => n + 1);
        refreshTelemetry();
        pushToast(
          `Build ${outcome.build ?? ''} sincronizada`,
          outcome.message,
          'success'
        );
        if (outcome.exitCode === 0 && !outcome.degraded && !outcome.skippedAlreadyResolved) {
          tauriApi.sendDesktopNotification(
            `Fortnite ${outcome.build ?? ''} listo`,
            outcome.message
          );
        }
      });
      unlistenProgress = await tauriApi.onScanProgress((evt) => {
        setScanProgress(evt);
        setScanRunning(evt.running);
      });

      unlistenFinished = await tauriApi.onScanFinished((res) => {
        setScanRunning(false);
        setRefreshToken((n) => n + 1);
        refreshTelemetry();

        if (res.status === 'completed') {
          pushToast('Biblioteca actualizada', res.summary, 'success');
          if (res.versionChanged || res.newCosmeticsDetected > 0) {
            tauriApi.sendDesktopNotification(
              'Fortnite Cosmetics Explorer',
              res.summary
            );
          }
        } else if (res.status === 'cancelled') {
          pushToast('Escaneo detenido', res.summary, 'warning');
        }
      });

      unlistenUpdate = await tauriApi.onUpdateDetected((res) => {
        pushToast(
          '¡Nueva actualización de Fortnite detectada!',
          res.summary,
          'success'
        );
        tauriApi.sendDesktopNotification(
          'Actualización de Fortnite detectada',
          res.summary
        );
      });

      const [st, inst, running] = await Promise.all([
        tauriApi.getDashboardStats(),
        tauriApi.detectFortniteInstallation(),
        tauriApi.isScanRunning(),
      ]);
      setStats(st);
      setInstallation(inst);
      setScanRunning(running);

      // Si es el primer arranque (BD SQLite vacía) y no está en modo offline, sincronizar automáticamente
      if (st.totalCosmetics === 0 && !st.offlineMode && !running) {
        pushToast(
          'Inicializando catálogo de Fortnite',
          'Descargando los metadatos reales desde Fortnite-API a tu base de datos SQLite local...',
          'info'
        );
        try {
          await tauriApi.startSmartScan(true, 'auto');
        } catch (err) {
          pushToast(
            'Modo sin conexión',
            `No se pudo sincronizar inicialmente: ${String(err)}`,
            'warning'
          );
        }
      }
    })();

    const startupTimer = window.setTimeout(() => {
      tauriApi
        .checkAppGithubUpdate()
        .then((info) => {
          setAppUpdateInfo(info);
          if (info.updateAvailable || info.ciBuilding) {
            setAppUpdateDismissed(false);
          }
        })
        .catch(() => {});
    }, 1800);

    return () => {
      window.clearTimeout(startupTimer);
      unlistenProgress?.();
      unlistenFinished?.();
      unlistenUpdate?.();
      unlistenPipelineWarn?.();
      unlistenPipelineOk?.();
      unlistenAppUpdate?.();
      unlistenAppUpdateProgress?.();
    };
  }, [pushToast, refreshTelemetry]);

  const handleStartScan = async (syncApi = true) => {
    if (!isTauriRuntime()) return;
    try {
      setScanRunning(true);
      // Force unattended game pipeline first so new Fortnite builds resolve keys, .usmap,
      // fresh game inventory, and 3D models/animations cleanly on manual scan too.
      try {
        const outcome = await tauriApi.triggerPipelineResolve(true);
        if (outcome.exitCode === 0) {
          setRefreshToken((n) => n + 1);
          refreshTelemetry();
        }
      } catch (pipeErr) {
        pushToast(
          'Aviso del pipeline de paks',
          `Se continuará con la sincronización estándar: ${String(pipeErr)}`,
          'warning'
        );
      }
      await tauriApi.startSmartScan(syncApi, 'manual');
    } catch (err) {
      setScanRunning(false);
      pushToast('Error en escaneo', String(err), 'error');
    }
  };

  const handleCancelScan = async () => {
    try {
      await tauriApi.cancelActiveScan();
      pushToast('Deteniendo escaneo', 'Cancelando operación de forma segura...', 'warning');
    } catch (err) {
      pushToast('Error al detener', String(err), 'error');
    }
  };

  const handleSyncApiOnly = async () => {
    if (!isTauriRuntime()) return;
    try {
      setScanRunning(true);
      await tauriApi.syncCosmeticsApi();
    } catch (err) {
      setScanRunning(false);
      pushToast('Error sincronizando Fortnite-API', String(err), 'error');
    }
  };

  const handleToggleFavorite = async (item: CosmeticItem) => {
    try {
      const next = await tauriApi.toggleFavorite(item.id);
      setRefreshToken((n) => n + 1);
      refreshTelemetry();
      if (detailModalItem && detailModalItem.id === item.id) {
        setDetailModalItem({ ...detailModalItem, isFavorite: next });
      }
    } catch (err) {
      pushToast('Error guardando favorito', String(err), 'error');
    }
  };

  const handleNavigate = (
    section: NavSection,
    initialQuery?: string,
    initialSeries?: string
  ) => {
    if (initialQuery !== undefined) setRoutedQuery(initialQuery);
    if (initialSeries !== undefined) setRoutedSeries(initialSeries);
    setActiveSection(section);
  };

  const handleGlobalSearchSubmit = () => {
    const q = globalSearch.trim();
    if (!q) return;
    setRoutedQuery(q);
    setRoutedSeries('all');
    if (activeSection !== 'skins' && activeSection !== 'bailes') {
      setActiveSection('skins');
    }
  };

  const handleSendToStudio = (item: CosmeticItem) => {
    if (item.typeValue === 'emote') {
      setStudioEmote(item);
    } else if (
      ['backpack', 'pet', 'petcarrier', 'pickaxe', 'shoe', 'glider', 'sidekick'].includes(item.typeValue)
    ) {
      setStudioLockerItem(item);
    } else {
      setStudioSkin(item);
    }
    setActiveSection('estudio');
    pushToast(
      'Enviado a la Taquilla 3D',
      `"${item.name}" listo para equipar y combinar.`,
      'info'
    );
  };

  const handlePlayBackgroundMusic = (item: CosmeticItem) => {
    setBgMusicTrack(item);
    setBgMusicNonce((n) => n + 1);
    pushToast(
      'Música de Sala activada',
      `Reproduciendo "${item.name}" en segundo plano.`,
      'success'
    );
  };

  const handleCheckAppUpdate = async () => {
    if (!isTauriRuntime() || checkingAppUpdate || appUpdating) return;
    setCheckingAppUpdate(true);
    try {
      const info = await tauriApi.checkAppGithubUpdate();
      setAppUpdateInfo(info);
      setAppUpdateDismissed(false);
      pushToast(
        info.updateAvailable
          ? '¡Actualización lista en GitHub!'
          : info.ciBuilding
            ? 'Compilación en curso en GitHub'
            : 'Estado de actualización',
        info.statusMessage,
        info.updateAvailable ? 'success' : info.ciBuilding ? 'warning' : 'info'
      );
    } catch (err) {
      pushToast('Error comprobando GitHub', String(err), 'error');
    } finally {
      setCheckingAppUpdate(false);
    }
  };

  const handleInstallAppUpdate = async () => {
    if (!isTauriRuntime() || appUpdating) return;
    setAppUpdating(true);
    setAppUpdateProgress({
      stage: 'downloading',
      downloadedBytes: 0,
      totalBytes: appUpdateInfo?.sizeBytes ?? 0,
      percent: 0,
      message: 'Iniciando descarga desde GitHub...',
    });
    try {
      const msg = await tauriApi.installAppGithubUpdate();
      pushToast('Actualizando aplicación', msg, 'success');
    } catch (err) {
      setAppUpdating(false);
      setAppUpdateProgress(null);
      pushToast('Error al actualizar desde GitHub', String(err), 'error');
    }
  };

  const handleLoadPreset = (preset: StudioPreset) => {
    setStudioPreset(preset);
    setActiveSection('estudio');
  };

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-[#070a12] text-slate-100">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={(sec) => {
          setRoutedQuery('');
          setRoutedSeries('all');
          setActiveSection(sec);
        }}
        stats={stats}
        scanRunning={scanRunning}
      />

      <div className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden">
        <TopBar
          globalSearch={globalSearch}
          onGlobalSearchChange={setGlobalSearch}
          onGlobalSearchSubmit={handleGlobalSearchSubmit}
          stats={stats}
          installation={installation}
          scanRunning={scanRunning}
          scanProgress={scanProgress}
          onManualScan={() => handleStartScan(true)}
          onCancelScan={handleCancelScan}
          appUpdateInfo={appUpdateInfo}
          checkingAppUpdate={checkingAppUpdate}
          appUpdating={appUpdating}
          onCheckAppUpdate={handleCheckAppUpdate}
          onInstallAppUpdate={handleInstallAppUpdate}
        />

        {!appUpdateDismissed && (
          <AppUpdateBanner
            updateInfo={appUpdateInfo}
            progress={appUpdateProgress}
            installing={appUpdating}
            checking={checkingAppUpdate}
            onInstall={handleInstallAppUpdate}
            onRetryCheck={handleCheckAppUpdate}
            onDismiss={() => setAppUpdateDismissed(true)}
          />
        )}

        <main className="flex-1 overflow-y-auto p-5 min-h-0">
          <ErrorBoundary key={activeSection} label={`sección ${activeSection}`}>
          {activeSection === 'inicio' && (
            <HomePage
              stats={stats}
              installation={installation}
              scanRunning={scanRunning}
              onNavigate={handleNavigate}
              onSelectCosmetic={setDetailModalItem}
              onToggleFavorite={handleToggleFavorite}
              onSyncApi={handleSyncApiOnly}
              onManualScan={() => handleStartScan(true)}
            />
          )}

          {activeSection === 'skins' && (
            <SkinsPage
              initialQuery={routedQuery}
              initialSeries={routedSeries}
              onToggleFavorite={handleToggleFavorite}
              onOpenDetail={setDetailModalItem}
              onSendToStudio={handleSendToStudio}
              onNotify={pushToast}
              refreshToken={refreshToken}
            />
          )}

          {activeSection === 'bailes' && (
            <EmotesPage
              initialQuery={routedQuery}
              onToggleFavorite={handleToggleFavorite}
              onOpenDetail={setDetailModalItem}
              onSendToStudio={handleSendToStudio}
              onNotify={pushToast}
              refreshToken={refreshToken}
            />
          )}

          {(activeSection === 'mochilas' ||
            activeSection === 'picos' ||
            activeSection === 'espiritus' ||
            activeSection === 'accesorios') && (
            <CategoryPage
              mode={activeSection}
              onSelectCosmetic={setDetailModalItem}
              onToggleFavorite={handleToggleFavorite}
              onSendToStudio={handleSendToStudio}
              onPlayBackgroundMusic={handlePlayBackgroundMusic}
              refreshToken={refreshToken}
            />
          )}

          {activeSection === 'estudio' && (
            <StudioPage
              incomingSkin={studioSkin}
              incomingEmote={studioEmote}
              incomingLockerItem={studioLockerItem}
              incomingPreset={studioPreset}
              onNotify={pushToast}
            />
          )}

          {activeSection === 'mapa' && <MapPage onNotify={pushToast} />}

          {activeSection === 'favoritos' && (
            <FavoritesPage
              onSelectCosmetic={setDetailModalItem}
              onToggleFavorite={handleToggleFavorite}
              onLoadPresetInStudio={handleLoadPreset}
              refreshToken={refreshToken}
            />
          )}

          {activeSection === 'actualizaciones' && (
            <UpdatesPage
              stats={stats}
              installation={installation}
              scanRunning={scanRunning}
              scanProgress={scanProgress}
              onStartScan={handleStartScan}
              onCancelScan={handleCancelScan}
              onSelectCosmetic={setDetailModalItem}
              onToggleFavorite={handleToggleFavorite}
              onNotify={pushToast}
              refreshToken={refreshToken}
            />
          )}

          {activeSection === 'configuracion' && (
            <SettingsPage
              installation={installation}
              stats={stats}
              onInstallationChange={setInstallation}
              onSettingsSaved={() => {
                refreshTelemetry();
                setRefreshToken((n) => n + 1);
              }}
              onNotify={pushToast}
              appUpdateInfo={appUpdateInfo}
              appUpdateProgress={appUpdateProgress}
              appUpdating={appUpdating}
              onAppUpdateFound={(info) => {
                setAppUpdateInfo(info);
                if (info.updateAvailable) setAppUpdateDismissed(false);
              }}
              onInstallAppUpdate={handleInstallAppUpdate}
            />
          )}
          </ErrorBoundary>
        </main>

        <LobbyMusicPlayer
          requestedTrack={bgMusicTrack}
          requestedNonce={bgMusicNonce}
          onNotify={pushToast}
        />
      </div>

      <CosmeticDetailModal
        item={detailModalItem}
        onClose={() => setDetailModalItem(null)}
        onToggleFavorite={handleToggleFavorite}
        onSendToStudio={handleSendToStudio}
        onPlayBackgroundMusic={handlePlayBackgroundMusic}
        onAssetLinked={() => {
          setRefreshToken((n) => n + 1);
          refreshTelemetry();
        }}
        onNotify={pushToast}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
