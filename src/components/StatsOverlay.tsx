import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  X,
  BarChart3,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flame,
  Disc3,
  Mic2,
  Music2,
  Loader2,
  Headphones,
} from 'lucide-react';
import { DEFAULT_COVER, resolveApiUrl } from '../utils/api';

type StatsRange = '7d' | '30d' | 'year' | 'all';
type RankingTab = 'artists' | 'tracks' | 'albums';

interface StatTrack {
  trackId: string | null;
  title: string;
  artist: string;
  album: string | null;
  minutes: number;
  plays: number;
  coverUrl?: string | null;
  lastPlayedAt?: string;
}

interface StatArtist {
  artist: string;
  minutes: number;
  plays: number;
  imageUrl?: string | null;
}

interface StatAlbum {
  album: string;
  artist: string;
  minutes: number;
  plays: number;
  coverUrl?: string | null;
}

interface OverviewData {
  range: StatsRange;
  totalMinutes: number;
  totalPlays: number;
  distinctTracks: number;
  distinctArtists: number;
  distinctAlbums: number;
  activeDays: number;
  currentStreakDays: number;
  longestStreakDays: number;
  hourlyDistribution: number[];
  topArtists: StatArtist[];
  topTracks: StatTrack[];
  topAlbums: StatAlbum[];
}

interface CalendarDaySummary {
  minutes: number;
  plays: number;
  tracksCount: number;
}

interface DayDetailData {
  date: string;
  totalMinutes: number;
  totalPlays: number;
  distinctTracks: number;
  tracks: StatTrack[];
}

interface StatsOverlayProps {
  onClose: () => void;
  apiBase: string;
  token: string | null;
}

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];
const WEEKDAYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

const formatMonthKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

const formatDateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const formatNum = (n: number) => new Intl.NumberFormat('es-ES').format(Math.max(0, Math.round(n)));

