import { DEFAULT_COVER, resolveApiUrl } from './api';

export interface WrappedTrackStat {
  trackId: string | null;
  title: string;
  artist: string;
  album: string | null;
  totalMs: number;
  plays: number;
  coverUrl?: string | null;
}

export interface WrappedArtistStat {
  artist: string;
  totalMs: number;
  plays: number;
  imageUrl?: string | null;
}

export interface WrappedAlbumStat {
  album: string;
  artist: string;
  totalMs: number;
  plays: number;
  coverUrl?: string | null;
}

export interface WrappedSeasonInfo {
  currentYear: number;
  activeWrappedYear: number;
  isUnlocked: boolean;
  unlockMonth: number;
  unlockDay: number;
  daysUntilUnlock: number;
}

export interface WrappedData {
  range: string;
  year: number;
  username?: string;
  userAvatarUrl?: string | null;
  totalMinutes: number;
  distinctTracks: number;
  distinctArtists?: number;
  topGenre?: string | null;
  topTracks: WrappedTrackStat[];
  topArtists: WrappedArtistStat[];
  topAlbums: WrappedAlbumStat[];
  wrappedSeason?: WrappedSeasonInfo;
}

export type WrappedSlideId = 'summary' | 'artists' | 'tracks' | 'albums';

const W = 1080;
const H = 1920;

// Cached subtle film-grain pattern (generated once, reused across slides)
let cachedGrainCanvas: HTMLCanvasElement | null = null;
function getGrainCanvas(): HTMLCanvasElement {
  if (cachedGrainCanvas) return cachedGrainCanvas;
  const c = document.createElement('canvas');
  c.width = 180;
  c.height = 180;
  const ctx = c.getContext('2d')!;
  const imgData = ctx.createImageData(180, 180);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.random() > 0.5 ? 255 : 0;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = Math.floor(Math.random() * 14);
  }
  ctx.putImageData(imgData, 0, 0);
  cachedGrainCanvas = c;
  return c;
}

function applyPaperGrain(ctx: CanvasRenderingContext2D, alpha = 0.55) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const pat = ctx.createPattern(getGrainCanvas(), 'repeat');
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

function loadImage(url?: string | null): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const resolved = url ? resolveApiUrl(url) : null;
    if (!resolved) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = resolved;
  });
}

async function loadImageWithFallback(url?: string | null): Promise<HTMLImageElement | null> {
  const primary = await loadImage(url);
  if (primary) return primary;
  return loadImage(DEFAULT_COVER);
}

