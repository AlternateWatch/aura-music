import { getResponsiveCoverSrcSet, DEFAULT_COVER, getThumbnailUrl } from '../utils/api';
import { useState, useEffect, useRef } from "react";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  Mic2,
  Shuffle,
  Repeat,
  Maximize2,
  MonitorPlay,
  SlidersHorizontal,
  Heart,
} from "lucide-react";
import { type Song } from "../constants";
import { useAudioPlaybackTime } from "../hooks/useAudioEngine";
import { useFileUrl } from "../hooks/useFileUrl";
import { motion } from "motion/react";
import { hapticImpact, hapticSuccess } from "../utils/haptics";
import type { AudioSettings } from "../audio/audioSettings";

interface PlayerBarProps {
  currentSong: Song;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;

  getCurrentTime: () => number;
  subscribeToTime: (listener: () => void) => () => void;

  onTogglePlay: (e: any) => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (time: number) => void;
  onVolumeChange: (volume: number) => void;
  isShuffle: boolean;
  isLoop: boolean;
  onToggleShuffle: (e: any) => void;
  onToggleLoop: (e: any) => void;
  onToggleLyrics: (e: any) => void;
  onOpenAudioSettings: () => void;
  onOpenFullPlayer: () => void;
  onToggleFocusMode: () => void;
  isFocusMode: boolean;
  activeTheme: string;
  mobilePlayerStyle?: "floating" | "classic" | "minimal" | "card";
  isLiked?: boolean;
  onToggleLike?: () => void;
  audioSettings?: AudioSettings;
}

