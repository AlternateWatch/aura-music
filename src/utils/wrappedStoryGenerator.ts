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

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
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
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, '#27272A');
    g.addColorStop(1, '#141417');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
  }
  ctx.restore();

  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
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

function extractAccentRgb(img: HTMLImageElement | null): [number, number, number] {
  if (!img) return [242, 125, 38];
  try {
    const c = document.createElement('canvas');
    c.width = 6;
    c.height = 6;
    const ctx = c.getContext('2d');
    if (!ctx) return [242, 125, 38];
    ctx.drawImage(img, 0, 0, 6, 6);
    const d = ctx.getImageData(0, 0, 6, 6).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
      n++;
    }
    r = Math.round(r / n);
    g = Math.round(g / n);
    b = Math.round(b / n);
    // Evitar tonos demasiado apagados
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < 45) return [242, 125, 38];
    return [r, g, b];
  } catch {
    return [242, 125, 38];
  }
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat('es-ES').format(Math.max(0, Math.round(n)));
}

function drawEditorialBackdrop(
  ctx: CanvasRenderingContext2D,
  heroImg: HTMLImageElement | null,
  accentRgb: [number, number, number]
) {
  // Base negro editorial profundo
  ctx.fillStyle = '#08080A';
  ctx.fillRect(0, 0, W, H);

  // Fondo desenfocado muy sutil con la imagen protagonista
  if (heroImg) {
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.filter = 'blur(80px) saturate(1.35)';
    const scale = Math.max(W / heroImg.width, H / heroImg.height) * 1.15;
    const dw = heroImg.width * scale;
    const dh = heroImg.height * scale;
    ctx.drawImage(heroImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();
  }

  // Luz ambiental superior con color dominante de la portada/artista
  const topGlow = ctx.createRadialGradient(W * 0.5, 260, 40, W * 0.5, 420, 920);
  topGlow.addColorStop(0, `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.34)`);
  topGlow.addColorStop(0.55, `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.08)`);
  topGlow.addColorStop(1, 'rgba(8, 8, 10, 0)');
  ctx.fillStyle = topGlow;
  ctx.fillRect(0, 0, W, H);

  // Viñeta oscura elegante para contraste perfecto del texto
  const vignette = ctx.createLinearGradient(0, 0, 0, H);
  vignette.addColorStop(0, 'rgba(8, 8, 10, 0.38)');
  vignette.addColorStop(0.45, 'rgba(8, 8, 10, 0.52)');
  vignette.addColorStop(1, 'rgba(8, 8, 10, 0.94)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
}

function drawHeader(ctx: CanvasRenderingContext2D, year: number, subtitle: string, username?: string) {
  ctx.save();
  // Marca AURA. arriba izquierda
  ctx.font = '900 44px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('AURA', 76, 92);
  const auraW = ctx.measureText('AURA').width;
  ctx.fillStyle = '#F27D26';
  ctx.fillText('.', 76 + auraW + 2, 92);

  // Etiqueta WRAPPED YEAR arriba derecha
  const badgeText = `WRAPPED ${year}`;
  ctx.font = '800 22px sans-serif';
  const badgeW = ctx.measureText(badgeText).width + 44;
  roundRect(ctx, W - 76 - badgeW, 96, badgeW, 48, 24);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, W - 76 - badgeW / 2, 121);

  // Subtítulo editorial
  ctx.font = '700 24px sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const line = username ? `${subtitle}  ·  @${username}` : subtitle;
  ctx.fillText(truncateText(ctx, line.toUpperCase(), W - 152), 76, 166);
  ctx.restore();
}

function drawFooter(ctx: CanvasRenderingContext2D) {
  ctx.save();
  // Línea separadora sutil
  ctx.beginPath();
  ctx.moveTo(76, 1810);
  ctx.lineTo(W - 76, 1810);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Izquierda: AURA.
  ctx.font = '900 28px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('AURA', 76, 1854);
  const auraW = ctx.measureText('AURA').width;
  ctx.fillStyle = '#F27D26';
  ctx.fillText('.', 76 + auraW + 1, 1854);

  // Derecha: aura.basildo.me (como en las Stories de canciones)
  ctx.font = '500 22px sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.50)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('aura.basildo.me', W - 76, 1854);
  ctx.restore();
}

function drawGlassCard(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r = 34) {
  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = 'rgba(20, 20, 24, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();
}

async function renderSummarySlide(ctx: CanvasRenderingContext2D, data: WrappedData) {
  const topArtist = data.topArtists[0] || null;
  const topTrack = data.topTracks[0] || null;
  const topAlbum = data.topAlbums[0] || null;

  const [artistImg, trackImg, albumImg] = await Promise.all([
    loadImageWithFallback(topArtist?.imageUrl || topTrack?.coverUrl),
    loadImageWithFallback(topTrack?.coverUrl),
    loadImageWithFallback(topAlbum?.coverUrl || topTrack?.coverUrl),
  ]);

  const accent = extractAccentRgb(artistImg || trackImg);
  drawEditorialBackdrop(ctx, artistImg || trackImg, accent);
  drawHeader(ctx, data.year, 'Tu resumen del año', data.username);

  // 1. HERO: Artista Top #1 (arriba, protagonista)
  const heroY = 236;
  const heroH = 510;
  drawGlassCard(ctx, 76, heroY, W - 152, heroH, 42);

  const avatarSize = 310;
  const avatarX = 122;
  const avatarY = heroY + (heroH - avatarSize) / 2;

  // Halo detrás del artista
  ctx.save();
  const halo = ctx.createRadialGradient(
    avatarX + avatarSize / 2,
    avatarY + avatarSize / 2,
    60,
    avatarX + avatarSize / 2,
    avatarY + avatarSize / 2,
    avatarSize * 0.72
  );
  halo.addColorStop(0, `rgba(${accent[0]}, ${accent[1]}, ${accent[2]}, 0.55)`);
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(avatarX - 60, avatarY - 60, avatarSize + 120, avatarSize + 120);
  ctx.restore();

  drawCoverImage(ctx, artistImg, avatarX, avatarY, avatarSize, avatarSize, avatarSize / 2);

  // Texto Artista #1
  const tx = avatarX + avatarSize + 44;
  const maxTw = W - 76 - 44 - tx;
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  ctx.font = '800 22px sans-serif';
  ctx.fillStyle = '#F27D26';
  ctx.fillText('ARTISTA TOP #1', tx, heroY + 122);

  ctx.font = '900 54px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, topArtist?.artist || 'Sin datos', maxTw), tx, heroY + 166);

  const artistMins = topArtist ? Math.max(1, Math.round(topArtist.totalMs / 60000)) : 0;
  ctx.font = '600 28px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.fillText(`${formatNumber(artistMins)} min escuchados`, tx, heroY + 244);

  if (data.topGenre) {
    const pillText = data.topGenre.toUpperCase();
    ctx.font = '700 20px sans-serif';
    const pw = Math.min(maxTw, ctx.measureText(pillText).width + 38);
    roundRect(ctx, tx, heroY + 306, pw, 44, 22);
    ctx.fillStyle = 'rgba(242, 125, 38, 0.16)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(242, 125, 38, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#FDBA74';
    ctx.textBaseline = 'middle';
    ctx.fillText(truncateText(ctx, pillText, pw - 28), tx + 19, heroY + 328);
  }
  ctx.restore();

  // 2. Dos tarjetas lado a lado: CANCIÓN TOP #1 y ÁLBUM TOP #1
  const rowY = heroY + heroH + 34;
  const colGap = 28;
  const colW = (W - 152 - colGap) / 2;
  const colH = 590;

  // Izquierda: Canción Top #1
  drawGlassCard(ctx, 76, rowY, colW, colH, 36);
  const sqSize = colW - 64;
  drawCoverImage(ctx, trackImg, 76 + 32, rowY + 32, sqSize, sqSize, 26);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '800 20px sans-serif';
  ctx.fillStyle = '#F27D26';
  ctx.fillText('CANCIÓN TOP #1', 108, rowY + 32 + sqSize + 28);

  ctx.font = '800 34px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, topTrack?.title || '—', sqSize), 108, rowY + 32 + sqSize + 62);

  ctx.font = '500 24px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.58)';
  ctx.fillText(truncateText(ctx, topTrack?.artist || '', sqSize), 108, rowY + 32 + sqSize + 108);
  ctx.restore();

  // Derecha: Álbum Top #1
  const rightX = 76 + colW + colGap;
  drawGlassCard(ctx, rightX, rowY, colW, colH, 36);
  drawCoverImage(ctx, albumImg, rightX + 32, rowY + 32, sqSize, sqSize, 26);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '800 20px sans-serif';
  ctx.fillStyle = '#F27D26';
  ctx.fillText('ÁLBUM TOP #1', rightX + 32, rowY + 32 + sqSize + 28);

  ctx.font = '800 34px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, topAlbum?.album || topTrack?.album || 'Single', sqSize), rightX + 32, rowY + 32 + sqSize + 62);

  ctx.font = '500 24px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.58)';
  ctx.fillText(truncateText(ctx, topAlbum?.artist || topTrack?.artist || '', sqSize), rightX + 32, rowY + 32 + sqSize + 108);
  ctx.restore();

  // 3. Bloque de métricas monumentales abajo
  const statsY = rowY + colH + 34;
  const statsH = 350;
  drawGlassCard(ctx, 76, statsY, W - 152, statsH, 38);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '800 22px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.50)';
  ctx.fillText('MINUTOS ESCUCHADOS', 124, statsY + 46);

  ctx.font = '900 116px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(formatNumber(data.totalMinutes), 120, statsY + 84);

  // Separador vertical y métricas secundarias a la derecha
  const rightColX = 636;
  ctx.beginPath();
  ctx.moveTo(596, statsY + 52);
  ctx.lineTo(596, statsY + statsH - 52);
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.font = '800 20px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.fillText('CANCIONES DISTINTAS', rightColX, statsY + 60);
  ctx.font = '900 54px sans-serif';
  ctx.fillStyle = '#F27D26';
  ctx.fillText(formatNumber(data.distinctTracks), rightColX, statsY + 92);

  ctx.font = '800 20px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.fillText('ARTISTAS DISTINTOS', rightColX, statsY + 190);
  ctx.font = '900 54px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(formatNumber(data.distinctArtists ?? data.topArtists.length), rightColX, statsY + 222);
  ctx.restore();

  drawFooter(ctx);
}

async function renderTopListSlide(
  ctx: CanvasRenderingContext2D,
  data: WrappedData,
  kind: 'artists' | 'tracks' | 'albums'
) {
  const items =
    kind === 'artists'
      ? data.topArtists.slice(0, 5).map((a) => ({
          title: a.artist,
          subtitle: `${formatNumber(Math.max(1, Math.round(a.totalMs / 60000)))} min`,
          badge: `${a.plays}x`,
          imgUrl: a.imageUrl,
          isCircle: true,
        }))
      : kind === 'tracks'
      ? data.topTracks.slice(0, 5).map((t) => ({
          title: t.title,
          subtitle: t.artist,
          badge: `${formatNumber(Math.max(1, Math.round(t.totalMs / 60000)))} min`,
          imgUrl: t.coverUrl,
          isCircle: false,
        }))
      : data.topAlbums.slice(0, 5).map((alb) => ({
          title: alb.album,
          subtitle: alb.artist,
          badge: `${formatNumber(Math.max(1, Math.round(alb.totalMs / 60000)))} min`,
          imgUrl: alb.coverUrl,
          isCircle: false,
        }));

  const loadedImgs = await Promise.all(items.map((it) => loadImageWithFallback(it.imgUrl)));
  const heroImg = loadedImgs[0] || null;
  const accent = extractAccentRgb(heroImg);

  const labelMap = {
    artists: { sub: 'Tus artistas del año', heroBadge: 'ARTISTA #1 DEL AÑO', listTitle: 'TOP 5 ARTISTAS' },
    tracks: { sub: 'Tus canciones en bucle', heroBadge: 'CANCIÓN #1 DEL AÑO', listTitle: 'TOP 5 CANCIONES' },
    albums: { sub: 'Tus discos inseparables', heroBadge: 'ÁLBUM #1 DEL AÑO', listTitle: 'TOP 5 ÁLBUMES' },
  }[kind];

  drawEditorialBackdrop(ctx, heroImg, accent);
  drawHeader(ctx, data.year, labelMap.sub, data.username);

  // Hero #1 arriba
  const heroY = 236;
  const heroH = 650;
  drawGlassCard(ctx, 76, heroY, W - 152, heroH, 44);

  const imgSize = 400;
  const imgX = (W - imgSize) / 2;
  const imgY = heroY + 48;
  drawCoverImage(ctx, heroImg, imgX, imgY, imgSize, imgSize, kind === 'artists' ? imgSize / 2 : 34);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = '800 22px sans-serif';
  ctx.fillStyle = '#F27D26';
  ctx.fillText(labelMap.heroBadge, W / 2, imgY + imgSize + 34);

  ctx.font = '900 50px sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, items[0]?.title || 'Sin datos', W - 240), W / 2, imgY + imgSize + 74);

  ctx.font = '600 28px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.60)';
  ctx.fillText(truncateText(ctx, items[0]?.subtitle || '', W - 240), W / 2, imgY + imgSize + 138);
  ctx.restore();

  // Lista Top 5
  const listY = heroY + heroH + 38;
  const listH = 824;
  drawGlassCard(ctx, 76, listY, W - 152, listH, 40);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '800 22px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.fillText(labelMap.listTitle, 122, listY + 42);
  ctx.restore();

  const startRowY = listY + 104;
  const rowHeight = 136;

  items.forEach((item, idx) => {
    const ry = startRowY + idx * rowHeight;
    const thumbSize = 96;

    // Número
    ctx.save();
    ctx.font = '900 40px sans-serif';
    ctx.fillStyle = idx === 0 ? '#F27D26' : 'rgba(255,255,255,0.34)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(idx + 1), 144, ry + thumbSize / 2);
    ctx.restore();

    // Portada / foto
    drawCoverImage(ctx, loadedImgs[idx], 196, ry, thumbSize, thumbSize, item.isCircle ? thumbSize / 2 : 20);

    // Texto
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '800 32px sans-serif';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(truncateText(ctx, item.title, 480), 322, ry + 12);

    ctx.font = '500 24px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.fillText(truncateText(ctx, item.subtitle, 480), 322, ry + 56);

    ctx.font = '700 24px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(item.badge, W - 122, ry + thumbSize / 2);
    ctx.restore();
  });

  drawFooter(ctx);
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
  } else {
    await renderTopListSlide(ctx, data, slide);
  }

  const dataUrl = canvas.toDataURL('image/png');
  const pngBase64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  const blob: Blob = await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b || new Blob()), 'image/png')
  );

  return { pngBase64, dataUrl, blob };
}