function drawSharpPhoto(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  options?: { borderColor?: string; borderWidth?: number; offsetShadowColor?: string; shadowOffset?: number }
) {
  const shadowOff = options?.shadowOffset ?? 0;
  if (options?.offsetShadowColor && shadowOff > 0) {
    ctx.save();
    ctx.fillStyle = options.offsetShadowColor;
    ctx.fillRect(x + shadowOff, y + shadowOff, w, h);
    ctx.restore();
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  if (img) {
    const imgRatio = img.width / img.height;
    const boxRatio = w / h;
    let sx = 0, sy = 0, sw = img.width, sh = img.height;
    if (imgRatio > boxRatio) {
      sw = img.height * boxRatio;
      sx = (img.width - sw) / 2;
    } else {
      sh = img.width / boxRatio;
      sy = (img.height - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  } else {
    ctx.fillStyle = '#1C1C22';
    ctx.fillRect(x, y, w, h);
  }
  ctx.restore();

  if (options?.borderColor) {
    ctx.save();
    ctx.strokeStyle = options.borderColor;
    ctx.lineWidth = options.borderWidth ?? 3;
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (!text) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 0 && ctx.measureText(out + '…').width > maxWidth) {
    out = out.slice(0, -1);
  }
  return out + '…';
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat('es-ES').format(Math.max(0, Math.round(n)));
}

function drawTagBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  bgColor: string,
  textColor: string,
  fontSize = 20
): number {
  ctx.save();
  ctx.font = `900 ${fontSize}px "Arial Black", "Impact", sans-serif`;
  const tw = ctx.measureText(text).width;
  const padX = 18;
  const h = fontSize + 18;
  const w = tw + padX * 2;
  ctx.fillStyle = bgColor;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, y + h / 2 + 1);
  ctx.restore();
  return w;
}

function drawEditorialHeader(
  ctx: CanvasRenderingContext2D,
  year: number,
  sectionLabel: string,
  username: string | undefined,
  theme: { fg: string; muted: string; accent: string; rule: string }
) {
  ctx.save();
  // Top structural line
  ctx.fillStyle = theme.accent;
  ctx.fillRect(64, 68, W - 128, 6);

  // Left: AURA.
  ctx.font = '900 44px sans-serif';
  ctx.fillStyle = theme.fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('AURA', 64, 92);
  const auraW = ctx.measureText('AURA').width;
  ctx.fillStyle = theme.accent;
  ctx.fillText('.', 64 + auraW + 2, 92);

  // Right: Straight editorial stamp (no rounded pill)
  ctx.font = '900 26px monospace';
  ctx.fillStyle = theme.fg;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(`WRAPPED // ${year}`, W - 64, 96);

  ctx.font = '700 20px monospace';
  ctx.fillStyle = theme.muted;
  const userTag = username ? `@${username.toUpperCase()}` : 'ANNUAL EDITION';
  ctx.fillText(truncateText(ctx, `${sectionLabel.toUpperCase()}  ·  ${userTag}`, W - 360), W - 64, 130);

  // Bottom hairline
  ctx.fillStyle = theme.rule;
  ctx.fillRect(64, 166, W - 128, 2);
  ctx.restore();
}

function drawEditorialFooter(
  ctx: CanvasRenderingContext2D,
  theme: { fg: string; muted: string; accent: string; rule: string }
) {
  ctx.save();
  ctx.fillStyle = theme.rule;
  ctx.fillRect(64, 1812, W - 128, 2);

  ctx.font = '900 26px sans-serif';
  ctx.fillStyle = theme.fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('AURA', 64, 1858);
  const aw = ctx.measureText('AURA').width;
  ctx.fillStyle = theme.accent;
  ctx.fillText('.', 64 + aw + 1, 1858);

  // Graphic barcode-like equalizer bars in center-left
  const bars = [10, 22, 14, 28, 18, 24, 12];
  for (let i = 0; i < bars.length; i++) {
    ctx.fillStyle = i === 3 ? theme.accent : theme.muted;
    ctx.fillRect(190 + i * 10, 1858 - bars[i] / 2, 4, bars[i]);
  }

  ctx.font = '600 22px monospace';
  ctx.fillStyle = theme.muted;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('aura.basildo.me', W - 64, 1858);
  ctx.restore();
}

// =========================================================================
// SLIDE 1: RESUMEN PRINCIPAL — Estilo Póster Suizo / Risograph Alto Contraste
// Paleta: Negro tinta + Naranja Eléctrico #FF5C1A + Crema #F6F1E7 + Lima #D9FF00
// =========================================================================
async function renderSummarySlide(ctx: CanvasRenderingContext2D, data: WrappedData) {
  const topArtist = data.topArtists[0] || null;
  const topTrack = data.topTracks[0] || null;
  const topAlbum = data.topAlbums[0] || null;

  const [artistImg, trackImg, albumImg] = await Promise.all([
    loadImageWithFallback(topArtist?.imageUrl || topTrack?.coverUrl),
    loadImageWithFallback(topTrack?.coverUrl),
    loadImageWithFallback(topAlbum?.coverUrl || topTrack?.coverUrl),
  ]);

  // 1. Fondo geométrico con bloques de color, rejilla fina y ondas topográficas
  ctx.fillStyle = '#0B0B0E';
  ctx.fillRect(0, 0, W, H);

  // Bloque diagonal naranja vibrante en la esquina superior derecha
  ctx.save();
  ctx.fillStyle = '#FF5C1A';
  ctx.beginPath();
  ctx.moveTo(W * 0.42, 0);
  ctx.lineTo(W, 0);
  ctx.lineTo(W, 690);
  ctx.lineTo(W * 0.68, 520);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Ondas concéntricas geométricas detrás del héroe
  ctx.save();
  ctx.strokeStyle = 'rgba(246, 241, 231, 0.08)';
  ctx.lineWidth = 2;
  for (let r = 180; r <= 780; r += 60) {
    ctx.beginPath();
    ctx.arc(240, 560, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  // Rejilla suiza sutil de fondo
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
  ctx.lineWidth = 1;
  for (let gx = 64; gx <= W - 64; gx += 72) {
    ctx.beginPath();
    ctx.moveTo(gx, 168);
    ctx.lineTo(gx, 1810);
    ctx.stroke();
  }
  for (let gy = 200; gy <= 1780; gy += 72) {
    ctx.beginPath();
    ctx.moveTo(64, gy);
    ctx.lineTo(W - 64, gy);
    ctx.stroke();
  }
  ctx.restore();

  // Texto vertical gigante de fondo en margen derecho
  ctx.save();
  ctx.translate(W - 22, 920);
  ctx.rotate(-Math.PI / 2);
  ctx.font = '900 120px sans-serif';
  ctx.strokeStyle = 'rgba(217, 255, 0, 0.14)';
  ctx.lineWidth = 2.5;
  ctx.textAlign = 'center';
  ctx.strokeText(`${data.year}  ·  AURA  ·  ${data.year}`, 0, 0);
  ctx.restore();

  const theme = {
    fg: '#F6F1E7',
    muted: 'rgba(246, 241, 231, 0.62)',
    accent: '#D9FF00',
    rule: 'rgba(246, 241, 231, 0.22)',
  };
  drawEditorialHeader(ctx, data.year, 'Resumen anual', data.username, theme);

  // 2. BLOQUE HERO: ARTISTA TOP #1 (foto cuadrada afilada + sombra sólida lima)
  const heroY = 216;
  const photoSize = 410;
  drawSharpPhoto(ctx, artistImg, 64, heroY, photoSize, photoSize, {
    borderColor: '#F6F1E7',
    borderWidth: 4,
    offsetShadowColor: '#D9FF00',
    shadowOffset: 16,
  });

  // Columna derecha del Artista #1
  const rx = 64 + photoSize + 46;
  const maxRw = W - 64 - rx;
  drawTagBlock(ctx, '#01 ARTISTA', rx, heroY + 12, '#D9FF00', '#0B0B0E', 22);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '900 62px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  // Nombre del artista en hasta 2 líneas si es largo
  const artistName = topArtist?.artist || 'Sin datos';
  const words = artistName.split(' ');
  let line1 = '';
  let line2 = '';
  for (const w of words) {
    const test = line1 ? `${line1} ${w}` : w;
    if (ctx.measureText(test).width <= maxRw) {
      line1 = test;
    } else {
      line2 = line2 ? `${line2} ${w}` : w;
    }
  }
  if (!line1) {
    line1 = truncateText(ctx, artistName, maxRw);
  }
  ctx.fillText(truncateText(ctx, line1, maxRw), rx, heroY + 76);
  let nextTextY = heroY + 150;
  if (line2) {
    ctx.fillText(truncateText(ctx, line2, maxRw), rx, heroY + 144);
    nextTextY = heroY + 220;
  }

  const artistMins = topArtist ? Math.max(1, Math.round(topArtist.totalMs / 60000)) : 0;
  ctx.font = '700 28px monospace';
  ctx.fillStyle = '#F6F1E7';
  ctx.fillText(`${formatNumber(artistMins)} MIN`, rx, nextTextY + 10);

  if (data.topGenre) {
    drawTagBlock(ctx, data.topGenre.toUpperCase(), rx, nextTextY + 62, '#0B0B0E', '#D9FF00', 18);
    ctx.strokeStyle = '#D9FF00';
    ctx.lineWidth = 2;
    ctx.font = '900 18px "Arial Black", sans-serif';
    const gw = ctx.measureText(data.topGenre.toUpperCase()).width + 36;
    ctx.strokeRect(rx, nextTextY + 62, gw, 36);
  }
  ctx.restore();

  // Separador grueso horizontal
  const midRuleY = heroY + photoSize + 58;
  ctx.fillStyle = '#F6F1E7';
  ctx.fillRect(64, midRuleY, W - 128, 4);

  // 3. DOS COLUMNAS EDITORIALES SIN CAJAS REDONDEADAS: CANCIÓN TOP #1 | ÁLBUM TOP #1
  const colY = midRuleY + 34;
  const colW = (W - 128 - 44) / 2;
  const sq = colW;

  // Izquierda: Canción Top #1
  drawTagBlock(ctx, '#01 CANCIÓN', 64, colY, '#FF5C1A', '#0B0B0E', 20);
  drawSharpPhoto(ctx, trackImg, 64, colY + 52, sq, sq, {
    borderColor: 'rgba(246,241,231,0.85)',
    borderWidth: 3,
    offsetShadowColor: '#FF5C1A',
    shadowOffset: 10,
  });

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '900 34px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, topTrack?.title || '—', sq), 64, colY + 52 + sq + 24);
  ctx.font = '600 22px monospace';
  ctx.fillStyle = 'rgba(246, 241, 231, 0.65)';
  ctx.fillText(truncateText(ctx, topTrack?.artist || '', sq), 64, colY + 52 + sq + 68);
  ctx.restore();

  // Línea divisoria vertical central
  ctx.fillStyle = 'rgba(246, 241, 231, 0.25)';
  ctx.fillRect(W / 2 - 1, colY, 2, sq + 150);

  // Derecha: Álbum Top #1
  const col2X = W / 2 + 22;
  drawTagBlock(ctx, '#01 ÁLBUM', col2X, colY, '#F6F1E7', '#0B0B0E', 20);
  drawSharpPhoto(ctx, albumImg, col2X, colY + 52, sq, sq, {
    borderColor: 'rgba(246,241,231,0.85)',
    borderWidth: 3,
    offsetShadowColor: '#D9FF00',
    shadowOffset: 10,
  });

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '900 34px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, topAlbum?.album || topTrack?.album || 'Single', sq), col2X, colY + 52 + sq + 24);
  ctx.font = '600 22px monospace';
  ctx.fillStyle = 'rgba(246, 241, 231, 0.65)';
  ctx.fillText(truncateText(ctx, topAlbum?.artist || topTrack?.artist || '', sq), col2X, colY + 52 + sq + 68);
  ctx.restore();

  // 4. BANDA MONUMENTAL INFERIOR DE MÉTRICAS (Crema editorial con tinta negra)
  const bandY = 1430;
  const bandH = 340;
  ctx.save();
  ctx.fillStyle = '#F6F1E7';
  ctx.fillRect(64, bandY, W - 128, bandH);
  // Borde superior naranja intenso
  ctx.fillStyle = '#FF5C1A';
  ctx.fillRect(64, bandY, W - 128, 12);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '900 22px monospace';
  ctx.fillStyle = '#FF5C1A';
  ctx.fillText('MINUTOS ESCUCHADOS EN ' + data.year, 102, bandY + 42);

  ctx.font = '900 132px sans-serif';
  ctx.fillStyle = '#0B0B0E';
  ctx.fillText(formatNumber(data.totalMinutes), 98, bandY + 76);

  // Separador vertical derecho
  ctx.fillStyle = 'rgba(11, 11, 14, 0.16)';
  ctx.fillRect(620, bandY + 46, 2, bandH - 82);

  ctx.font = '800 19px monospace';
  ctx.fillStyle = 'rgba(11, 11, 14, 0.55)';
  ctx.fillText('TEMAS DISTINTOS', 654, bandY + 52);
  ctx.font = '900 56px sans-serif';
  ctx.fillStyle = '#0B0B0E';
  ctx.fillText(formatNumber(data.distinctTracks), 654, bandY + 80);

  ctx.font = '800 19px monospace';
  ctx.fillStyle = 'rgba(11, 11, 14, 0.55)';
  ctx.fillText('ARTISTAS DISTINTOS', 654, bandY + 186);
  ctx.font = '900 56px sans-serif';
  ctx.fillStyle = '#FF5C1A';
  ctx.fillText(formatNumber(data.distinctArtists ?? data.topArtists.length), 654, bandY + 214);
  ctx.restore();

  drawEditorialFooter(ctx, theme);
  applyPaperGrain(ctx, 0.48);
}

// =========================================================================
// SLIDE 2: TOP 5 ARTISTAS — Rojo Bermellón / Naranja + Negro Tinta + Crema
// =========================================================================
async function renderArtistsSlide(ctx: CanvasRenderingContext2D, data: WrappedData) {
  const list = data.topArtists.slice(0, 5);
  const imgs = await Promise.all(list.map((a) => loadImageWithFallback(a.imageUrl)));

  // Fondo rojo-naranja editorial vibrante
  ctx.fillStyle = '#E63E1C';
  ctx.fillRect(0, 0, W, H);

  // Rayos geométricos concéntricos desde el retrato
  ctx.save();
  ctx.translate(W / 2, 540);
  ctx.fillStyle = 'rgba(11, 11, 14, 0.08)';
  const rays = 24;
  for (let i = 0; i < rays; i += 2) {
    const a1 = (i / rays) * Math.PI * 2;
    const a2 = ((i + 1) / rays) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 1400, a1, a2);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Bloque inferior negro sólido para la lista Top 5 (corte horizontal limpio)
  ctx.fillStyle = '#0B0B0E';
  ctx.fillRect(0, 910, W, H - 910);

  // Cinta diagonal de contraste entre los dos bloques
  ctx.fillStyle = '#F6F1E7';
  ctx.fillRect(0, 902, W, 12);

  // Tipografía gigante en contorno detrás del retrato
  ctx.save();
  ctx.font = '900 185px sans-serif';
  ctx.strokeStyle = 'rgba(246, 241, 231, 0.22)';
  ctx.lineWidth = 3;
  ctx.textAlign = 'center';
  ctx.strokeText('TOP ARTISTS', W / 2, 360);
  ctx.strokeText('TOP ARTISTS', W / 2, 545);
  ctx.restore();

  drawEditorialHeader(ctx, data.year, 'Top Artistas', data.username, {
    fg: '#0B0B0E',
    muted: 'rgba(11, 11, 14, 0.72)',
    accent: '#F6F1E7',
    rule: 'rgba(11, 11, 14, 0.25)',
  });

  // Hero #1
  const heroSize = 460;
  const hx = (W - heroSize) / 2;
  const hy = 216;
  drawSharpPhoto(ctx, imgs[0] || null, hx, hy, heroSize, heroSize, {
    borderColor: '#0B0B0E',
    borderWidth: 6,
    offsetShadowColor: '#0B0B0E',
    shadowOffset: 18,
  });

  drawTagBlock(ctx, 'ARTISTA #01', hx - 16, hy + 24, '#0B0B0E', '#F6F1E7', 22);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = '900 64px sans-serif';
  ctx.fillStyle = '#0B0B0E';
  ctx.fillText(truncateText(ctx, list[0]?.artist || 'Sin datos', W - 128), W / 2, hy + heroSize + 36);

  const m0 = list[0] ? Math.max(1, Math.round(list[0].totalMs / 60000)) : 0;
  ctx.font = '800 26px monospace';
  ctx.fillStyle = '#F6F1E7';
  ctx.fillText(`${formatNumber(m0)} MINUTOS  ·  ${list[0]?.plays || 0} REPRODUCCIONES`, W / 2, hy + heroSize + 114);
  ctx.restore();

  // Lista Top 5 sobre negro tinta con líneas rectas
  ctx.save();
  ctx.font = '900 24px monospace';
  ctx.fillStyle = '#E63E1C';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('RANKING TOP 05 // ARTISTAS', 64, 956);
  ctx.restore();

  const startY = 1020;
  const rowH = 148;
  list.forEach((a, idx) => {
    const ry = startY + idx * rowH;
    const thumb = 104;

    if (idx > 0) {
      ctx.fillStyle = 'rgba(246, 241, 231, 0.14)';
      ctx.fillRect(64, ry - 20, W - 128, 2);
    }

    ctx.save();
    ctx.font = '900 44px monospace';
    ctx.fillStyle = idx === 0 ? '#E63E1C' : 'rgba(246, 241, 231, 0.35)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`0${idx + 1}`, 64, ry + thumb / 2);
    ctx.restore();

    drawSharpPhoto(ctx, imgs[idx] || null, 152, ry, thumb, thumb, {
      borderColor: idx === 0 ? '#E63E1C' : 'rgba(246,241,231,0.35)',
      borderWidth: 2,
    });

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '900 36px sans-serif';
    ctx.fillStyle = '#F6F1E7';
    ctx.fillText(truncateText(ctx, a.artist, 520), 286, ry + 14);

    ctx.font = '700 22px monospace';
    ctx.fillStyle = 'rgba(246, 241, 231, 0.55)';
    ctx.fillText(`${a.plays} REPRODUCCIONES`, 286, ry + 64);

    ctx.font = '900 28px monospace';
    ctx.fillStyle = idx === 0 ? '#E63E1C' : '#F6F1E7';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${formatNumber(Math.max(1, Math.round(a.totalMs / 60000)))}m`, W - 64, ry + thumb / 2);
    ctx.restore();
  });

  drawEditorialFooter(ctx, {
    fg: '#F6F1E7',
    muted: 'rgba(246, 241, 231, 0.55)',
    accent: '#E63E1C',
    rule: 'rgba(246, 241, 231, 0.18)',
  });
  applyPaperGrain(ctx, 0.5);
}

// =========================================================================
// SLIDE 3: TOP 5 CANCIONES — Azul Cobalto Eléctrico #1445FF + Lima #D4FF00
// =========================================================================
async function renderTracksSlide(ctx: CanvasRenderingContext2D, data: WrappedData) {
  const list = data.topTracks.slice(0, 5);
  const imgs = await Promise.all(list.map((t) => loadImageWithFallback(t.coverUrl)));

  // Base azul cobalto vibrante
  ctx.fillStyle = '#123CE8';
  ctx.fillRect(0, 0, W, H);

  // Patrón de franjas diagonales estilo póster electrónico
  ctx.save();
  ctx.strokeStyle = 'rgba(212, 255, 0, 0.14)';
  ctx.lineWidth = 22;
  for (let x = -H; x < W + H; x += 96) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 480, 960);
    ctx.stroke();
  }
  ctx.restore();

  // Panel inferior oscuro de alto contraste
  ctx.fillStyle = '#090B14';
  ctx.fillRect(0, 916, W, H - 916);
  ctx.fillStyle = '#D4FF00';
  ctx.fillRect(0, 908, W, 12);

  drawEditorialHeader(ctx, data.year, 'Canciones en bucle', data.username, {
    fg: '#FFFFFF',
    muted: 'rgba(255, 255, 255, 0.72)',
    accent: '#D4FF00',
    rule: 'rgba(255, 255, 255, 0.28)',
  });

  // Hero Canción #1
  const heroSize = 440;
  const hx = (W - heroSize) / 2;
  const hy = 224;
  drawSharpPhoto(ctx, imgs[0] || null, hx, hy, heroSize, heroSize, {
    borderColor: '#FFFFFF',
    borderWidth: 5,
    offsetShadowColor: '#D4FF00',
    shadowOffset: 18,
  });

  drawTagBlock(ctx, 'EN BUCLE #01', hx - 16, hy + 22, '#D4FF00', '#090B14', 22);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = '900 56px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, list[0]?.title || 'Sin datos', W - 128), W / 2, hy + heroSize + 40);

  ctx.font = '700 28px monospace';
  ctx.fillStyle = '#D4FF00';
  ctx.fillText(
    truncateText(ctx, `${list[0]?.artist || ''}  ·  ${list[0]?.plays || 0}X`, W - 128),
    W / 2,
    hy + heroSize + 112
  );
  ctx.restore();

  // Lista Top 5
  ctx.save();
  ctx.font = '900 24px monospace';
  ctx.fillStyle = '#D4FF00';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('RANKING TOP 05 // CANCIONES', 64, 960);
  ctx.restore();

  const startY = 1024;
  const rowH = 148;
  list.forEach((t, idx) => {
    const ry = startY + idx * rowH;
    const thumb = 104;

    if (idx > 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.13)';
      ctx.fillRect(64, ry - 20, W - 128, 2);
    }

    ctx.save();
    ctx.font = '900 44px monospace';
    ctx.fillStyle = idx === 0 ? '#D4FF00' : 'rgba(255, 255, 255, 0.34)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`0${idx + 1}`, 64, ry + thumb / 2);
    ctx.restore();

    drawSharpPhoto(ctx, imgs[idx] || null, 152, ry, thumb, thumb, {
      borderColor: idx === 0 ? '#D4FF00' : 'rgba(255,255,255,0.32)',
      borderWidth: 2,
    });

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '900 34px sans-serif';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(truncateText(ctx, t.title, 520), 286, ry + 14);

    ctx.font = '700 22px monospace';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
    ctx.fillText(truncateText(ctx, t.artist, 520), 286, ry + 62);

    ctx.font = '900 28px monospace';
    ctx.fillStyle = idx === 0 ? '#D4FF00' : '#FFFFFF';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${t.plays}x`, W - 64, ry + thumb / 2);
    ctx.restore();
  });

  drawEditorialFooter(ctx, {
    fg: '#FFFFFF',
    muted: 'rgba(255, 255, 255, 0.55)',
    accent: '#D4FF00',
    rule: 'rgba(255, 255, 255, 0.18)',
  });
  applyPaperGrain(ctx, 0.45);
}

// =========================================================================
// SLIDE 4: TOP 5 ÁLBUMES — Editorial Papel Crema #F3EDE2 + Vinilo + Naranja
// =========================================================================
async function renderAlbumsSlide(ctx: CanvasRenderingContext2D, data: WrappedData) {
  const list = data.topAlbums.slice(0, 5);
  const imgs = await Promise.all(list.map((alb) => loadImageWithFallback(alb.coverUrl)));

  // Fondo crema impreso cálido (destaca brutalmente entre historias oscuras)
  ctx.fillStyle = '#F3EDE2';
  ctx.fillRect(0, 0, W, H);

  // Patrón de surcos de vinilo gigantes en el fondo
  ctx.save();
  ctx.strokeStyle = 'rgba(14, 14, 17, 0.06)';
  ctx.lineWidth = 2;
  for (let r = 120; r <= 960; r += 32) {
    ctx.beginPath();
    ctx.arc(W * 0.72, 470, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  // Patrón de puntos halftone en la esquina inferior derecha
  ctx.save();
  ctx.fillStyle = 'rgba(242, 92, 25, 0.12)';
  for (let gx = W - 260; gx < W - 40; gx += 22) {
    for (let gy = 1600; gy < 1790; gy += 22) {
      ctx.beginPath();
      ctx.arc(gx, gy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  const theme = {
    fg: '#0E0E11',
    muted: 'rgba(14, 14, 17, 0.58)',
    accent: '#F25C19',
    rule: 'rgba(14, 14, 17, 0.22)',
  };
  drawEditorialHeader(ctx, data.year, 'Discos del año', data.username, theme);

  // Hero Álbum #1 con disco de vinilo asomando por la derecha
  const sleeveSize = 430;
  const sleeveX = 180;
  const sleeveY = 228;

  // Disco de vinilo asomando
  const vinylCx = sleeveX + sleeveSize + 74;
  const vinylCy = sleeveY + sleeveSize / 2;
  const vinylR = sleeveSize * 0.47;
  ctx.save();
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, vinylR, 0, Math.PI * 2);
  ctx.fillStyle = '#111114';
  ctx.fill();
  // Surcos del disco
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1.5;
  for (let r = vinylR * 0.42; r < vinylR - 10; r += 12) {
    ctx.beginPath();
    ctx.arc(vinylCx, vinylCy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Etiqueta central naranja del vinilo
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, vinylR * 0.34, 0, Math.PI * 2);
  ctx.fillStyle = '#F25C19';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, 14, 0, Math.PI * 2);
  ctx.fillStyle = '#F3EDE2';
  ctx.fill();
  ctx.restore();

  // Funda cuadrada del álbum
  drawSharpPhoto(ctx, imgs[0] || null, sleeveX, sleeveY, sleeveSize, sleeveSize, {
    borderColor: '#0E0E11',
    borderWidth: 5,
    offsetShadowColor: 'rgba(14, 14, 17, 0.28)',
    shadowOffset: 16,
  });

  drawTagBlock(ctx, 'ÁLBUM #01', sleeveX - 18, sleeveY + 24, '#F25C19', '#FFFFFF', 22);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '900 54px sans-serif';
  ctx.fillStyle = '#0E0E11';
  ctx.fillText(truncateText(ctx, list[0]?.album || 'Sin datos', W - 128), 64, sleeveY + sleeveSize + 44);

  const albMins = list[0] ? Math.max(1, Math.round(list[0].totalMs / 60000)) : 0;
  ctx.font = '800 25px monospace';
  ctx.fillStyle = '#F25C19';
  ctx.fillText(
    truncateText(ctx, `${(list[0]?.artist || '').toUpperCase()}  ·  ${formatNumber(albMins)} MIN`, W - 128),
    64,
    sleeveY + sleeveSize + 112
  );
  ctx.restore();

  // Separador grueso negro
  ctx.fillStyle = '#0E0E11';
  ctx.fillRect(64, 868, W - 128, 6);

  // Lista Top 5 en tinta negra
  ctx.save();
  ctx.font = '900 24px monospace';
  ctx.fillStyle = '#0E0E11';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('RANKING TOP 05 // ÁLBUMES', 64, 906);
  ctx.restore();

  const startY = 974;
  const rowH = 156;
  list.forEach((alb, idx) => {
    const ry = startY + idx * rowH;
    const thumb = 108;

    if (idx > 0) {
      ctx.fillStyle = 'rgba(14, 14, 17, 0.16)';
      ctx.fillRect(64, ry - 22, W - 128, 2);
    }

    ctx.save();
    ctx.font = '900 44px monospace';
    ctx.fillStyle = idx === 0 ? '#F25C19' : 'rgba(14, 14, 17, 0.34)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`0${idx + 1}`, 64, ry + thumb / 2);
    ctx.restore();

    drawSharpPhoto(ctx, imgs[idx] || null, 152, ry, thumb, thumb, {
      borderColor: '#0E0E11',
      borderWidth: 2.5,
    });

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '900 34px sans-serif';
    ctx.fillStyle = '#0E0E11';
    ctx.fillText(truncateText(ctx, alb.album, 520), 286, ry + 14);

    ctx.font = '700 22px monospace';
    ctx.fillStyle = 'rgba(14, 14, 17, 0.60)';
    ctx.fillText(truncateText(ctx, alb.artist, 520), 286, ry + 62);

    ctx.font = '900 28px monospace';
    ctx.fillStyle = idx === 0 ? '#F25C19' : '#0E0E11';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${formatNumber(Math.max(1, Math.round(alb.totalMs / 60000)))}m`, W - 64, ry + thumb / 2);
    ctx.restore();
  });

  drawEditorialFooter(ctx, theme);
  applyPaperGrain(ctx, 0.6);
}

export async function generateWrappedStoryPng(
  data: WrappedData,
  slide: WrappedSlideId
): Promise<{ pngBase64: string; dataUrl: string; blob: Blob }> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  if (slide === 'summary') {
    await renderSummarySlide(ctx, data);
  } else if (slide === 'artists') {
    await renderArtistsSlide(ctx, data);
  } else if (slide === 'tracks') {
    await renderTracksSlide(ctx, data);
  } else {
    await renderAlbumsSlide(ctx, data);
  }

  const dataUrl = canvas.toDataURL('image/png');
  const pngBase64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  const blob: Blob = await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b || new Blob()), 'image/png')
  );

  return { pngBase64, dataUrl, blob };
}