export function PlayerBar({
  currentSong,
  isPlaying,
  currentTime,
  duration,
  volume,
  getCurrentTime,
  subscribeToTime,
  onTogglePlay,
  onNext,
  onPrevious,
  onSeek,
  onVolumeChange,
  isShuffle,
  isLoop,
  onToggleShuffle,
  onToggleLoop,
  onToggleLyrics,
  onOpenAudioSettings,
  onOpenFullPlayer,
  onToggleFocusMode,
  isFocusMode,
  activeTheme,
  mobilePlayerStyle,
  isLiked,
  onToggleLike,
  audioSettings,
}: PlayerBarProps) {

  const currentMobileStyle = mobilePlayerStyle || (typeof window !== "undefined" ? (localStorage.getItem("aura_mobile_player_style") as any) : null) || "floating";

  const liveCurrentTime = useAudioPlaybackTime(
  getCurrentTime,
  subscribeToTime
);

const [localProgress, setLocalProgress] = useState(currentTime);
const [isDragging, setIsDragging] = useState(false);
const resolvedCoverUrl = useFileUrl(currentSong?.coverUrl);

  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const [swipeOffset, setSwipeOffset] = useState(0);

  const handleMobileTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
    };
  };

  const handleMobileTouchMove = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const touch = e.touches[0];
    const deltaX = touch.clientX - touchStartRef.current.x;
    const deltaY = touch.clientY - touchStartRef.current.y;
    // Solo desplazamos visualmente si el gesto es claramente horizontal
    if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) < 120) {
      setSwipeOffset(deltaX * 0.4);
    }
  };

  const handleMobileTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - touchStartRef.current.x;
    const deltaY = touch.clientY - touchStartRef.current.y;
    const deltaTime = Date.now() - touchStartRef.current.time;
    touchStartRef.current = null;
    setSwipeOffset(0);

    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    // 1. Gesto vertical hacia arriba: abrir Full Player
    if (deltaY < -40 && absY > absX * 1.1 && deltaTime < 600) {
      hapticImpact("light");
      onOpenFullPlayer();
      return;
    }

    // 2. Gesto horizontal: cambiar canción
    if (absX > 45 && absX > absY * 1.1 && deltaTime < 600) {
      if (deltaX < 0) {
        // Swipe hacia la izquierda -> Siguiente
        hapticImpact("medium");
        onNext();
      } else {
        // Swipe hacia la derecha -> Anterior
        hapticImpact("medium");
        onPrevious();
      }
      return;
    }

    // 3. Toque simple (tap sin desplazamiento): abrir Full Player
    if (absX < 12 && absY < 12) {
      onOpenFullPlayer();
    }
  };

  const formatTime = (time: number) => {
    if (!Number.isFinite(time) || time < 0) return "0:00";
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setLocalProgress(parseFloat(e.target.value));
  };

  const handleSeekStart = (e?: React.MouseEvent | React.TouchEvent) => {
  if (e) e.stopPropagation();

  setLocalProgress(liveCurrentTime);
  setIsDragging(true);
};

 const handleSeekEnd = (e?: React.MouseEvent | React.TouchEvent) => {
  if (e) e.stopPropagation();

  setIsDragging(false);
  onSeek(localProgress);
};

  const progressValue = isDragging ? localProgress : liveCurrentTime;
  const progressPercent = (duration > 0 && Number.isFinite(duration))
    ? Math.min(100, Math.max(0, ((progressValue || 0) / duration) * 100))
    : 0;

  const glassClasses =
    activeTheme === "light"
      ? "border-black/5 bg-white/60"
      : "border-white/10 bg-black/40";

  const mobileGlassClasses =
    activeTheme === "light"
      ? "bg-white/60 backdrop-blur-xl border-black/10"
      : "bg-black/40 backdrop-blur-xl border-white/10";

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      style={{
        WebkitTapHighlightColor: "transparent",
        WebkitTouchCallout: "none",
        userSelect: "none",
      }}
      className={`
        relative w-full max-w-[100vw] shrink-0
        transition-all duration-1000 z-[100]
        outline-none select-none
        bg-transparent md:backdrop-blur-md md:border-t md:box-border
        ${activeTheme === "light" ? "md:border-black/5 md:bg-white/60" : "md:border-white/10 md:bg-black/40"}
      `}
 >

      {/* =========================================================
          MOBILE MULTI-STYLE MINI-PLAYER
          ========================================================= */}
      {currentMobileStyle === 'classic' ? (
        /* 1. DOCK CLÁSICO: Barra ancha inferior acoplada con barra de tiempo completa */
        <div className={`flex md:hidden flex-col w-full h-auto pt-2.5 pb-[calc(0.7rem+env(safe-area-inset-bottom))] px-4 gap-2.5 border-t box-border select-none ${mobileGlassClasses}`}>
          <div className="flex items-center justify-between w-full min-w-0 gap-3">
            <div
              onClick={onOpenFullPlayer}
              onTouchStart={handleMobileTouchStart}
              onTouchMove={handleMobileTouchMove}
              onTouchEnd={handleMobileTouchEnd}
              style={{
                transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined,
                transition: swipeOffset === 0 ? "transform 0.25s cubic-bezier(0.16, 1, 0.3, 1)" : "none",
              }}
              className="flex items-center gap-3 flex-1 min-w-0 cursor-pointer"
            >
              <div className="w-11 h-11 rounded-lg overflow-hidden shrink-0 border border-white/10 shadow-md bg-white/5">
                <img
                  src={getThumbnailUrl(resolvedCoverUrl || currentSong.coverUrl, 150) || DEFAULT_COVER}
                  srcSet={getResponsiveCoverSrcSet(resolvedCoverUrl || currentSong.coverUrl, 300)}
                  sizes="48px"
                  loading="eager"
                  fetchPriority="high"
                  className="w-full h-full object-cover"
                  alt={currentSong.title}
                />
              </div>
              <div className="flex flex-col min-w-0 flex-1">
                <h4 className="font-bold text-sm truncate text-white leading-tight">{currentSong.title}</h4>
                <p className="text-white/50 text-[10px] uppercase font-bold tracking-wider truncate mt-0.5">{currentSong.artist}</p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); hapticImpact("light"); onPrevious(); }}
                className="w-8 h-8 flex items-center justify-center text-white/50 active:scale-90 transition-transform cursor-pointer outline-none"
              >
                <SkipBack size={18} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); hapticImpact("medium"); onTogglePlay(e); }}
                className="w-10 h-10 flex items-center justify-center rounded-full bg-white text-black shrink-0 active:scale-95 transition-transform shadow-xl cursor-pointer outline-none"
              >
                {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} className="ml-0.5" fill="currentColor" />}
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); hapticImpact("light"); onNext(); }}
                className="w-8 h-8 flex items-center justify-center text-white/50 active:scale-90 transition-transform cursor-pointer outline-none"
              >
                <SkipForward size={18} fill="currentColor" />
              </button>
            </div>
          </div>

          {/* Fila 2: Scrubber interactivo */}
          <div className="flex items-center w-full min-w-0 gap-2 sm:gap-3" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onToggleShuffle(e); }}
              className={`w-7 h-7 flex items-center justify-center shrink-0 transition-transform active:scale-90 ${isShuffle ? "text-brand-primary" : "text-white/40"}`}
            >
              <Shuffle size={14} />
            </button>
            <span className="text-[10px] font-bold text-white/40 w-7 text-right font-mono shrink-0 pointer-events-none">
              {formatTime(progressValue)}
            </span>
            <div className="relative flex-1 h-1.5 flex items-center min-w-0">
              <div className="absolute inset-0 bg-white/10 rounded-full w-full h-full pointer-events-none" />
              <div
                className="absolute left-0 bg-white rounded-full h-full z-10 pointer-events-none"
                style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
              />
              <input
                type="range"
                min="0"
                max={duration || 0}
                step="0.1"
                value={progressValue}
                onClick={(e) => e.stopPropagation()}
                onMouseDown={handleSeekStart}
                onChange={handleSeekChange}
                onMouseUp={handleSeekEnd}
                onTouchStart={handleSeekStart}
                onTouchEnd={handleSeekEnd}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-20 outline-none"
              />
              <div
                className="absolute top-1/2 -translate-y-1/2 w-3 h-3 bg-white rounded-full shadow-md z-30 pointer-events-none"
                style={{ left: `calc(${Math.min(100, Math.max(0, progressPercent))}% - 6px)` }}
              />
            </div>
            <span className="text-[10px] font-bold text-white/40 w-7 font-mono shrink-0 pointer-events-none">
              {formatTime(duration)}
            </span>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onToggleLoop(e); }}
              className={`w-7 h-7 flex items-center justify-center shrink-0 transition-transform active:scale-90 ${isLoop ? "text-brand-primary" : "text-white/40"}`}
            >
              <Repeat size={14} />
            </button>
          </div>
        </div>
      ) : currentMobileStyle === 'minimal' ? (
        /* 2. MINIMAL GLASS: Ultracompacta con carátula circular y controles esenciales */
        <div className="flex md:hidden w-full px-3 pt-1 pb-[calc(0.6rem+env(safe-area-inset-bottom))] box-border">
          <div className={`relative flex items-center justify-between w-full h-[52px] px-2.5 rounded-full border shadow-[0_8px_28px_rgba(0,0,0,0.45)] overflow-hidden select-none ${mobileGlassClasses}`}>
            {/* Barra capilar inferior pegada a la base */}
            <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/10 overflow-hidden pointer-events-none">
              <div
                className="h-full bg-brand-primary transition-all duration-150"
                style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
              />
            </div>
            <div
              onClick={onOpenFullPlayer}
              onTouchStart={handleMobileTouchStart}
              onTouchMove={handleMobileTouchMove}
              onTouchEnd={handleMobileTouchEnd}
              style={{
                transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined,
                transition: swipeOffset === 0 ? "transform 0.25s cubic-bezier(0.16, 1, 0.3, 1)" : "none",
              }}
              className="flex items-center gap-2.5 flex-1 h-full min-w-0 pr-2 cursor-pointer"
            >
              <div className="w-8 h-8 rounded-full overflow-hidden shrink-0 border border-white/15 shadow-sm bg-white/5 pointer-events-none">
                <img
                  src={getThumbnailUrl(resolvedCoverUrl || currentSong.coverUrl, 150) || DEFAULT_COVER}
                  srcSet={getResponsiveCoverSrcSet(resolvedCoverUrl || currentSong.coverUrl, 300)}
                  sizes="32px"
                  className="w-full h-full object-cover"
                  alt={currentSong.title}
                />
              </div>
              <div className="flex items-baseline gap-1.5 min-w-0 flex-1 pointer-events-none">
                <span className="font-bold text-xs truncate text-white leading-tight">{currentSong.title}</span>
                <span className="text-white/40 text-[10px] truncate shrink-0">· {currentSong.artist}</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 pointer-events-auto z-10">
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); hapticImpact("medium"); onTogglePlay(e); }}
                className="w-8 h-8 flex items-center justify-center rounded-full bg-white text-black active:scale-95 shadow transition-transform cursor-pointer outline-none"
                title={isPlaying ? "Pausar" : "Reproducir"}
              >
                {isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} className="ml-0.5" fill="currentColor" />}
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); hapticImpact("light"); onNext(); }}
                className="w-8 h-8 flex items-center justify-center text-white/50 hover:text-white active:scale-90 transition-transform cursor-pointer outline-none"
                title="Siguiente"
              >
                <SkipForward size={16} fill="currentColor" />
              </button>
            </div>
          </div>
        </div>
      ) : currentMobileStyle === 'card' ? (
        /* 3. TARJETA MODERNA: Tarjeta flotante con botón rápido de Favoritos y carátula expandida */
        <div className="flex md:hidden w-full px-3 pt-1 pb-[calc(0.6rem+env(safe-area-inset-bottom))] box-border">
          <div className={`relative flex flex-col w-full p-2.5 rounded-2xl border shadow-[0_12px_36px_rgba(0,0,0,0.45)] overflow-hidden select-none gap-2 ${mobileGlassClasses}`}>
            <div className="flex items-center justify-between w-full min-w-0 gap-2.5">
              <div
                onClick={onOpenFullPlayer}
                onTouchStart={handleMobileTouchStart}
                onTouchMove={handleMobileTouchMove}
                onTouchEnd={handleMobileTouchEnd}
                style={{
                  transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined,
                  transition: swipeOffset === 0 ? "transform 0.25s cubic-bezier(0.16, 1, 0.3, 1)" : "none",
                }}
                className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer"
              >
                <div className="w-10 h-10 rounded-xl overflow-hidden shrink-0 border border-white/10 shadow bg-white/5 pointer-events-none">
                  <img
                    src={getThumbnailUrl(resolvedCoverUrl || currentSong.coverUrl, 150) || DEFAULT_COVER}
                    srcSet={getResponsiveCoverSrcSet(resolvedCoverUrl || currentSong.coverUrl, 300)}
                    sizes="40px"
                    className="w-full h-full object-cover"
                    alt={currentSong.title}
                  />
                </div>
                <div className="flex flex-col min-w-0 flex-1 justify-center pointer-events-none">
                  <h4 className="font-bold text-xs truncate text-white leading-tight">{currentSong.title}</h4>
                  <p className="text-white/50 text-[10px] uppercase font-semibold tracking-wider truncate mt-0.5">{currentSong.artist}</p>
                </div>
              </div>

              {/* Botón rápido de Favoritos + Controles táctiles */}
              <div className="flex items-center gap-1.5 shrink-0 z-10">
                {onToggleLike && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); if (!isLiked) { void hapticSuccess(); } else { void hapticImpact("light"); } onToggleLike(); }}
                    className="w-8 h-8 flex items-center justify-center text-white/50 hover:text-red-400 active:scale-90 transition-transform cursor-pointer outline-none"
                    title={isLiked ? "Quitar de Favoritos" : "Añadir a Favoritos"}
                  >
                    <Heart size={16} fill={isLiked ? "currentColor" : "none"} className={isLiked ? "text-red-500" : ""} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); hapticImpact("light"); onPrevious(); }}
                  className="w-7 h-7 flex items-center justify-center text-white/50 active:scale-90 transition-transform cursor-pointer outline-none"
                  title="Anterior"
                >
                  <SkipBack size={15} fill="currentColor" />
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); hapticImpact("medium"); onTogglePlay(e); }}
                  className="w-8 h-8 flex items-center justify-center rounded-full bg-brand-primary text-black active:scale-95 shadow transition-transform cursor-pointer outline-none"
                  title={isPlaying ? "Pausar" : "Reproducir"}
                >
                  {isPlaying ? <Pause size={15} fill="currentColor" /> : <Play size={15} className="ml-0.5" fill="currentColor" />}
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); hapticImpact("light"); onNext(); }}
                  className="w-7 h-7 flex items-center justify-center text-white/50 active:scale-90 transition-transform cursor-pointer outline-none"
                  title="Siguiente"
                >
                  <SkipForward size={15} fill="currentColor" />
                </button>
              </div>
            </div>

            {/* Barra de progreso de la tarjeta */}
            <div className="relative w-full h-1 bg-white/10 rounded-full overflow-hidden pointer-events-none">
              <div
                className="h-full bg-brand-primary rounded-full transition-all duration-150"
                style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
              />
            </div>
          </div>
        </div>
      ) : (
        /* 4. ISLA FLOTANTE (Por defecto): Píldora moderna suspendida con micro-progreso superior */
        <div className="flex md:hidden w-full px-3 pt-1 pb-[calc(0.6rem+env(safe-area-inset-bottom))] box-border">
          <div
            style={{
              WebkitTapHighlightColor: "transparent",
              WebkitTouchCallout: "none",
            }}
            className={`relative flex items-center justify-between w-full h-[62px] px-3 rounded-2xl border shadow-[0_12px_36px_rgba(0,0,0,0.45)] overflow-hidden select-none ${mobileGlassClasses}`}
          >
            {/* Hairline Progress Bar along the top edge */}
            <div className="absolute top-0 left-0 right-0 h-[2.5px] bg-white/10 overflow-hidden pointer-events-none">
              <div
                className="h-full bg-brand-primary transition-all duration-150"
                style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
              />
            </div>

            {/* Left: Cover Art & Song Info */}
            <div
              onClick={onOpenFullPlayer}
              onTouchStart={handleMobileTouchStart}
              onTouchMove={handleMobileTouchMove}
              onTouchEnd={handleMobileTouchEnd}
              style={{
                transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined,
                transition: swipeOffset === 0 ? "transform 0.25s cubic-bezier(0.16, 1, 0.3, 1)" : "none",
              }}
              className="flex items-center gap-3 flex-1 h-full min-w-0 will-change-transform pr-2 cursor-pointer"
            >
              <div className="w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-white/10 shadow-md bg-white/5 pointer-events-none">
                <img
                  src={getThumbnailUrl(resolvedCoverUrl || currentSong.coverUrl, 150) || DEFAULT_COVER}
                  srcSet={getResponsiveCoverSrcSet(resolvedCoverUrl || currentSong.coverUrl, 300)}
                  sizes="56px"
                  loading="eager"
                  fetchPriority="high"
                  decoding="sync"
                  className="w-full h-full object-cover"
                  alt={currentSong.title}
                  onError={(e) => {
                    if (!e.currentTarget.src.includes('default_cover.jpg') && !e.currentTarget.src.includes('default-cover.jpg')) {
                      e.currentTarget.src = DEFAULT_COVER;
                      e.currentTarget.removeAttribute('srcset');
                    }
                  }}
                />
              </div>
              <div className="flex flex-col min-w-0 flex-1 justify-center pointer-events-none">
                <h4 className="font-bold text-sm truncate text-white leading-tight">
                  {currentSong.title}
                </h4>
                <p className="text-white/50 text-[11px] uppercase font-semibold tracking-wide truncate mt-0.5">
                  {currentSong.artist}
                </p>
              </div>
            </div>

            {/* Right: Controls (Previous, Play/Pause, Next) */}
            <div 
              onClick={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onTouchMove={(e) => e.stopPropagation()}
              onTouchEnd={(e) => e.stopPropagation()}
              className="flex items-center gap-1.5 shrink-0 pointer-events-auto z-10"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  hapticImpact("light");
                  onPrevious();
                }}
                style={{
                  WebkitTapHighlightColor: "transparent",
                  WebkitTouchCallout: "none",
                }}
                className="w-8 h-8 flex items-center justify-center text-white/50 hover:text-white active:scale-90 transition-transform cursor-pointer outline-none focus:outline-none"
                title="Anterior"
              >
                <SkipBack size={18} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  hapticImpact("medium");
                  onTogglePlay(e);
                }}
                style={{
                  WebkitTapHighlightColor: "transparent",
                  WebkitTouchCallout: "none",
                }}
                className="w-10 h-10 flex items-center justify-center rounded-full bg-brand-primary text-black shrink-0 active:scale-95 transition-transform shadow-lg cursor-pointer outline-none focus:outline-none"
                title={isPlaying ? "Pausar" : "Reproducir"}
              >
                {isPlaying ? (
                  <Pause size={18} className="text-black" fill="black" />
                ) : (
                  <Play size={18} className="ml-0.5 text-black" fill="black" />
                )}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  hapticImpact("light");
                  onNext();
                }}
                style={{
                  WebkitTapHighlightColor: "transparent",
                  WebkitTouchCallout: "none",
                }}
                className="w-8 h-8 flex items-center justify-center text-white/50 hover:text-white active:scale-90 transition-transform cursor-pointer outline-none focus:outline-none"
                title="Siguiente"
              >
                <SkipForward size={18} fill="currentColor" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================
          DESKTOP LAYOUT
          ========================================================= */}
      <div className="hidden md:flex items-center justify-between w-full h-24 px-6 lg:px-10 gap-6 box-border">
        <div className="flex items-center gap-4 w-1/3 min-w-0 shrink-0">
          <div className="w-14 h-14 rounded-lg overflow-hidden shrink-0 border border-white/10 shadow-xl bg-white/5">
            <img
              src={getThumbnailUrl(resolvedCoverUrl || currentSong.coverUrl, 150) || DEFAULT_COVER}
              srcSet={getResponsiveCoverSrcSet(resolvedCoverUrl || currentSong.coverUrl, 300)}
              sizes="56px"
              loading="eager"
              fetchPriority="high"
              decoding="sync"
              className="w-full h-full object-cover"
              alt={currentSong.title}
              onError={(e) => {
                if (!e.currentTarget.src.includes('default_cover.jpg') && !e.currentTarget.src.includes('default-cover.jpg')) {
                  e.currentTarget.src = DEFAULT_COVER;
                  e.currentTarget.removeAttribute('srcset');
                }
              }}
            />
          </div>
          <div className="flex flex-col min-w-0 flex-1">
            <h4 className="font-bold text-sm truncate text-white">
              {currentSong.title}
            </h4>
            <p className="text-white/40 text-[10px] uppercase font-bold truncate mt-1">
              {currentSong.artist}
            </p>
          </div>
        </div>

        <div className="flex flex-col items-center justify-center gap-3 w-1/3 max-w-xl min-w-0 shrink-0">
          <div className="flex items-center justify-center gap-8 w-full">
            <button
              onClick={onToggleShuffle}
              className={`transition-all hover:scale-110 shrink-0 outline-none ${
                isShuffle ? "text-brand-primary" : "text-white/30 hover:text-white"
              }`}
            >
              <Shuffle size={16} />
            </button>
            <button
              onClick={onPrevious}
              className="text-white/50 hover:text-white transition-all hover:scale-110 shrink-0 outline-none"
            >
              <SkipBack size={20} fill="currentColor" />
            </button>
            <button
              onClick={onTogglePlay}
              className="w-10 h-10 flex items-center justify-center rounded-full bg-white text-black shrink-0 hover:scale-105 active:scale-95 transition-all shadow-xl outline-none"
            >
              {isPlaying ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Play size={18} className="ml-0.5" fill="currentColor" />
              )}
            </button>
            <button
              onClick={onNext}
              className="text-white/50 hover:text-white transition-all hover:scale-110 shrink-0 outline-none"
            >
              <SkipForward size={20} fill="currentColor" />
            </button>
            <button
              onClick={onToggleLoop}
              className={`transition-all hover:scale-110 shrink-0 outline-none ${
                isLoop ? "text-brand-primary" : "text-white/30 hover:text-white"
              }`}
            >
              <Repeat size={16} />
            </button>
          </div>
          <div className="flex items-center w-full min-w-0 gap-3">
            <span className="text-[10px] font-bold text-white/30 w-10 text-right font-mono shrink-0 pointer-events-none">
              {formatTime(progressValue)}
            </span>
            <div className="relative flex-1 h-1.5 group flex items-center min-w-0">
              <div className="absolute inset-0 bg-white/10 rounded-full w-full h-full pointer-events-none" />
              <div
                className="absolute left-0 bg-white rounded-full h-full z-10 pointer-events-none"
                style={{
                  width: `${Math.min(100, Math.max(0, progressPercent))}%`,
                }}
              />
              <input
                type="range"
                min="0"
                max={duration || 0}
                step="0.1"
                value={progressValue}
                onChange={handleSeekChange}
                onMouseDown={handleSeekStart}
                onMouseUp={handleSeekEnd}
                onTouchStart={handleSeekStart}
                onTouchEnd={handleSeekEnd}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-20 outline-none"
              />
              <div
                className="absolute top-1/2 -translate-y-1/2 w-3 h-3 bg-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity z-30 pointer-events-none shadow-md"
                style={{
                  left: `calc(${Math.min(100, Math.max(0, progressPercent))}% - 6px)`,
                }}
              />
            </div>
            <span className="text-[10px] font-bold text-white/30 w-10 font-mono shrink-0 pointer-events-none">
              {formatTime(duration)}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-6 w-1/3 min-w-0 shrink-0">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleFocusMode();
            }}
            className={`transition-all hover:scale-110 shrink-0 outline-none ${
              isFocusMode ? "text-brand-primary" : "text-white/30 hover:text-white"
            }`}
          >
            <MonitorPlay size={18} />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onOpenFullPlayer();
            }}
            className="text-white/30 hover:text-white transition-all hover:scale-110 shrink-0 outline-none"
          >
            <Maximize2 size={18} />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleLyrics(e);
            }}
            className="text-white/30 hover:text-brand-primary transition-all hover:scale-110 shrink-0 outline-none"
          >
            <Mic2 size={18} />
          </button>
          <button
            title="Ajustes de audio, velocidad y efectos"
            aria-label="Ajustes de audio, velocidad y efectos"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAudioSettings();
            }}
            className={`transition-all hover:scale-110 shrink-0 outline-none flex items-center gap-1.5 ${
              ((audioSettings?.playbackRate?.rate ?? 1.0) !== 1.0 || (audioSettings?.playbackRate?.reverbWet ?? 0) > 0)
                ? 'text-brand-primary'
                : 'text-white/30 hover:text-brand-primary'
            }`}
          >
            <SlidersHorizontal size={18} />
            {((audioSettings?.playbackRate?.rate ?? 1.0) !== 1.0 || (audioSettings?.playbackRate?.reverbWet ?? 0) > 0) && (
              <span className="hidden xl:inline text-[9px] font-bold font-mono px-1.5 py-0.5 rounded-full bg-brand-primary/20 text-brand-primary border border-brand-primary/30">
                {audioSettings?.playbackRate?.preset === 'nightcore' ? '⚡ NC' : audioSettings?.playbackRate?.preset === 'slowed' ? '🌙 SL' : `${audioSettings?.playbackRate?.rate}x`}
              </span>
            )}
          </button>

          <div
            onWheel={(e) => {
              e.preventDefault();
              const delta = e.deltaY < 0 ? 0.02 : -0.02;
              onVolumeChange(Math.max(0, Math.min(1, Number((volume + delta).toFixed(3)))));
            }}
            title="Usa la rueda del ratón para ajuste fino (±2%)"
            className="hidden lg:flex items-center gap-2.5 bg-white/5 px-3.5 py-2 rounded-full border border-white/5 group shrink-0"
          >
            <button
              type="button"
              onClick={() => onVolumeChange(volume === 0 ? 0.55 : 0)}
              className="text-white/40 hover:text-white transition-colors cursor-pointer outline-none shrink-0"
              title={volume === 0 ? "Activar sonido" : "Silenciar"}
            >
              <Volume2 size={14} />
            </button>
            <div className="relative w-28 xl:w-32 h-1.5 flex items-center">
              <div className="absolute inset-0 bg-white/10 rounded-full w-full h-full" />
              <div
                className="absolute left-0 bg-white/60 rounded-full h-full pointer-events-none"
                style={{ width: `${volume * 100}%` }}
              />

              {/* Bolita circular blanca restaurada para PC */}
              <input
                type="range"
                min="0"
                max="1"
                step="0.005"
                value={volume}
                onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
                className="absolute inset-0 w-full h-full appearance-none bg-transparent cursor-pointer z-20 outline-none [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-lg"
              />
            </div>
          </div>
        </div>
      </div>
    </motion.div>
  );
}