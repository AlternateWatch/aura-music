import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  Sparkles,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Download,
  Instagram,
  Calendar,
  Check,
  Layers,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import AuraMedia from '../plugins/auraMedia';
import {
  generateWrappedStoryPng,
  type WrappedData,
  type WrappedSlideId,
} from '../utils/wrappedStoryGenerator';

type Range = 'wrapped' | 'month' | 'all';

interface WrappedOverlayProps {
  onClose: () => void;
  apiBase: string;
  token: string | null;
}

const SLIDES: { id: WrappedSlideId; label: string }[] = [
  { id: 'summary', label: 'Resumen' },
  { id: 'artists', label: 'Artistas' },
  { id: 'tracks', label: 'Canciones' },
  { id: 'albums', label: 'Álbumes' },
];

function getLocalWrappedSeason() {
  const now = new Date();
  const currentYear = now.getFullYear();
  const isUnlocked = now.getMonth() === 11 && now.getDate() >= 2;
  const activeWrappedYear = isUnlocked ? currentYear : currentYear - 1;
  const nextUnlock = isUnlocked
    ? new Date(currentYear + 1, 11, 2)
    : new Date(currentYear, 11, 2);
  const daysUntilUnlock = Math.max(
    0,
    Math.ceil((nextUnlock.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
  );
  return { currentYear, activeWrappedYear, isUnlocked, daysUntilUnlock };
}

export const WrappedOverlay: React.FC<WrappedOverlayProps> = ({
  onClose,
  apiBase,
  token,
}) => {
  const localSeason = useMemo(() => getLocalWrappedSeason(), []);
  const [range, setRange] = useState<Range>('wrapped');
  const [data, setData] = useState<WrappedData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [slideIdx, setSlideIdx] = useState(0);
  const [previewCache, setPreviewCache] = useState<Partial<Record<WrappedSlideId, { pngBase64: string; dataUrl: string; blob: Blob }>>>({});
  const [renderingSlide, setRenderingSlide] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3000);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPreviewCache({});
    setSlideIdx(0);

    const activeToken = token || localStorage.getItem('aura_token');
    const url =
      range === 'wrapped'
        ? `${apiBase}/api/stats/wrapped?range=wrapped&year=${localSeason.activeWrappedYear}`
        : `${apiBase}/api/stats/wrapped?range=${range}`;

    fetch(url, {
      headers: { Authorization: `Bearer ${activeToken}` },
    })
      .then((r) => {
        if (!r.ok) throw new Error('bad status');
        return r.json();
      })
      .then((json: WrappedData) => {
        if (!cancelled) setData(json);
      })
      .catch(() => {
        if (!cancelled) setError('No se ha podido cargar tu Aura Wrapped.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [range, apiBase, token, localSeason.activeWrappedYear]);

  const season = data?.wrappedSeason || localSeason;
  const availableSlides = useMemo(() => {
    if (!data) return SLIDES;
    return SLIDES.filter((s) => {
      if (s.id === 'summary') return true;
      if (s.id === 'artists') return data.topArtists.length > 0;
      if (s.id === 'tracks') return data.topTracks.length > 0;
      if (s.id === 'albums') return (data.topAlbums?.length || 0) > 0;
      return true;
    });
  }, [data]);

  const activeSlide = availableSlides[Math.min(slideIdx, Math.max(0, availableSlides.length - 1))] || SLIDES[0];
  const hasData = !!data && (data.topTracks.length > 0 || data.topArtists.length > 0);
  const showLockedBanner = range === 'wrapped' && !season.isUnlocked;

  // Renderizar la tarjeta 1080x1920 actual (y pre-renderizar las demás en segundo plano)
  useEffect(() => {
    if (!data || !hasData) return;
    let cancelled = false;

    const ensureSlide = async (id: WrappedSlideId) => {
      if (previewCache[id]) return;
      if (id === activeSlide.id) setRenderingSlide(true);
      try {
        const asset = await generateWrappedStoryPng(data, id);
        if (!cancelled) {
          setPreviewCache((prev) => ({ ...prev, [id]: asset }));
        }
      } finally {
        if (!cancelled && id === activeSlide.id) setRenderingSlide(false);
      }
    };

    void ensureSlide(activeSlide.id);

    return () => {
      cancelled = true;
    };
  }, [data, hasData, activeSlide.id, previewCache]);

  const goPrev = () => setSlideIdx((i) => (i > 0 ? i - 1 : availableSlides.length - 1));
  const goNext = () => setSlideIdx((i) => (i + 1) % availableSlides.length);

  const getOrBuildAsset = async (id: WrappedSlideId) => {
    if (previewCache[id]) return previewCache[id]!;
    if (!data) throw new Error('No data');
    const asset = await generateWrappedStoryPng(data, id);
    setPreviewCache((prev) => ({ ...prev, [id]: asset }));
    return asset;
  };

  const triggerPngDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const handleShareInstagramStory = async () => {
    if (!data || sharing) return;
    setSharing(true);
    try {
      const asset = await getOrBuildAsset(activeSlide.id);
      if (Capacitor.isNativePlatform()) {
        await AuraMedia.shareToInstagramStory({
          backgroundImageBase64: asset.pngBase64,
          topColor: '#141418',
          bottomColor: '#08080A',
          contentUrl: 'https://aura.basildo.me',
        });
        showToast('Abriendo Instagram Stories…');
        return;
      }

      // En navegador móvil (iOS/Android web): intentar Web Share API con archivo PNG
      const file = new File([asset.blob], `aura-wrapped-${data.year}-${activeSlide.id}.png`, {
        type: 'image/png',
      });
      if (typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `Mi Aura Wrapped ${data.year}`,
        });
        showToast('Listo para subir a tu historia');
        return;
      }

      // Fallback escritorio: descargar PNG listo para subir
      triggerPngDownload(asset.blob, `aura-wrapped-${data.year}-${activeSlide.id}.png`);
      showToast('Imagen 9:16 descargada para tus Stories');
    } catch {
      showToast('No se pudo abrir Instagram; prueba con Guardar imagen.');
    } finally {
      setSharing(false);
    }
  };

  const handleDownloadCurrent = async () => {
    if (!data) return;
    try {
      const asset = await getOrBuildAsset(activeSlide.id);
      triggerPngDownload(asset.blob, `aura-wrapped-${data.year}-${activeSlide.id}.png`);
      showToast('Tarjeta guardada en PNG (1080×1920)');
    } catch {
      showToast('Error al generar la imagen');
    }
  };

  const handleDownloadAll = async () => {
    if (!data || downloadingAll) return;
    setDownloadingAll(true);
    try {
      for (const s of availableSlides) {
        const asset = await getOrBuildAsset(s.id);
        triggerPngDownload(asset.blob, `aura-wrapped-${data.year}-${s.id}.png`);
        await new Promise((r) => setTimeout(r, 260));
      }
      showToast(`Descargadas las ${availableSlides.length} tarjetas`);
    } catch {
      showToast('Error al descargar el pack');
    } finally {
      setDownloadingAll(false);
    }
  };

  const currentPreview = previewCache[activeSlide.id];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[420] bg-black/85 backdrop-blur-md flex items-center justify-center p-2.5 sm:p-5"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 14 }}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md max-h-[94vh] overflow-y-auto bg-[#0A0A0D] border border-white/12 text-white shadow-2xl scrollbar-hide flex flex-col"
      >
        {/* Cabecera */}
        <div className="sticky top-0 z-20 bg-[#0A0A0D]/95 backdrop-blur-md border-b border-white/10 px-4 sm:px-5 py-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 bg-brand-primary text-black flex items-center justify-center shrink-0">
              <Sparkles size={16} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-black uppercase tracking-tight truncate leading-none">
                Aura Wrapped {data?.year || season.activeWrappedYear}
              </h2>
              <p className="text-[10px] text-white/45 truncate mt-1">
                {season.isUnlocked
                  ? 'Edición anual · Disponible desde el 2 de diciembre'
                  : `Próxima edición: 2 de diciembre (en ${season.daysUntilUnlock} días)`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar Aura Wrapped"
            className="w-9 h-9 border border-white/15 hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white transition-colors shrink-0 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 sm:p-5 flex flex-col gap-3.5">
        {/* Selector de periodo */}
        <div className="flex border border-white/15 bg-white/[0.03] divide-x divide-white/10">
          {(
            [
              { id: 'wrapped', label: `Wrapped ${season.activeWrappedYear}` },
              { id: 'month', label: '30 días' },
              { id: 'all', label: 'Histórico' },
            ] as { id: Range; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setRange(tab.id)}
              className={`flex-1 text-[10px] font-black uppercase tracking-wider py-2 transition-colors cursor-pointer ${
                range === tab.id
                  ? 'bg-brand-primary text-black'
                  : 'text-white/55 hover:text-white hover:bg-white/5'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Aviso si aún no es 2 de diciembre del año en curso */}
        {showLockedBanner && (
          <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-brand-primary/10 border border-brand-primary/30 border-l-2 border-l-brand-primary text-xs">
            <Calendar size={15} className="text-brand-primary shrink-0" />
            <p className="text-[11px] text-white/80 leading-snug">
              Tu <strong>Wrapped {season.currentYear}</strong> se desbloquea el{' '}
              <strong>2 de diciembre</strong> (faltan {season.daysUntilUnlock} días). Mostrando el resumen de{' '}
              <strong>{season.activeWrappedYear}</strong>.
            </p>
          </div>
        )}

        {/* Cuerpo */}
        {loading ? (
          <div className="aspect-[9/16] max-h-[58vh] mx-auto w-full bg-white/[0.03] border border-white/10 flex flex-col items-center justify-center gap-3 text-white/40">
            <Loader2 size={24} className="animate-spin text-brand-primary" />
            <p className="text-xs font-medium">Preparando tu Aura Wrapped…</p>
          </div>
        ) : error ? (
          <div className="py-16 text-center text-xs text-red-400">{error}</div>
        ) : !hasData ? (
          <div className="py-16 px-4 text-center space-y-2 border border-white/10 bg-white/[0.02]">
            <p className="text-sm font-bold text-white/80">Todavía no hay datos en este periodo</p>
            <p className="text-xs text-white/40">
              Escucha algunas canciones en Aura y aquí aparecerán tus tarjetas 9:16 listas para Instagram Stories.
            </p>
          </div>
        ) : (
          <>
            {/* Visor de Story 9:16 con barras de progreso */}
            <div className="relative mx-auto w-full max-w-[300px] sm:max-w-[320px]">
              {/* Barras de progreso estilo Instagram Stories */}
              <div className="flex gap-1.5 mb-2">
                {availableSlides.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSlideIdx(idx)}
                    className="h-1 flex-1 overflow-hidden bg-white/15 cursor-pointer"
                    aria-label={s.label}
                  >
                    <div
                      className={`h-full transition-all duration-300 ${
                        idx === slideIdx
                          ? 'w-full bg-brand-primary'
                          : idx < slideIdx
                          ? 'w-full bg-white/60'
                          : 'w-0'
                      }`}
                    />
                  </button>
                ))}
              </div>

              {/* Marco 9:16 */}
              <div className="relative aspect-[9/16] w-full overflow-hidden bg-[#08080A] border border-white/15 shadow-[0_20px_50px_rgba(0,0,0,0.85)]">
                {currentPreview ? (
                  <img
                    src={currentPreview.dataUrl}
                    alt={`Aura Wrapped - ${activeSlide.label}`}
                    className="w-full h-full object-contain select-none"
                    draggable={false}
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-white/40">
                    <Loader2 size={22} className="animate-spin text-brand-primary" />
                    <span className="text-[11px]">
                      {renderingSlide ? 'Renderizando tarjeta 1080×1920…' : 'Cargando…'}
                    </span>
                  </div>
                )}

                {/* Controles laterales izquierda/derecha */}
                {availableSlides.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={goPrev}
                      className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 bg-black/70 hover:bg-black border border-white/20 flex items-center justify-center text-white/80 hover:text-white transition-colors cursor-pointer"
                      aria-label="Tarjeta anterior"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={goNext}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 bg-black/70 hover:bg-black border border-white/20 flex items-center justify-center text-white/80 hover:text-white transition-colors cursor-pointer"
                      aria-label="Tarjeta siguiente"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </>
                )}
              </div>

              {/* Pestañas rápidas de las 4 tarjetas */}
              <div className="flex border border-white/15 bg-white/[0.03] divide-x divide-white/10 mt-2.5">
                {availableSlides.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSlideIdx(idx)}
                    className={`flex-1 px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer truncate ${
                      idx === slideIdx
                        ? 'bg-white text-black'
                        : 'text-white/55 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Acciones para Instagram Stories y descarga */}
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={handleShareInstagramStory}
                disabled={sharing || !currentPreview}
                className="w-full py-3 px-4 bg-gradient-to-r from-[#F27D26] via-[#E1306C] to-[#833AB4] text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 hover:brightness-110 active:scale-[0.99] transition-all disabled:opacity-50 cursor-pointer"
              >
                {sharing ? <Loader2 size={15} className="animate-spin" /> : <Instagram size={16} />}
                <span>Subir «{activeSlide.label}» a Instagram Stories</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleDownloadCurrent}
                  disabled={!currentPreview}
                  className="py-2.5 px-3 bg-white/[0.04] hover:bg-white/[0.1] border border-white/15 text-white/85 text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 cursor-pointer"
                >
                  <Download size={14} />
                  <span>Guardar esta</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadAll}
                  disabled={downloadingAll}
                  className="py-2.5 px-3 bg-white/[0.04] hover:bg-white/[0.1] border border-white/15 text-white/85 text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 cursor-pointer"
                >
                  {downloadingAll ? <Loader2 size={14} className="animate-spin" /> : <Layers size={14} />}
                  <span>Guardar pack ({availableSlides.length})</span>
                </button>
              </div>
            </div>
          </>
        )}

        {/* Toast flotante */}
        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              className="flex items-center justify-center gap-1.5 py-2 px-3 bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[11px] font-semibold"
            >
              <Check size={13} />
              <span>{toast}</span>
            </motion.div>
          )}
        </AnimatePresence>
        </div>
      </motion.div>
    </motion.div>
  );
};
