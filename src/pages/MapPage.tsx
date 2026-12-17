import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Map as MapIcon,
  MapPin,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RefreshCw,
  Maximize2,
  Minimize2,
  Download,
  Search,
  Layers,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { useViewerFullscreen } from '../hooks/useViewerFullscreen';

interface FortniteMapPoi {
  id: string;
  name: string;
  location: {
    x: number;
    y: number;
    z: number;
  };
}

interface FortniteMapData {
  images: {
    blank: string;
    pois: string;
  };
  pois: FortniteMapPoi[];
  fetchedAt?: string;
}

const MAP_CACHE_KEY = 'fn_2d_map_cache_v1';
const FALLBACK_BLANK_URL = 'https://fortnite-api.com/images/map.png';
const FALLBACK_POIS_URL = 'https://fortnite-api.com/images/map_es.png';

interface MapPageProps {
  onNotify?: (title: string, message: string, type?: 'success' | 'error' | 'info') => void;
}

export const MapPage: React.FC<MapPageProps> = ({ onNotify }) => {
  const viewerRootRef = useRef<HTMLDivElement | null>(null);
  const { isFullscreen, exitHotkeyLabel, toggleFullscreen } = useViewerFullscreen(viewerRootRef);

  const [mapData, setMapData] = useState<FortniteMapData | null>(() => {
    try {
      const raw = window.localStorage.getItem(MAP_CACHE_KEY);
      if (raw) return JSON.parse(raw) as FortniteMapData;
    } catch {
      // ignore cache parse errors
    }
    return null;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPoiLabels, setShowPoiLabels] = useState(false);
  const [showPoiSidebar, setShowPoiSidebar] = useState(true);
  const [poiQuery, setPoiQuery] = useState('');
  const [cacheBust, setCacheBust] = useState(0);
  const [imgLoaded, setImgLoaded] = useState(false);

  // Interactive zoom & pan state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const draggingRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );
  const [isDragging, setIsDragging] = useState(false);

  const fetchMap = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch('https://fortnite-api.com/v1/map?language=es', {
          cache: forceRefresh ? 'no-cache' : 'default',
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as { data?: FortniteMapData };
        const data = json.data;
        if (!data?.images?.blank) {
          throw new Error('Respuesta inesperada de Fortnite-API');
        }
        const payload: FortniteMapData = {
          images: {
            blank: data.images.blank || FALLBACK_BLANK_URL,
            pois: data.images.pois || FALLBACK_POIS_URL,
          },
          pois: Array.isArray(data.pois) ? data.pois : [],
          fetchedAt: new Date().toISOString(),
        };
        setMapData(payload);
        try {
          window.localStorage.setItem(MAP_CACHE_KEY, JSON.stringify(payload));
        } catch {
          // ignore storage quota errors
        }
        if (forceRefresh) {
          setCacheBust(Date.now());
          setImgLoaded(false);
          onNotify?.(
            'Mapa 2D actualizado',
            `Se cargó el mapa actual de Fortnite (${payload.pois.length} ubicaciones).`,
            'success'
          );
        }
      } catch (err) {
        if (!mapData) {
          setMapData({
            images: { blank: FALLBACK_BLANK_URL, pois: FALLBACK_POIS_URL },
            pois: [],
          });
        }
        setError(`No se pudo consultar la API del mapa (${String(err)}). Mostrando imagen directa.`);
      } finally {
        setLoading(false);
      }
    },
    [mapData, onNotify]
  );

  useEffect(() => {
    void fetchMap(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeImageUrl = useMemo(() => {
    const base = showPoiLabels
      ? mapData?.images.pois || FALLBACK_POIS_URL
      : mapData?.images.blank || FALLBACK_BLANK_URL;
    return cacheBust > 0 ? `${base}?t=${cacheBust}` : base;
  }, [mapData, showPoiLabels, cacheBust]);

  const filteredPois = useMemo(() => {
    const list = (mapData?.pois || []).filter((p) => p.name && p.name.trim().length > 0);
    const q = poiQuery.trim().toLowerCase();
    const matched = q
      ? list.filter(
          (p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
        )
      : list;
    return matched.sort((a, b) => {
      const aNamed = !a.id.toLowerCase().includes('unnamed');
      const bNamed = !b.id.toLowerCase().includes('unnamed');
      if (aNamed !== bNamed) return aNamed ? -1 : 1;
      return a.name.localeCompare(b.name, 'es');
    });
  }, [mapData?.pois, poiQuery]);

  const clampZoom = (next: number) => Math.max(1, Math.min(6, Number(next.toFixed(2))));

  const handleZoomIn = () => setZoom((z) => clampZoom(z * 1.3));
  const handleZoomOut = () =>
    setZoom((z) => {
      const next = clampZoom(z / 1.3);
      if (next <= 1.01) setPan({ x: 0, y: 0 });
      return next;
    });
  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoom((z) => {
      const next = clampZoom(z * factor);
      if (next <= 1.01) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || zoom <= 1) return;
    draggingRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
    setIsDragging(true);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!draggingRef.current) return;
    const dx = e.clientX - draggingRef.current.startX;
    const dy = e.clientY - draggingRef.current.startY;
    setPan({
      x: draggingRef.current.origX + dx,
      y: draggingRef.current.origY + dy,
    });
  };

  const handleMouseUp = () => {
    draggingRef.current = null;
    setIsDragging(false);
  };

  const handleDownloadMap = () => {
    const a = document.createElement('a');
    a.href = activeImageUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.download = showPoiLabels ? 'fortnite_mapa_2d_pois.png' : 'fortnite_mapa_2d.png';
    a.click();
  };

  return (
    <div className="h-full flex flex-col gap-4">
      {/* Page Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-500/25 to-emerald-500/25 border border-cyan-400/40 flex items-center justify-center">
            <MapIcon className="w-5 h-5 text-cyan-300" />
          </div>
          <div>
            <h2 className="text-xl font-black text-white tracking-tight">Mapa 2D de Fortnite</h2>
            <p className="text-xs text-slate-400">
              Explora la isla actual en alta resolución con zoom, arrastre, vista limpia o con
              nombres de ubicaciones (POIs).
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-xl bg-slate-900/90 border border-slate-800 p-1">
            <button
              onClick={() => {
                setShowPoiLabels(false);
                setImgLoaded(false);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                !showPoiLabels
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Mapa limpio
            </button>
            <button
              onClick={() => {
                setShowPoiLabels(true);
                setImgLoaded(false);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                showPoiLabels
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Con nombres (POIs)
            </button>
          </div>

          <button
            onClick={() => setShowPoiSidebar((v) => !v)}
            className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
              showPoiSidebar
                ? 'bg-slate-800 border-cyan-400/40 text-cyan-200'
                : 'bg-slate-900/90 hover:bg-slate-800 border-slate-800 text-slate-300'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Ubicaciones ({mapData?.pois.length ?? 0})</span>
          </button>

          <button
            onClick={() => void fetchMap(true)}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            title="Recargar mapa actual desde Fortnite-API"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>

          <button
            onClick={handleDownloadMap}
            className="px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            title="Abrir / descargar imagen PNG del mapa"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>PNG</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Main Content: Interactive 2D Map + Optional POI List */}
      <div className="flex-1 min-h-0 flex gap-4">
        <div
          ref={viewerRootRef}
          className={
            isFullscreen
              ? 'fixed inset-0 z-[80] w-screen h-screen bg-[#070b15] overflow-hidden select-none'
              : 'relative flex-1 min-h-[520px] rounded-2xl border border-slate-800 bg-[#070b15] overflow-hidden select-none'
          }
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
        >
          {/* Centered zoomable/pannable map image */}
          <div
            className={`w-full h-full flex items-center justify-center ${
              zoom > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
            }`}
          >
            {!imgLoaded && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs pointer-events-none z-10">
                <Loader2 className="w-7 h-7 text-cyan-400 animate-spin" />
                <span>Cargando mapa 2D en alta resolución…</span>
              </div>
            )}
            <img
              src={activeImageUrl}
              alt="Mapa 2D de Fortnite"
              draggable={false}
              onLoad={() => setImgLoaded(true)}
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transition: isDragging ? 'none' : 'transform 120ms ease-out',
              }}
              className="max-w-full max-h-full object-contain rounded-xl shadow-2xl shadow-black/60"
            />
          </div>

          {/* Top-right fullscreen + mode controls */}
          <div className="absolute top-3 right-3 flex items-center gap-1.5 z-20">
            {isFullscreen && (
              <button
                onClick={() => {
                  setShowPoiLabels((v) => !v);
                  setImgLoaded(false);
                }}
                className="px-2.5 py-1.5 rounded-xl bg-slate-950/85 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold backdrop-blur-md cursor-pointer"
              >
                {showPoiLabels ? 'Mapa limpio' : 'Con nombres (POIs)'}
              </button>
            )}
            <button
              onClick={toggleFullscreen}
              className="px-2.5 py-1.5 rounded-xl bg-slate-950/85 hover:bg-slate-800 border border-slate-700 hover:border-cyan-400/60 text-slate-200 hover:text-white text-xs font-bold backdrop-blur-md flex items-center gap-1.5 shadow-lg cursor-pointer"
              title={
                isFullscreen
                  ? `Salir de pantalla completa (${exitHotkeyLabel})`
                  : 'Ver mapa 2D en pantalla completa'
              }
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Salir</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Pantalla completa</span>
                </>
              )}
            </button>
          </div>

          {/* Bottom-left Zoom Controls */}
          <div className="absolute bottom-3 left-3 flex items-center gap-1.5 px-2 py-1.5 rounded-xl bg-slate-950/85 border border-slate-800 backdrop-blur-md z-20">
            <button
              onClick={handleZoomOut}
              disabled={zoom <= 1}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-200 disabled:opacity-40 cursor-pointer"
              title="Alejar"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="px-2 text-xs font-mono font-bold text-cyan-300 min-w-[48px] text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              onClick={handleZoomIn}
              disabled={zoom >= 6}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-200 disabled:opacity-40 cursor-pointer"
              title="Acercar"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            {zoom > 1 && (
              <button
                onClick={handleResetView}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 cursor-pointer ml-1"
                title="Restablecer vista (100%)"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Bottom-right hint */}
          <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-lg bg-slate-950/75 border border-slate-800/80 text-[11px] text-slate-400 backdrop-blur-md pointer-events-none z-20">
            Rueda del ratón para zoom · Arrastra para moverte
          </div>
        </div>

        {/* Right POI List Panel */}
        {showPoiSidebar && !isFullscreen && (
          <aside className="w-72 shrink-0 rounded-2xl gaming-panel p-3.5 flex flex-col gap-3 min-h-0">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
                <MapPin className="w-4 h-4 text-cyan-400" />
                <span>Ubicaciones de la isla</span>
              </div>
              <span className="text-[11px] font-mono text-slate-400">{filteredPois.length}</span>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={poiQuery}
                onChange={(e) => setPoiQuery(e.target.value)}
                placeholder="Buscar ubicación o POI..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950/90 border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500/50"
              />
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {filteredPois.length === 0 ? (
                <div className="text-xs text-slate-500 text-center py-6">
                  {loading ? 'Cargando ubicaciones…' : 'No se encontraron ubicaciones.'}
                </div>
              ) : (
                filteredPois.map((poi) => {
                  const isLandmark = poi.id.toLowerCase().includes('unnamed');
                  return (
                    <div
                      key={poi.id}
                      className="px-2.5 py-2 rounded-xl bg-slate-950/70 border border-slate-800/80 hover:border-cyan-500/40 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-200 truncate">
                          {poi.name}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0 ${
                            isLandmark
                              ? 'bg-slate-800 text-slate-400'
                              : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                          }`}
                        >
                          {isLandmark ? 'Lugar' : 'POI'}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
