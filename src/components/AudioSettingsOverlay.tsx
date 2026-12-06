import React, { useMemo, useRef, useSyncExternalStore } from "react";
import { motion } from "motion/react";
import { X, SlidersHorizontal, Activity, RotateCcw, Radio, Zap, Gauge, Sparkles, Wifi } from "lucide-react";
import { hapticImpact, hapticSelection } from "../utils/haptics";
import {
  AudioSettings,
  NORMALIZER_TARGETS,
  PLAYBACK_PRESETS,
} from "../audio/audioSettings";
import {
  EQ_BAND_COUNT,
  EQ_LABELS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESETS,
  CUSTOM_PRESET_ID,
  clampDb,
  responseDb,
  logFrequencies,
  autoPreampDb,
} from "../audio/eqMath";
import type { AudioStatus } from "../audio/audioGraph";

interface Props {
  onClose: () => void;
  settings: AudioSettings;
  onChange: (next: AudioSettings) => void;
  subscribeStatus: (listener: () => void) => () => void;
  getStatus: () => AudioStatus;
  onClearLoudnessCache: () => void;
}

const fmtDb = (v: number, digits = 1) => `${v > 0.05 ? "+" : ""}${v.toFixed(digits)}`;

const Toggle: React.FC<{ on: boolean; onClick: () => void; label: string }> = ({ on, onClick, label }) => (
  <button
    role="switch"
    aria-checked={on}
    aria-label={label}
    onClick={onClick}
    className={`w-12 h-6 rounded-full transition-all relative shrink-0 outline-none ${on ? "bg-brand-primary" : "bg-white/10"}`}
  >
    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all ${on ? "left-7" : "left-1"}`} />
  </button>
);

// ---------------------------------------------------------------------------
// Slider vertical propio: los <input type="range"> verticales no se comportan
// igual en WebView2, Android WebView y Safari.

const BandSlider: React.FC<{
  label: string;
  value: number;
  disabled: boolean;
  onChange: (v: number) => void;
}> = ({ label, value, disabled, onChange }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const fromPointer = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const t = 1 - (clientY - r.top) / r.height;
    const raw = EQ_MIN_DB + t * (EQ_MAX_DB - EQ_MIN_DB);
    onChange(clampDb(Math.round(raw * 2) / 2)); // pasos de 0,5 dB
  };

  const pct = ((value - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) * 100;
  const zeroPct = ((0 - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) * 100;
  const fillBottom = Math.min(pct, zeroPct);
  const fillHeight = Math.abs(pct - zeroPct);

  return (
    <div className={`flex flex-col items-center gap-2 flex-1 min-w-0 select-none ${disabled ? "opacity-40" : ""}`}>
      <span className="text-[10px] font-mono font-bold text-white/50 h-3 leading-none">
        {value === 0 ? "0" : fmtDb(value)}
      </span>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={`${label} Hz`}
        aria-valuemin={EQ_MIN_DB}
        aria-valuemax={EQ_MAX_DB}
        aria-valuenow={value}
        className="relative w-8 h-36 flex justify-center cursor-pointer outline-none group"
        style={{ touchAction: "none" }}
        onPointerDown={(e) => {
          if (disabled) return;
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e.clientY);
        }}
        onPointerMove={(e) => { if (dragging.current) fromPointer(e.clientY); }}
        onPointerUp={() => { dragging.current = false; }}
        onPointerCancel={() => { dragging.current = false; }}
        onDoubleClick={() => { if (!disabled) onChange(0); }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "ArrowUp" || e.key === "ArrowRight") { e.preventDefault(); onChange(clampDb(value + 0.5)); }
          if (e.key === "ArrowDown" || e.key === "ArrowLeft") { e.preventDefault(); onChange(clampDb(value - 0.5)); }
          if (e.key === "Home") { e.preventDefault(); onChange(EQ_MIN_DB); }
          if (e.key === "End") { e.preventDefault(); onChange(EQ_MAX_DB); }
          if (e.key === "0") { e.preventDefault(); onChange(0); }
        }}
      >
        <div className="absolute inset-y-0 w-[3px] bg-white/10 rounded-full" />
        <div className="absolute w-2 h-[2px] bg-white/25 rounded-full" style={{ bottom: `${zeroPct}%` }} />
        <div
          className="absolute w-[3px] bg-brand-primary rounded-full"
          style={{ bottom: `${fillBottom}%`, height: `${fillHeight}%` }}
        />
        <div
          className="absolute w-4 h-4 bg-white rounded-full shadow-lg border-2 border-black group-focus-visible:ring-2 ring-brand-primary transition-transform group-hover:scale-110"
          style={{ bottom: `calc(${pct}% - 8px)` }}
        />
      </div>
      <span className="text-[10px] font-bold text-white/30 uppercase tracking-wider">{label}</span>
    </div>
  );
};

// ---------------------------------------------------------------------------

const CURVE_W = 600;
const CURVE_H = 110;
const CURVE_FREQS = logFrequencies(140);

const EqCurve: React.FC<{ bands: number[]; active: boolean }> = ({ bands, active }) => {
  const { path, area } = useMemo(() => {
    const resp = responseDb(bands, CURVE_FREQS);
    const yOf = (db: number) => {
      const t = (Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, db)) - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB);
      return CURVE_H - t * CURVE_H;
    };
    const pts = resp.map((db, i) => [(i / (CURVE_FREQS.length - 1)) * CURVE_W, yOf(db)] as const);
    const d = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const mid = yOf(0);
    return { path: d, area: `${d} L${CURVE_W},${mid} L0,${mid} Z` };
  }, [bands]);

  const gridDb = [-6, 0, 6];
  const yOf = (db: number) => CURVE_H - ((db - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) * CURVE_H;

  return (
    <svg viewBox={`0 0 ${CURVE_W} ${CURVE_H}`} className="w-full h-24" preserveAspectRatio="none" aria-hidden>
      {gridDb.map((db) => (
        <line
          key={db}
          x1={0} x2={CURVE_W} y1={yOf(db)} y2={yOf(db)}
          stroke={db === 0 ? "var(--color-brand-primary, #F27D26)" : "white"} strokeOpacity={db === 0 ? (active ? 0.6 : 0.25) : 0.06} strokeDasharray={db === 0 ? undefined : "4 6"}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path d={area} fill="var(--color-brand-primary, #F27D26)" fillOpacity={active ? 0.15 : 0.04} />
      <path
        d={path} fill="none" stroke="var(--color-brand-primary, #F27D26)" strokeOpacity={active ? 1 : 0.35}
        strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
};

// ---------------------------------------------------------------------------

const METER_MIN = -40;
const METER_MAX = 0;
const meterPct = (lufs: number) =>
  Math.max(0, Math.min(100, ((lufs - METER_MIN) / (METER_MAX - METER_MIN)) * 100));

const sourceLabel = (s: AudioStatus): string => {
  if (s.meter === "unsupported" && s.source !== "cache") return "Medidor en vivo no disponible en este dispositivo";
  switch (s.source) {
    case "cache": return "Pista analizada · nivel exacto aplicado";
    case "live": return `Midiendo al reproducir · ${Math.round(s.coverage * 100)}%`;
    case "prior": return "Partiendo de la media de tu biblioteca · midiendo…";
    case "waiting": return s.graphReady ? "Escuchando los primeros segundos…" : "Empezará en la próxima reproducción";
    default: return "";
  }
};

const NormalizerSection: React.FC<Pick<Props, "settings" | "onChange" | "subscribeStatus" | "getStatus" | "onClearLoudnessCache">> = ({
  settings, onChange, subscribeStatus, getStatus, onClearLoudnessCache,
}) => {
  const status = useSyncExternalStore(subscribeStatus, getStatus, getStatus);
  const n = settings.normalizer;
  const set = (patch: Partial<AudioSettings["normalizer"]>) =>
    onChange({ ...settings, normalizer: { ...n, ...patch } });

  const showLive = n.enabled && status.graphReady;

  return (
    <section className="p-5 sm:p-6 bg-transparent">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Activity className="text-brand-primary" size={18} />
          <div>
            <p className="text-sm font-bold text-white leading-none">Normalizador</p>
            <p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">
              Iguala el volumen entre pistas
            </p>
          </div>
        </div>
        <Toggle on={n.enabled} onClick={() => set({ enabled: !n.enabled })} label="Normalizador" />
      </div>

      <div className={`mt-5 transition-opacity ${n.enabled ? "" : "opacity-40 pointer-events-none"}`}>
        <div className="grid grid-cols-3 border border-white/15 bg-white/[0.025] divide-x divide-white/10">
          {NORMALIZER_TARGETS.map((t) => {
            const active = n.targetLufs === t.lufs;
            return (
              <button
                key={t.lufs}
                onClick={() => set({ targetLufs: t.lufs })}
                title={t.hint}
                className={`py-2.5 text-[10px] font-bold uppercase tracking-wider transition-colors outline-none cursor-pointer ${
                  active ? "bg-brand-primary text-black" : "text-white/50 hover:text-white hover:bg-white/5"
                }`}
              >
                {t.label}
                <span className={`block font-mono text-[9px] mt-0.5 ${active ? "text-black/60" : "text-white/20"}`}>
                  {t.lufs} LUFS
                </span>
              </button>
            );
          })}
        </div>

        {/* Medidor en vivo */}
        <div className="mt-5">
          <div className="relative h-2 bg-white/10 overflow-hidden">
            <div
              className="absolute inset-y-0 left-0 bg-white/70 transition-[width] duration-200"
              style={{ width: `${showLive && status.momentaryLufs !== null ? meterPct(status.momentaryLufs) : 0}%` }}
            />
          </div>
          <div className="relative h-4">
            <div
              className="absolute top-0 w-px h-2 bg-brand-primary"
              style={{ left: `${meterPct(n.targetLufs)}%` }}
            />
            <span
              className="absolute top-2 -translate-x-1/2 text-[8px] font-bold uppercase tracking-widest text-brand-primary/70 whitespace-nowrap"
              style={{ left: `${meterPct(n.targetLufs)}%` }}
            >
              objetivo
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 mt-4 border border-white/10 divide-x divide-white/10 bg-white/[0.025]">
          <Stat label="Sonoridad" value={showLive && status.lufs !== null ? `${status.lufs.toFixed(1)} LUFS` : "—"} />
          <Stat label="Ajuste" value={showLive && status.source !== "waiting" ? `${fmtDb(status.gainDb)} dB` : "—"} />
          <Stat
            label="Limitador"
            value={showLive && status.limiterReductionDb < -0.3 ? `${status.limiterReductionDb.toFixed(1)} dB` : "inactivo"}
          />
        </div>

        <p className="mt-4 text-[10px] font-bold uppercase tracking-wider text-white/30 min-h-[14px]">
          {showLive ? sourceLabel(status) : ""}
        </p>

        <button
          onClick={onClearLoudnessCache}
          className="mt-3 text-[9px] font-bold uppercase tracking-widest text-white/20 hover:text-white/60 transition-colors outline-none"
        >
          Olvidar análisis guardados
        </button>
      </div>
    </section>
  );
};

const Stat: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="text-center p-3">
    <p className="text-sm font-bold font-mono text-white tabular-nums">{value}</p>
    <p className="text-[8px] font-bold uppercase text-white/30 tracking-widest mt-1">{label}</p>
  </div>
);

// ---------------------------------------------------------------------------

export const AudioSettingsOverlay: React.FC<Props> = ({
  onClose, settings, onChange, subscribeStatus, getStatus, onClearLoudnessCache,
}) => {
  const eq = settings.eq;
  const setEq = (patch: Partial<AudioSettings["eq"]>) => onChange({ ...settings, eq: { ...eq, ...patch } });

  const matchPreset = (bands: number[]) =>
    EQ_PRESETS.find((p) => p.bands.every((v, i) => v === bands[i]))?.id ?? CUSTOM_PRESET_ID;

  const setBand = (i: number, v: number) => {
    const bands = eq.bands.slice();
    bands[i] = v;
    // Tocar una banda también enciende el EQ: es lo que espera quien lo mueve.
    setEq({ bands, preset: matchPreset(bands), enabled: true });
  };

  const selectPreset = (id: string) => {
    const p = EQ_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setEq({ preset: id, bands: p.bands.slice(), enabled: true });
  };

  const reset = () => setEq({ preset: "flat", bands: new Array(EQ_BAND_COUNT).fill(0), preamp: 0 });

  const autoDb = useMemo(() => (eq.autoPreamp ? autoPreampDb(eq.bands) : 0), [eq.autoPreamp, eq.bands]);
  const totalPreamp = eq.preamp + autoDb;

  return (
    <div
      className="fixed inset-0 z-[250] flex items-center justify-center bg-black/85 backdrop-blur-md p-2.5 sm:p-6 font-sans"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        onClick={(e) => e.stopPropagation()}
        className="bg-[#0A0A0D] border border-white/12 w-full max-w-2xl max-h-[92vh] overflow-y-auto shadow-2xl relative scrollbar-hide"
      >
        <div className="sticky top-0 z-20 bg-[#0A0A0D]/95 backdrop-blur-md border-b border-white/10 px-5 sm:px-6 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-brand-primary text-black flex items-center justify-center shrink-0">
              <SlidersHorizontal size={18} />
            </div>
            <h2 className="text-2xl md:text-3xl font-bold uppercase tracking-tighter text-white font-serif italic leading-none">Audio</h2>
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="w-9 h-9 border border-white/15 hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white transition-colors outline-none cursor-pointer">
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-col divide-y divide-white/10">
          <NormalizerSection
            settings={settings}
            onChange={onChange}
            subscribeStatus={subscribeStatus}
            getStatus={getStatus}
            onClearLoudnessCache={onClearLoudnessCache}
          />

          {/* AJUSTES DE REPRODUCCIÓN */}
          <section className="p-5 sm:p-6 bg-transparent">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Activity className="text-brand-primary" size={18} />
                    <div>
                      <p className="text-sm font-bold text-white leading-none">Crossfade</p>
                      <p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">Transición suave entre pistas</p>
                    </div>
                  </div>
                  <Toggle
                    on={settings.crossfade.enabled}
                    onClick={() => onChange({ ...settings, crossfade: { ...settings.crossfade, enabled: !settings.crossfade.enabled } })}
                    label="Crossfade"
                  />
                </div>

                {settings.crossfade.enabled && (
                  <div className="pt-1 pb-2 pl-7">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-white/40">Duración</span>
                      <span className="text-[11px] font-mono font-bold text-brand-primary tabular-nums">
                        {settings.crossfade.duration} s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={12}
                      step={1}
                      value={settings.crossfade.duration}
                      onChange={(e) =>
                        onChange({
                          ...settings,
                          crossfade: {
                            ...settings.crossfade,
                            duration: parseInt(e.target.value, 10) || 5,
                          },
                        })
                      }
                      aria-label="Duración del crossfade"
                      className="w-full mt-2 accent-brand-primary cursor-pointer"
                      style={{ accentColor: "var(--color-brand-primary, #F27D26)" }}
                    />
                    <div className="flex justify-between text-[9px] font-mono text-white/25 mt-1">
                      <span>1s</span>
                      <span>6s</span>
                      <span>12s</span>
                    </div>
                  </div>
                )}
              </div>

              {/* GAPLESS PLAYBACK */}
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <Zap className="text-brand-primary" size={18} />
                  <div>
                    <p className="text-sm font-bold text-white leading-none">Reproducción sin pausas</p>
                    <p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">0 ms · Sin silencios entre pistas continuas</p>
                  </div>
                </div>
                <Toggle
                  on={settings.gapless?.enabled ?? true}
                  onClick={() => onChange({
                    ...settings,
                    gapless: { enabled: !(settings.gapless?.enabled ?? true) }
                  })}
                  label="Reproducción sin pausas"
                />
              </div>



              {/* AUTOPLAY / RADIO INFINITA */}
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <Radio className="text-brand-primary" size={18} />
                  <div>
                    <p className="text-sm font-bold text-white leading-none">Autoplay / Radio Infinita</p>
                    <p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">Canciones similares sin parar al terminar la cola</p>
                  </div>
                </div>
                <Toggle
                  on={settings.autoplay?.enabled ?? true}
                  onClick={() => onChange({
                    ...settings,
                    autoplay: { enabled: !(settings.autoplay?.enabled ?? true) }
                  })}
                  label="Autoplay"
                />
              </div>
            </div>
          </section>


          {/* CALIDAD DE STREAMING Y MODO AHORRO DE DATOS */}
          <section className="p-5 sm:p-6 bg-transparent">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div className="flex items-center gap-3">
                <Wifi className="text-brand-primary" size={18} />
                <div>
                  <p className="text-sm font-bold text-white leading-none">Calidad de Streaming y Ahorro de Datos</p>
                  <p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">
                    Adapta el consumo de red en datos móviles o conexiones lentas
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 text-[9px] font-mono font-bold uppercase bg-brand-primary/15 text-brand-primary border border-brand-primary/35 shrink-0">
                {settings.streamingQuality === "low"
                  ? "128 kbps · Ahorro"
                  : settings.streamingQuality === "high"
                    ? "320 kbps · Alta"
                    : settings.streamingQuality === "auto"
                      ? "Automático"
                      : "FLAC / Original"}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {[
                {
                  id: "original" as const,
                  title: "Original (Hi-Res / FLAC)",
                  badge: "Sin pérdida",
                  desc: "Máxima fidelidad de estudio sin compresión adicional.",
                },
                {
                  id: "high" as const,
                  title: "Alta Calidad (320 kbps)",
                  badge: "320 kbps",
                  desc: "Transcodificación transparente con carga rápida y menor uso de datos.",
                },
                {
                  id: "low" as const,
                  title: "Ahorro de Datos (128 kbps)",
                  badge: "-85% datos",
                  desc: "Ideal para datos móviles o cobertura débil. Evita cortes de reproducción.",
                },
                {
                  id: "auto" as const,
                  title: "Automático Inteligente",
                  badge: "Auto Red",
                  desc: "Original en Wi-Fi y ahorro de datos (128 kbps) en red móvil.",
                },
              ].map((opt) => {
                const currentQ = settings.streamingQuality || "original";
                const active = currentQ === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      hapticSelection();
                      onChange({
                        ...settings,
                        streamingQuality: opt.id,
                      });
                    }}
                    className={`p-3.5 border text-left transition-colors cursor-pointer flex flex-col justify-between gap-1.5 ${
                      active
                        ? "bg-brand-primary/12 border-brand-primary border-l-2 text-white"
                        : "bg-white/[0.025] border-white/10 text-white/60 hover:text-white hover:bg-white/[0.05] hover:border-white/20"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-white">{opt.title}</span>
                      <span
                        className={`text-[9px] font-mono font-bold px-1.5 py-0.5 shrink-0 ${
                          active ? "bg-brand-primary text-black font-black" : "bg-white/10 text-white/60"
                        }`}
                      >
                        {opt.badge}
                      </span>
                    </div>
                    <p className="text-[10px] text-white/40 leading-relaxed">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* MODO Y VELOCIDAD DE REPRODUCCIÓN (NIGHTCORE / SLOWED & REVERB) */}
          <section className="p-5 sm:p-6 bg-transparent">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div className="flex items-center gap-3">
                <Gauge className="text-brand-primary" size={18} />
                <div>
                  <p className="text-sm font-bold text-white leading-none">Velocidad y Efectos Especiales</p>
                  <p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">
                    Nightcore · Slowed & Reverb · Speed Up
                  </p>
                </div>
              </div>
              {(settings.playbackRate?.rate !== 1.0 || (settings.playbackRate?.reverbWet ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    hapticImpact('light');
                    onChange({
                      ...settings,
                      playbackRate: {
                        rate: 1.0,
                        preservePitch: true,
                        reverbWet: 0.0,
                        preset: "normal"
                      }
                    });
                  }}
                  className="px-2.5 py-1 text-[9px] font-bold uppercase tracking-wider text-brand-primary bg-brand-primary/10 border border-brand-primary/30 hover:bg-brand-primary/20 transition-colors cursor-pointer"
                >
                  Restablecer (1.0x)
                </button>
              )}
            </div>

            {/* Presets rápidos */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-5">
              {PLAYBACK_PRESETS.filter(p => p.id !== 'custom').map((preset) => {
                const isActive = settings.playbackRate?.preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      hapticImpact('medium');
                      onChange({
                        ...settings,
                        playbackRate: {
                          rate: preset.rate,
                          preservePitch: preset.preservePitch,
                          reverbWet: preset.reverbWet,
                          preset: preset.id,
                        }
                      });
                    }}
                    className={`p-3 border text-left transition-colors cursor-pointer flex flex-col justify-between gap-1.5 ${
                      isActive
                        ? "bg-brand-primary/12 border-brand-primary text-white"
                        : "bg-white/[0.025] border-white/10 text-white/60 hover:text-white hover:bg-white/[0.05] hover:border-white/20"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-base">{preset.icon}</span>
                      <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 ${isActive ? 'bg-brand-primary text-black font-black' : 'bg-white/10 text-white/60'}`}>
                        {preset.rate.toFixed(2)}x
                      </span>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-white">{preset.label}</p>
                      <p className="text-[9px] text-white/40 line-clamp-1 mt-0.5">{preset.description}</p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Deslizador de Velocidad */}
            <div className="pt-2 border-t border-white/5">
              <div className="flex items-center justify-between gap-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-white/40">
                  Velocidad de reproducción
                </span>
                <span className="text-xs font-mono font-bold text-brand-primary">
                  {(settings.playbackRate?.rate ?? 1.0).toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.05}
                value={settings.playbackRate?.rate ?? 1.0}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 1.0;
                  onChange({
                    ...settings,
                    playbackRate: {
                      ...(settings.playbackRate ?? { preservePitch: true, reverbWet: 0.0 }),
                      rate: val,
                      preset: "custom"
                    }
                  });
                }}
                className="w-full mt-2 accent-brand-primary cursor-pointer"
                style={{ accentColor: "var(--color-brand-primary, #F27D26)" }}
              />
              <div className="flex justify-between text-[9px] font-mono text-white/25 mt-1">
                <span>0.50x</span>
                <span>0.85x</span>
                <span className="text-white/50 font-bold">1.00x</span>
                <span>1.25x</span>
                <span>2.00x</span>
              </div>
            </div>

            {/* Toggle de Preservar Tono (Pitch Lock) */}
            <div className="flex items-center justify-between gap-4 mt-5 pt-4 border-t border-white/5">
              <div>
                <p className="text-sm font-bold text-white leading-none">Preservar Tono Original (Pitch Lock)</p>
                <p className="text-[9px] text-white/30 mt-1 max-w-sm">
                  {settings.playbackRate?.preservePitch !== false
                    ? "Activado: Acelera o frena el tempo sin alterar la afinación ni las voces."
                    : "Desactivado: El tono sube o baja naturalmente con la velocidad (efecto Nightcore o Slowed clásico)."}
                </p>
              </div>
              <Toggle
                on={settings.playbackRate?.preservePitch !== false}
                onClick={() => {
                  hapticImpact('light');
                  onChange({
                    ...settings,
                    playbackRate: {
                      ...(settings.playbackRate ?? { rate: 1.0, reverbWet: 0.0 }),
                      preservePitch: !(settings.playbackRate?.preservePitch !== false),
                      preset: "custom"
                    }
                  });
                }}
                label="Preservar tono vocal"
              />
            </div>

            {/* Deslizador de Reverberación Espacial */}
            <div className="mt-5 pt-4 border-t border-white/5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-white/40">
                    Reverberación de Sala (Spatial Reverb)
                  </span>
                  <p className="text-[9px] text-white/30 mt-0.5">
                    Añade un espacio inmersivo y aire etéreo a las canciones.
                  </p>
                </div>
                <span className="text-xs font-mono font-bold text-brand-primary">
                  {Math.round((settings.playbackRate?.reverbWet ?? 0) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.playbackRate?.reverbWet ?? 0}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 0;
                  onChange({
                    ...settings,
                    playbackRate: {
                      ...(settings.playbackRate ?? { rate: 1.0, preservePitch: true }),
                      reverbWet: val,
                      preset: "custom"
                    }
                  });
                }}
                className="w-full mt-2 accent-brand-primary cursor-pointer"
                style={{ accentColor: "var(--color-brand-primary, #F27D26)" }}
              />
              <div className="flex justify-between text-[9px] font-mono text-white/25 mt-1">
                <span>0% (Seco)</span>
                <span>35% (Slowed)</span>
                <span>70% (Inmersivo)</span>
                <span>100% (Catedral)</span>
              </div>
            </div>
          </section>

          {/* ECUALIZADOR */}

          <section className="p-5 sm:p-6 bg-transparent">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <SlidersHorizontal className="text-brand-primary" size={18} />
                <div>
                  <p className="text-sm font-bold text-white leading-none">Ecualizador</p>
                  <p className="text-[9px] font-bold uppercase text-white/20 tracking-wider mt-1">Ecualizador gráfico de 10 bandas</p>
                </div>
              </div>
              <Toggle on={eq.enabled} onClick={() => setEq({ enabled: !eq.enabled })} label="Ecualizador" />
            </div>

            <div className="mt-5 flex flex-wrap gap-1.5">
              {EQ_PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => selectPreset(p.id)}
                  className={`px-3 py-1.5 border text-[10px] font-bold uppercase tracking-wider transition-colors outline-none cursor-pointer ${
                    eq.preset === p.id && eq.enabled
                      ? "bg-brand-primary border-brand-primary text-black"
                      : eq.preset === p.id
                      ? "bg-white/15 border-white/30 text-white"
                      : "bg-white/[0.025] border-white/10 text-white/50 hover:text-white hover:border-white/25"
                  }`}
                >
                  {p.label}
                </button>
              ))}
              {eq.preset === CUSTOM_PRESET_ID && (
                <span className="px-3 py-1.5 border border-white/30 text-[10px] font-bold uppercase tracking-wider bg-white/15 text-white">
                  Personalizado
                </span>
              )}
            </div>

            <div className={`mt-6 transition-opacity ${eq.enabled ? "" : "opacity-50"}`}>
              <EqCurve bands={eq.bands} active={eq.enabled} />
              <div className="flex gap-1 mt-3">
                {eq.bands.map((v, i) => (
                  <BandSlider key={i} label={EQ_LABELS[i]} value={v} disabled={false} onChange={(nv) => setBand(i, nv)} />
                ))}
              </div>
              <p className="mt-2 text-center text-[9px] font-bold uppercase tracking-widest text-white/15">
                Doble clic en una banda para restablecerla
              </p>
            </div>

            <div className="mt-6 pt-5 border-t border-white/5">
              <div className="flex items-center justify-between gap-4">
                <p className="text-[10px] font-bold uppercase tracking-wider text-white/40">Preamplificador</p>
                <span className="text-[11px] font-mono font-bold text-white/60 tabular-nums">
                  {fmtDb(eq.preamp)} dB
                  {eq.autoPreamp && Math.abs(autoDb) >= 0.05 && (
                    <span className="text-white/25"> {fmtDb(autoDb)} auto = {fmtDb(totalPreamp)}</span>
                  )}
                </span>
              </div>
              <input
                type="range" min={-12} max={12} step={0.5} value={eq.preamp}
                onChange={(e) => setEq({ preamp: parseFloat(e.target.value) })}
                onDoubleClick={() => setEq({ preamp: 0 })}
                aria-label="Preamplificador"
                className="w-full mt-3 accent-brand-primary cursor-pointer"
                style={{ accentColor: "var(--color-brand-primary, #F27D26)" }}
              />

              <div className="flex items-center justify-between gap-4 mt-4">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-white/40">Mantener volumen constante</p>
                  <p className="text-[9px] text-white/20 mt-0.5">Reduce el nivel al subir bandas para evitar que un mayor volumen engañe al oído.</p>
                </div>
                <Toggle on={eq.autoPreamp} onClick={() => setEq({ autoPreamp: !eq.autoPreamp })} label="Mantener volumen constante" />
              </div>

              <button
                onClick={reset}
                className="mt-5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-white/30 hover:text-white transition-colors outline-none"
              >
                <RotateCcw size={12} /> Restablecer ecualizador
              </button>
            </div>
          </section>
        </div>
      </motion.div>
    </div>
  );
};