export const StatsOverlay: React.FC<StatsOverlayProps> = ({ onClose, apiBase, token }) => {
  const today = useMemo(() => new Date(), []);
  const [range, setRange] = useState<StatsRange>('30d');
  const [rankingTab, setRankingTab] = useState<RankingTab>('artists');
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);

  const [calMonth, setCalMonth] = useState<Date>(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [calendarDays, setCalendarDays] = useState<Record<string, CalendarDaySummary>>({});
  const [loadingCalendar, setLoadingCalendar] = useState(false);

  const [selectedDate, setSelectedDate] = useState<string>(() => formatDateKey(today));
  const [dayDetail, setDayDetail] = useState<DayDetailData | null>(null);
  const [loadingDay, setLoadingDay] = useState(false);

  const authHeaders = useMemo(() => {
    const activeToken = token || localStorage.getItem('aura_token');
    return activeToken ? { Authorization: `Bearer ${activeToken}` } : {};
  }, [token]);

  // Cargar resumen general
  useEffect(() => {
    let cancelled = false;
    setLoadingOverview(true);
    fetch(`${apiBase}/api/stats/overview?range=${range}`, { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json) setOverview(json);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingOverview(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, apiBase, authHeaders]);

  // Cargar calendario del mes visible
  useEffect(() => {
    let cancelled = false;
    setLoadingCalendar(true);
    const monthKey = formatMonthKey(calMonth);
    fetch(`${apiBase}/api/stats/calendar?month=${monthKey}`, { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.days) setCalendarDays(json.days);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingCalendar(false);
      });
    return () => {
      cancelled = true;
    };
  }, [calMonth, apiBase, authHeaders]);

  // Cargar detalle del día seleccionado
  useEffect(() => {
    if (!selectedDate) return;
    let cancelled = false;
    setLoadingDay(true);
    fetch(`${apiBase}/api/stats/day?date=${selectedDate}`, { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled) setDayDetail(json);
      })
      .catch(() => {
        if (!cancelled) setDayDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingDay(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDate, apiBase, authHeaders]);

  const calendarCells = useMemo(() => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    // Lunes = 0 ... Domingo = 6
    const startOffset = (firstDay.getDay() + 6) % 7;

    const cells: Array<{ key: string; day: number | null; dateStr?: string }> = [];
    for (let i = 0; i < startOffset; i++) {
      cells.push({ key: `pad-${i}`, day: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ key: dateStr, day: d, dateStr });
    }
    return cells;
  }, [calMonth]);

  const maxDayMinutes = useMemo(() => {
    let max = 1;
    for (const v of Object.values(calendarDays)) {
      if (v.minutes > max) max = v.minutes;
    }
    return max;
  }, [calendarDays]);

  const maxHourMinutes = useMemo(() => {
    if (!overview?.hourlyDistribution) return 1;
    return Math.max(1, ...overview.hourlyDistribution);
  }, [overview?.hourlyDistribution]);

  const shiftMonth = (delta: number) => {
    setCalMonth((prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1));
  };

  const todayKey = formatDateKey(today);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[410] bg-black/85 backdrop-blur-md flex items-center justify-center p-2.5 sm:p-6"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 14 }}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-4xl max-h-[92vh] overflow-y-auto bg-[#0A0A0D] border border-white/12 text-white shadow-2xl scrollbar-hide"
      >
        {/* Barra superior editorial */}
        <div className="sticky top-0 z-20 bg-[#0A0A0D]/95 backdrop-blur-md border-b border-white/10 px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-brand-primary text-black flex items-center justify-center shrink-0">
              <BarChart3 size={18} />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black uppercase tracking-tight leading-none">
                Estadísticas de Escucha
              </h2>
              <p className="text-[11px] text-white/45 mt-1">
                Solo tiempo real sin pausa · Escuchas válidas al superar el 30% sin saltos
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex border border-white/15 bg-white/[0.03]">
              {(
                [
                  { id: '7d', label: '7D' },
                  { id: '30d', label: '30D' },
                  { id: 'year', label: 'Año' },
                  { id: 'all', label: 'Todo' },
                ] as { id: StatsRange; label: string }[]
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setRange(r.id)}
                  className={`px-2.5 sm:px-3 py-1.5 text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer ${
                    range === r.id
                      ? 'bg-brand-primary text-black'
                      : 'text-white/55 hover:text-white hover:bg-white/5'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 border border-white/15 hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white transition-colors cursor-pointer"
              aria-label="Cerrar estadísticas"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-6 space-y-6">
          {/* 1. MÉTRICAS CLAVE */}
          {loadingOverview && !overview ? (
            <div className="py-12 flex items-center justify-center gap-2 text-white/40 text-xs">
              <Loader2 size={18} className="animate-spin text-brand-primary" />
              <span>Calculando estadísticas…</span>
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="bg-white/[0.03] border border-white/10 p-4">
                <div className="flex items-center justify-between text-white/45 mb-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider">Minutos reales</span>
                  <Clock size={14} className="text-brand-primary" />
                </div>
                <p className="text-2xl sm:text-3xl font-black tabular-nums">
                  {formatNum(overview?.totalMinutes || 0)}
                </p>
                <p className="text-[10px] text-white/40 mt-1">
                  {((overview?.totalMinutes || 0) / 60).toFixed(1)} horas escuchadas
                </p>
              </div>

              <div className="bg-white/[0.03] border border-white/10 p-4">
                <div className="flex items-center justify-between text-white/45 mb-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider">Escuchas (≥30%)</span>
                  <Headphones size={14} className="text-brand-primary" />
                </div>
                <p className="text-2xl sm:text-3xl font-black tabular-nums">
                  {formatNum(overview?.totalPlays || 0)}
                </p>
                <p className="text-[10px] text-white/40 mt-1">
                  {formatNum(overview?.distinctTracks || 0)} temas distintos
                </p>
              </div>

              <div className="bg-white/[0.03] border border-white/10 p-4">
                <div className="flex items-center justify-between text-white/45 mb-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider">Racha actual</span>
                  <Flame size={14} className="text-brand-primary" />
                </div>
                <p className="text-2xl sm:text-3xl font-black tabular-nums">
                  {overview?.currentStreakDays || 0}d
                </p>
                <p className="text-[10px] text-white/40 mt-1">
                  Récord: {overview?.longestStreakDays || 0} días seguidos
                </p>
              </div>

              <div className="bg-white/[0.03] border border-white/10 p-4">
                <div className="flex items-center justify-between text-white/45 mb-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider">Variedad</span>
                  <Mic2 size={14} className="text-brand-primary" />
                </div>
                <p className="text-2xl sm:text-3xl font-black tabular-nums">
                  {formatNum(overview?.distinctArtists || 0)}
                </p>
                <p className="text-[10px] text-white/40 mt-1">
                  artistas · {formatNum(overview?.distinctAlbums || 0)} álbumes
                </p>
              </div>
            </div>
          )}

          {/* 2. CALENDARIO INTERACTIVO + DETALLE DEL DÍA */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Calendario mensual */}
            <div className="lg:col-span-7 bg-white/[0.025] border border-white/10 p-4">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <CalendarIcon size={15} className="text-brand-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider">
                    Calendario · {MONTH_NAMES[calMonth.getMonth()]} {calMonth.getFullYear()}
                  </h3>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => shiftMonth(-1)}
                    className="w-7 h-7 border border-white/15 hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white cursor-pointer"
                    aria-label="Mes anterior"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => shiftMonth(1)}
                    disabled={
                      calMonth.getFullYear() === today.getFullYear() &&
                      calMonth.getMonth() === today.getMonth()
                    }
                    className="w-7 h-7 border border-white/15 hover:bg-white/10 flex items-center justify-center text-white/70 hover:text-white disabled:opacity-30 cursor-pointer"
                    aria-label="Mes siguiente"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1.5 mb-1.5">
                {WEEKDAYS.map((wd) => (
                  <div key={wd} className="text-center text-[10px] font-mono text-white/35 py-1">
                    {wd}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-1.5 relative">
                {loadingCalendar && (
                  <div className="absolute inset-0 bg-black/40 flex items-center justify-center z-10">
                    <Loader2 size={18} className="animate-spin text-brand-primary" />
                  </div>
                )}
                {calendarCells.map((cell) => {
                  if (!cell.day || !cell.dateStr) {
                    return <div key={cell.key} className="aspect-square" />;
                  }
                  const stat = calendarDays[cell.dateStr];
                  const mins = stat?.minutes || 0;
                  const intensity = mins > 0 ? Math.max(0.22, Math.min(1, mins / maxDayMinutes)) : 0;
                  const isSelected = selectedDate === cell.dateStr;
                  const isToday = cell.dateStr === todayKey;

                  return (
                    <button
                      key={cell.key}
                      type="button"
                      onClick={() => setSelectedDate(cell.dateStr!)}
                      style={
                        mins > 0
                          ? { backgroundColor: `rgba(242, 125, 38, ${0.15 + intensity * 0.7})` }
                          : undefined
                      }
                      className={`aspect-square flex flex-col items-center justify-center border text-xs transition-all cursor-pointer ${
                        isSelected
                          ? 'border-white ring-1 ring-white text-white font-black'
                          : isToday
                          ? 'border-brand-primary/80 text-white'
                          : mins > 0
                          ? 'border-brand-primary/30 text-white hover:border-white/60'
                          : 'border-white/5 bg-white/[0.02] text-white/40 hover:border-white/20 hover:text-white/70'
                      }`}
                    >
                      <span className="leading-none tabular-nums">{cell.day}</span>
                      {mins > 0 && (
                        <span className="text-[9px] font-mono opacity-85 mt-0.5 leading-none">
                          {mins}m
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Detalle de lo escuchado el día seleccionado */}
            <div className="lg:col-span-5 bg-white/[0.025] border border-white/10 p-4 flex flex-col min-h-[300px]">
              <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-3">
                <div>
                  <span className="text-[10px] font-mono uppercase tracking-wider text-brand-primary block">
                    Actividad del día
                  </span>
                  <h4 className="text-sm font-black tabular-nums">{selectedDate}</h4>
                </div>
                {dayDetail && (
                  <div className="text-right">
                    <span className="text-xs font-black text-white tabular-nums block">
                      {dayDetail.totalMinutes} min
                    </span>
                    <span className="text-[10px] text-white/45 font-mono">
                      {dayDetail.totalPlays} escuchas
                    </span>
                  </div>
                )}
              </div>

              {loadingDay ? (
                <div className="flex-1 flex items-center justify-center text-white/40 gap-2 text-xs">
                  <Loader2 size={16} className="animate-spin text-brand-primary" />
                  <span>Cargando día…</span>
                </div>
              ) : !dayDetail || dayDetail.tracks.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center text-white/35 py-8 gap-2">
                  <Music2 size={22} className="opacity-40" />
                  <p className="text-xs">No registraste escuchas este día.</p>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto max-h-[320px] divide-y divide-white/5 pr-1 scrollbar-hide">
                  {dayDetail.tracks.map((t, idx) => (
                    <div key={`${t.trackId}-${t.title}-${idx}`} className="py-2.5 flex items-center gap-3">
                      <img
                        src={resolveApiUrl(t.coverUrl) || DEFAULT_COVER}
                        alt={t.title}
                        className="w-10 h-10 object-cover border border-white/10 shrink-0 bg-white/5"
                        onError={(e) => {
                          e.currentTarget.src = DEFAULT_COVER;
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-white truncate">{t.title}</p>
                        <p className="text-[10px] text-white/45 truncate">{t.artist}</p>
                      </div>
                      <div className="text-right shrink-0 font-mono">
                        <span className="text-[11px] font-bold text-brand-primary block">
                          {t.minutes}m
                        </span>
                        <span className="text-[9px] text-white/40">{t.plays}x</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 3. DISTRIBUCIÓN POR HORAS DEL DÍA */}
          {overview && (
            <div className="bg-white/[0.025] border border-white/10 p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-black uppercase tracking-wider">
                  Tus horas de música (00h – 23h)
                </h3>
                <span className="text-[10px] font-mono text-white/40">minutos por franja</span>
              </div>
              <div className="h-24 flex items-end gap-1">
                {overview.hourlyDistribution.map((mins, hour) => {
                  const pct = mins > 0 ? Math.max(8, Math.round((mins / maxHourMinutes) * 100)) : 3;
                  return (
                    <div
                      key={hour}
                      className="flex-1 h-full flex flex-col items-center justify-end group"
                      title={`${String(hour).padStart(2, '0')}:00 — ${mins} min`}
                    >
                      <div
                        style={{ height: `${pct}%` }}
                        className={`w-full transition-all ${
                          mins > 0
                            ? 'bg-brand-primary/80 group-hover:bg-brand-primary'
                            : 'bg-white/10'
                        }`}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-between text-[9px] font-mono text-white/35 mt-1.5">
                <span>00h</span>
                <span>06h</span>
                <span>12h</span>
                <span>18h</span>
                <span>23h</span>
              </div>
            </div>
          )}

          {/* 4. RANKINGS TOP 10 (ARTISTAS / CANCIONES / ÁLBUMES) */}
          {overview && (
            <div className="bg-white/[0.025] border border-white/10 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3 mb-3">
                <h3 className="text-xs font-black uppercase tracking-wider flex items-center gap-2">
                  <Disc3 size={14} className="text-brand-primary" />
                  <span>Rankings del periodo</span>
                </h3>
                <div className="flex border border-white/15">
                  {(
                    [
                      { id: 'artists', label: 'Top Artistas' },
                      { id: 'tracks', label: 'Top Canciones' },
                      { id: 'albums', label: 'Top Álbumes' },
                    ] as { id: RankingTab; label: string }[]
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRankingTab(t.id)}
                      className={`px-3 py-1 text-[10px] font-black uppercase tracking-wider transition-colors cursor-pointer ${
                        rankingTab === t.id
                          ? 'bg-white text-black'
                          : 'text-white/50 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {(() => {
                const items =
                  rankingTab === 'artists'
                    ? overview.topArtists.map((a) => ({
                        key: a.artist,
                        title: a.artist,
                        sub: `${a.plays} escuchas válidas`,
                        minutes: a.minutes,
                        img: a.imageUrl,
                      }))
                    : rankingTab === 'tracks'
                    ? overview.topTracks.map((t, i) => ({
                        key: `${t.trackId}-${t.title}-${i}`,
                        title: t.title,
                        sub: `${t.artist} · ${t.plays}x`,
                        minutes: t.minutes,
                        img: t.coverUrl,
                      }))
                    : overview.topAlbums.map((alb) => ({
                        key: alb.album,
                        title: alb.album,
                        sub: `${alb.artist} · ${alb.plays}x`,
                        minutes: alb.minutes,
                        img: alb.coverUrl,
                      }));

                if (items.length === 0) {
                  return (
                    <p className="text-center text-xs text-white/35 py-8">
                      Aún no hay suficientes escuchas en este periodo.
                    </p>
                  );
                }

                const maxMin = Math.max(1, items[0].minutes);

                return (
                  <div className="divide-y divide-white/5">
                    {items.map((it, idx) => (
                      <div key={it.key} className="py-2.5 flex items-center gap-3">
                        <span
                          className={`w-6 text-xs font-mono font-black shrink-0 ${
                            idx === 0 ? 'text-brand-primary' : 'text-white/35'
                          }`}
                        >
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <img
                          src={resolveApiUrl(it.img) || DEFAULT_COVER}
                          alt={it.title}
                          className="w-10 h-10 object-cover border border-white/10 shrink-0 bg-white/5"
                          onError={(e) => {
                            e.currentTarget.src = DEFAULT_COVER;
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <p className="text-xs font-bold text-white truncate">{it.title}</p>
                            <span className="text-[11px] font-mono font-bold text-white/75 shrink-0">
                              {formatNum(it.minutes)} min
                            </span>
                          </div>
                          <p className="text-[10px] text-white/45 truncate mb-1">{it.sub}</p>
                          <div className="w-full h-1 bg-white/10 overflow-hidden">
                            <div
                              style={{ width: `${Math.max(4, Math.round((it.minutes / maxMin) * 100))}%` }}
                              className="h-full bg-brand-primary"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
};
