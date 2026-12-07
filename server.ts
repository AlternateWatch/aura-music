process.env.UV_THREADPOOL_SIZE = '16';
import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { spawn } from 'child_process';

import { createServer } from 'http';

import { Server } from 'socket.io';

import mysql from 'mysql2/promise';

import bcrypt from 'bcryptjs';

import jwt from 'jsonwebtoken';

import cors from 'cors';

import dotenv from 'dotenv';

import path from 'path';

import fs from 'fs';

import multer from 'multer';

import { fileURLToPath } from 'url';

import axios from "axios";

import config from './config.json' assert { type: 'json' };

import { isB2Configured, getMissingB2EnvVars, uploadToB2, getB2ObjectStream, deleteFromB2, checkB2FileExists, downloadB2FileToDisk, listB2Files, getB2ObjectMetadata } from './b2Storage.js';
import { startDailyCacheScheduler, cacheTop100Tracks } from './cacheService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Cuando PM2 ejecuta ./dist/server.js, __dirname es /var/www/aura-music/dist.
// Calculamos ROOT_DIR siempre en la raíz del proyecto para que las subidas NUNCA vayan a dist/public/uploads.
const ROOT_DIR = path.basename(__dirname) === 'dist' ? path.resolve(__dirname, '..') : __dirname;
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const syncFileToB2 = async (filename: string, localFilePath: string, mimetype?: string, size?: number, deleteLocalAfter = true) => {
    if (!isB2Configured()) {
        console.warn(`⚠️ [B2] Omitiendo sincronización de "${filename}": Backblaze B2 no está configurado en .env`);
        return;
    }
    if (!fs.existsSync(localFilePath)) {
        console.warn(`⚠️ [B2] Archivo local "${localFilePath}" no encontrado para sincronizar con B2.`);
        return;
    }

    const maxRetries = 3;
    let lastError: any = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            console.log(`☁️ [B2] Subiendo "${filename}" a Backblaze B2 (intento ${attempt}/${maxRetries})...`);
            await uploadToB2(filename, fs.createReadStream(localFilePath), mimetype, size);
            console.log(`✅ [B2] "${filename}" sincronizado con Backblaze B2 correctamente.`);
            if (deleteLocalAfter) {
                try { fs.unlinkSync(localFilePath); } catch {}
            }
            return;
        } catch (err: any) {
            lastError = err;
            console.error(`❌ [B2] Intento ${attempt}/${maxRetries} fallido sincronizando ${filename} con B2:`, err.message);
            if (attempt < maxRetries) {
                const delayMs = attempt * 1200;
                await new Promise(res => setTimeout(res, delayMs));
            }
        }
    }

    throw lastError;
};
const DIST_DIR = path.basename(__dirname) === 'dist' ? __dirname : path.join(__dirname, 'dist');

const app = express();
app.set('trust proxy', true);

const getRequestBaseUrl = (req: Request): string => {
    const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : (req.get('host')?.includes('localhost') ? 'http' : 'https'));
    const host = req.get('host') || 'aura.basildo.me';
    return `${proto}://${host}`;
};
const httpServer = createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 1e7,
  cors: {
    origin: true,
    credentials: true,
    methods: ["GET", "POST"]
  }
});

app.use(cors({
  origin: true,
  credentials: true
}));
app.use(express.json({ limit: '200mb' }));
app.use(express.urlencoded({ limit: '200mb', extended: true }));

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'aura_ultimate_stable_secret_key_2026_production';
const JWT_EXPIRES_IN = (process.env.JWT_EXPIRES_IN || '180d') as jwt.SignOptions['expiresIn'];

const signUserToken = (user: { id: number; username: string; role: string }) =>
    jwt.sign(
        {
            userId: user.id,
            username: user.username,
            role: user.role
        },
        JWT_SECRET,
        { expiresIn: JWT_EXPIRES_IN }
    );

// STORAGE
const resolveUploadDir = (): string => {
    if (process.env.UPLOAD_DIR) return process.env.UPLOAD_DIR;
    if (process.platform !== 'win32' && fs.existsSync('/var/www/aura-uploads')) {
        return '/var/www/aura-uploads';
    }
    const rootUploads = path.join(ROOT_DIR, 'public', 'uploads');
    try {
        if (fs.existsSync(rootUploads)) {
            const st = fs.statSync(rootUploads);
            if (st.isDirectory()) return rootUploads;
            // En Windows sin symlinks git, public/uploads puede ser el archivo de texto del symlink (21 bytes)
            if (st.isFile() && st.size < 256) {
                const winFallback = path.join(ROOT_DIR, 'uploads_local');
                if (!fs.existsSync(winFallback)) fs.mkdirSync(winFallback, { recursive: true });
                return winFallback;
            }
        }
    } catch {}
    if (!fs.existsSync(rootUploads)) {
        try { fs.mkdirSync(rootUploads, { recursive: true }); } catch {}
    }
    return rootUploads;
};

const uploadDir = resolveUploadDir();
if (!fs.existsSync(uploadDir)) {
    try { fs.mkdirSync(uploadDir, { recursive: true }); } catch {}
}

// Auto-rescate: si ejecuciones previas de dist/server.js guardaron archivos en dist/public/uploads,
// moverlos al uploadDir persistente para que vite build no los borre jamás.
for (const trappedDir of [path.join(DIST_DIR, 'public', 'uploads'), path.join(DIST_DIR, 'uploads')]) {
    try {
        if (trappedDir !== uploadDir && fs.existsSync(trappedDir) && fs.statSync(trappedDir).isDirectory()) {
            for (const f of fs.readdirSync(trappedDir)) {
                const src = path.join(trappedDir, f);
                const dest = path.join(uploadDir, f);
                if (!fs.existsSync(dest) && fs.statSync(src).isFile()) {
                    fs.copyFileSync(src, dest);
                    console.log(`🛟 Archivo rescatado a uploadDir persistente: ${f}`);
                }
            }
        }
    } catch (e) {
        console.warn("Aviso al rescatar archivos antiguos de dist:", e);
    }
}

// Normaliza rutas guardadas en BD (convierte https://aura.basildo.me/uploads/x.jpg -> /uploads/x.jpg)
const normalizeMediaPath = (rawPath: string | null | undefined): string | null => {
    if (!rawPath || typeof rawPath !== 'string') return null;
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return null;
    if (trimmed.includes('/uploads/')) {
        const cleanName = path.basename(trimmed.split('?')[0]);
        return `/uploads/${cleanName}`;
    }
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        return trimmed;
    }
    return `/uploads/${path.basename(trimmed)}`;
};

// Resuelve un path de BD (/uploads/x.jpg o URL completa) a su ruta física real en disco
const resolveDiskPath = (dbPath: string | null | undefined): string | null => {
    if (!dbPath || typeof dbPath !== 'string') return null;
    const trimmed = dbPath.trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return null;
    const filename = path.basename(trimmed.split('?')[0]);
    if (!filename || filename === '.' || filename === '..') return null;
    const primary = path.join(uploadDir, filename);
    if (fs.existsSync(primary)) return primary;
    const fallbackRoot = path.join(ROOT_DIR, 'public', 'uploads', filename);
    if (fs.existsSync(fallbackRoot)) return fallbackRoot;
    const fallbackDist = path.join(DIST_DIR, 'uploads', filename);
    if (fs.existsSync(fallbackDist)) return fallbackDist;
    return primary;
};

const storage = multer.diskStorage({
    destination: (req, file, cb) => { cb(null, uploadDir); },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});

const upload = multer({ storage, limits: { fileSize: 200 * 1024 * 1024 } });

// DATABASE
const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'admin',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'aura_music_db',
    waitForConnections: true,
    connectionLimit: 25,
    keepAliveInitialDelay: 10000,
    enableKeepAlive: true
});


// --- ENCRYPTED USER API KEYS (AES-256-GCM) ---
const ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET || process.env.JWT_SECRET || 'aura-gemini-secret-seed-998811';
const ENCRYPTION_KEY = crypto.createHash('sha256').update(String(ENCRYPTION_SECRET)).digest();

function encryptApiKey(text: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');
    return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decryptApiKey(ciphertext: string): string | null {
    try {
        const parts = ciphertext.split(':');
        if (parts.length !== 3) return null;
        const [ivHex, authTagHex, encHex] = parts;
        const iv = Buffer.from(ivHex, 'hex');
        const authTag = Buffer.from(authTagHex, 'hex');
        const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
        decipher.setAuthTag(authTag);
        let decrypted = decipher.update(encHex, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        return decrypted;
    } catch (e) {
        console.error("Error descifrando API Key:", e);
        return null;
    }
}

// Auto-crear columna gemini_api_key si no existe en la tabla users
pool.execute(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'gemini_api_key'
`).then(async ([rows]: any) => {
    if (!rows || rows.length === 0) {
        await pool.execute('ALTER TABLE users ADD COLUMN gemini_api_key TEXT NULL');
        console.log('[DB] Columna gemini_api_key agregada a la tabla users.');
    }
}).catch(err => {
    console.error('[DB] Error verificando/agregando columna gemini_api_key:', err);
});

// Auto-crear columnas discord_id y discord_username en la tabla users
pool.execute(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME IN ('discord_id', 'discord_username')
`).then(async ([rows]: any) => {
    const existingCols = new Set((rows || []).map((r: any) => r.COLUMN_NAME));
    if (!existingCols.has('discord_id')) {
        await pool.execute('ALTER TABLE users ADD COLUMN discord_id VARCHAR(64) NULL UNIQUE');
        console.log('[DB] Columna discord_id agregada a la tabla users.');
    }
    if (!existingCols.has('discord_username')) {
        await pool.execute('ALTER TABLE users ADD COLUMN discord_username VARCHAR(255) NULL');
        console.log('[DB] Columna discord_username agregada a la tabla users.');
    }
}).catch(err => {
    console.error('[DB] Error verificando/agregando columnas discord a users:', err);
});

// Auto-crear tabla listen_pings si no existe
pool.execute(`
    CREATE TABLE IF NOT EXISTS listen_pings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        track_id VARCHAR(64) NULL,
        title VARCHAR(255) NOT NULL,
        artist VARCHAR(255) NOT NULL,
        album VARCHAR(255) NULL,
        ms INT NOT NULL,
        is_play TINYINT(1) NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_time (user_id, created_at),
        INDEX idx_track (track_id)
    )
`).then(async () => {
    try {
        await pool.execute('ALTER TABLE listen_pings ADD COLUMN is_play TINYINT(1) NOT NULL DEFAULT 0');
    } catch (e: any) {
        if (e?.code !== 'ER_DUP_FIELDNAME') {
            // ignorar si ya existe
        }
    }
}).catch(err => console.error('[DB] Error creando tabla listen_pings:', err));

// Auto-crear tabla discord_link_codes si no existe
pool.execute(`
    CREATE TABLE IF NOT EXISTS discord_link_codes (
        code VARCHAR(32) PRIMARY KEY,
        discord_id VARCHAR(64) NOT NULL,
        discord_username VARCHAR(255) NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        user_id INT NULL,
        expires_at DATETIME NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_discord_id (discord_id)
    )
`).catch(err => console.error('[DB] Error creando tabla discord_link_codes:', err));

// Auto-crear tabla playlist_collaborators si no existe
pool.execute(`
    CREATE TABLE IF NOT EXISTS playlist_collaborators (
        playlist_id INT NOT NULL,
        user_id INT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (playlist_id, user_id),
        INDEX idx_user_playlists (user_id)
    )
`).catch(err => console.error('[DB] Error creando tabla playlist_collaborators:', err));

// Auto-crear columnas description, cover_path, is_collaborative e invite_code si no existen en la tabla playlists
pool.execute(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'playlists' AND COLUMN_NAME IN ('description', 'cover_path', 'is_collaborative', 'invite_code')
`).then(async ([rows]: any) => {
    const existingCols = new Set((rows || []).map((r: any) => r.COLUMN_NAME));
    if (!existingCols.has('description')) {
        await pool.execute('ALTER TABLE playlists ADD COLUMN description TEXT NULL');
        console.log('[DB] Columna description agregada a la tabla playlists.');
    }
    if (!existingCols.has('cover_path')) {
        await pool.execute('ALTER TABLE playlists ADD COLUMN cover_path VARCHAR(500) NULL');
        console.log('[DB] Columna cover_path agregada a la tabla playlists.');
    }
    if (!existingCols.has('is_collaborative')) {
        await pool.execute('ALTER TABLE playlists ADD COLUMN is_collaborative TINYINT(1) NOT NULL DEFAULT 0');
        console.log('[DB] Columna is_collaborative agregada a la tabla playlists.');
    }
    if (!existingCols.has('invite_code')) {
        await pool.execute('ALTER TABLE playlists ADD COLUMN invite_code VARCHAR(32) NULL UNIQUE');
        console.log('[DB] Columna invite_code agregada a la tabla playlists.');
    }
    // Auto-generar invite_code para playlists colaborativas existentes que no lo tengan
    await pool.execute(`
        UPDATE playlists 
        SET invite_code = UPPER(SUBSTRING(MD5(CONCAT(id, RAND(), NOW())), 1, 12))
        WHERE is_collaborative = 1 AND (invite_code IS NULL OR invite_code = '')
    `).catch(() => {});
}).catch(err => {
    console.error('[DB] Error verificando/agregando columnas a playlists:', err);
});

// Service API Key (para bot de Discord y servicios externos)
const AURA_BOT_API_KEY = process.env.AURA_BOT_API_KEY || 'aura_sec_a5e2c38d27c63004ab9ba384406aeec8d2e71ec30ea006bd73e9a2e28cf59826';

const isServiceApiKey = (key: string | undefined | null): boolean => {
    if (!key) return false;
    const clean = String(key).trim();
    if (clean === AURA_BOT_API_KEY) return true;
    if (process.env.AURA_SERVICE_KEYS) {
        const keys = process.env.AURA_SERVICE_KEYS.split(',').map(k => k.trim());
        if (keys.includes(clean)) return true;
    }
    return false;
};

// Helper para extraer metadatos de un archivo local
const extractMetadataFromDisk = async (diskPath: string, mm: any): Promise<{ duration: number | null; genre: string | null }> => {
    try {
        const meta = await mm.parseFile(diskPath, { skipCovers: true });
        let duration = meta?.format?.duration ? Math.round(meta.format.duration * 100) / 100 : null;
        let genre: string | null = null;
        const rawGenre = meta?.common?.genre;
        if (Array.isArray(rawGenre) && rawGenre.length > 0) {
            genre = rawGenre.filter(Boolean).join(', ').slice(0, 255);
        } else if (typeof rawGenre === 'string' && rawGenre.trim()) {
            genre = rawGenre.trim().slice(0, 255);
        }
        return { duration, genre };
    } catch {
        return { duration: null, genre: null };
    }
};

// Helper ultraligero para B2: solo pide los primeros 256KB mediante HTTP Range, liberando el socket en 50ms
const extractMetadataFromB2 = async (filename: string, mm: any): Promise<{ duration: number | null; genre: string | null }> => {
    try {
        const ext = path.extname(filename).toLowerCase();
        const mimeType = ext === '.flac' ? 'audio/flac' : 'audio/mpeg';

        const b2Obj = await getB2ObjectStream(filename, 'bytes=0-262143');
        if (!b2Obj?.stream) return { duration: null, genre: null };

        const headerBuf = await streamToBuffer(b2Obj.stream, 262144);
        try { (b2Obj.stream as any).destroy?.(); } catch {}

        if (!headerBuf || headerBuf.length === 0) return { duration: null, genre: null };

        let totalSize: number | null = null;
        if (b2Obj.contentRange) {
            const m = b2Obj.contentRange.match(/\/(\d+)$/);
            if (m) totalSize = parseInt(m[1], 10);
        }

        const meta = await mm.parseBuffer(headerBuf, { mimeType }, { skipCovers: true });

        let duration: number | null = null;
        if (meta?.format?.duration) {
            duration = Math.round(meta.format.duration * 100) / 100;
        } else if (meta?.format?.bitrate && totalSize) {
            duration = Math.round((totalSize * 8) / meta.format.bitrate * 100) / 100;
        }

        let genre: string | null = null;
        const rawGenre = meta?.common?.genre;
        if (Array.isArray(rawGenre) && rawGenre.length > 0) {
            genre = rawGenre.filter(Boolean).join(', ').slice(0, 255);
        } else if (typeof rawGenre === 'string' && rawGenre.trim()) {
            genre = rawGenre.trim().slice(0, 255);
        }

        return { duration, genre };
    } catch {
        return { duration: null, genre: null };
    }
};

let runningBackfill = false;
const backfillTrackMetadata = async () => {
    if (runningBackfill) return;
    runningBackfill = true;
    try {
        const mm: any = await import('music-metadata');
        console.log('[Metadata Backfill] Iniciando escaneo ligero (256KB Range) de todas las canciones...');

        let hasMore = true;
        let count = 0;

        while (hasMore) {
            const [tracks]: any = await pool.execute(
                "SELECT id, file_path, format, duration, genre FROM tracks WHERE (duration IS NULL OR duration <= 0) AND (duration IS NULL OR duration != -1) LIMIT 50"
            );

            if (!tracks || tracks.length === 0) {
                hasMore = false;
                break;
            }

            for (const track of tracks) {
                try {
                    let result: { duration: number | null; genre: string | null } = { duration: null, genre: null };
                    const diskPath = resolveDiskPath(track.file_path);

                    if (diskPath && fs.existsSync(diskPath)) {
                        result = await extractMetadataFromDisk(diskPath, mm);
                    } else if (isB2Configured()) {
                        const audioFilename = path.basename(String(track.file_path).split('?')[0]);
                        if (audioFilename && audioFilename !== '.' && audioFilename !== '..') {
                            result = await extractMetadataFromB2(audioFilename, mm);
                        }
                    }

                    if (result.duration) {
                        if (result.genre) {
                            await pool.execute('UPDATE tracks SET duration = ?, genre = COALESCE(genre, ?) WHERE id = ?', [result.duration, result.genre, track.id]);
                        } else {
                            await pool.execute('UPDATE tracks SET duration = ? WHERE id = ?', [result.duration, track.id]);
                        }
                        count++;
                    } else {
                        await pool.execute('UPDATE tracks SET duration = -1 WHERE id = ?', [track.id]);
                    }
                } catch {
                    await pool.execute('UPDATE tracks SET duration = -1 WHERE id = ?', [track.id]).catch(() => {});
                }
                await new Promise(r => setTimeout(r, 25));
            }
        }

        await pool.execute('UPDATE tracks SET duration = NULL WHERE duration = -1').catch(() => {});
        console.log(`[Metadata Backfill] Escaneo completado. Pistas actualizadas: ${count}`);
    } catch (err) {
        console.warn('[Metadata Backfill] Error:', err);
    } finally {
        runningBackfill = false;
    }
};

// Auto-crear columnas duration, genre y created_at si no existen en la tabla tracks
pool.execute(`
    SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tracks' AND COLUMN_NAME IN ('duration', 'genre', 'created_at', 'lyrics', 'lore_data')
`).then(async ([rows]: any) => {
    const existingCols = new Set((rows || []).map((r: any) => r.COLUMN_NAME));
    if (!existingCols.has('duration')) {
        await pool.execute('ALTER TABLE tracks ADD COLUMN duration FLOAT NULL DEFAULT NULL');
        console.log('[DB] Columna duration agregada a la tabla tracks.');
    }
    if (!existingCols.has('genre')) {
        await pool.execute('ALTER TABLE tracks ADD COLUMN genre VARCHAR(255) NULL DEFAULT NULL');
        console.log('[DB] Columna genre agregada a la tabla tracks.');
    }
    if (!existingCols.has('created_at')) {
        await pool.execute('ALTER TABLE tracks ADD COLUMN created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP');
        console.log('[DB] Columna created_at agregada a la tabla tracks.');
    }
    if (!existingCols.has('lyrics')) {
        await pool.execute('ALTER TABLE tracks ADD COLUMN lyrics MEDIUMTEXT NULL DEFAULT NULL');
        console.log('[DB] Columna lyrics agregada a la tabla tracks.');
    }
    if (!existingCols.has('lore_data')) {
        await pool.execute('ALTER TABLE tracks ADD COLUMN lore_data MEDIUMTEXT NULL DEFAULT NULL');
        console.log('[DB] Columna lore_data agregada a la tabla tracks.');
    }

    // Auto-limpieza de pistas duplicadas accidentales existentes (mismo título, artista, álbum y track_number)
    try {
        const [duplicateGroups]: any = await pool.execute(`
            SELECT 
                MIN(id) AS keep_id,
                GROUP_CONCAT(id ORDER BY id ASC) AS all_ids,
                COUNT(*) AS cnt
            FROM tracks
            GROUP BY 
                LOWER(TRIM(title)),
                LOWER(TRIM(artist)),
                LOWER(TRIM(COALESCE(album, ''))),
                COALESCE(track_number, -1)
            HAVING cnt > 1
        `);

        if (duplicateGroups && duplicateGroups.length > 0) {
            console.log(`🧹 [Deduplication] Detectados ${duplicateGroups.length} grupos de pistas duplicadas. Iniciando limpieza...`);
            for (const group of duplicateGroups) {
                const keepId = group.keep_id;
                const allIds = String(group.all_ids).split(',').map((id: string) => parseInt(id.trim(), 10)).filter(Boolean);
                const dropIds = allIds.filter((id: number) => id !== keepId);

                for (const dropId of dropIds) {
                    try {
                        await pool.execute('UPDATE IGNORE user_likes SET track_id = ? WHERE track_id = ?', [keepId, dropId]);
                        await pool.execute('DELETE FROM user_likes WHERE track_id = ?', [dropId]);

                        await pool.execute('UPDATE IGNORE playlist_tracks SET track_id = ? WHERE track_id = ?', [keepId, dropId]);
                        await pool.execute('DELETE FROM playlist_tracks WHERE track_id = ?', [dropId]);

                        await pool.execute('UPDATE IGNORE listen_pings SET track_id = ? WHERE track_id = ?', [keepId, dropId]);
                        await pool.execute('UPDATE users SET last_track_id = ? WHERE last_track_id = ?', [keepId, dropId]);

                        await pool.execute('DELETE FROM tracks WHERE id = ?', [dropId]);
                        console.log(`✅ [Deduplication] Eliminada pista duplicada ID ${dropId} (conservada ID ${keepId})`);
                    } catch (dropErr: any) {
                        console.warn(`⚠️ [Deduplication] Error eliminando duplicado ID ${dropId}:`, dropErr?.message);
                    }
                }
            }
        }
    } catch (dedupErr: any) {
        console.error('[DB] Error ejecutando auto-limpieza de duplicados:', dedupErr?.message);
    }

    setTimeout(backfillTrackMetadata, 4000);
}).catch(err => {
    console.error('[DB] Error verificando/agregando columnas a tracks:', err);
});


const authenticateBot = (req: any, res: Response, next: NextFunction) => {
    const authHeader = req.headers['authorization'];
    const apiKeyHeader = req.headers['x-api-key'] || req.query.api_key;
    const bearerToken = authHeader && (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : (authHeader.startsWith('bearer ') ? authHeader.slice(7) : authHeader));

    if (isServiceApiKey(apiKeyHeader as string) || isServiceApiKey(bearerToken)) {
        req.user = { userId: 0, username: 'DiscordBot', role: 'admin', isBot: true };
        return next();
    }
    return res.status(401).json({ error: "Unauthorized: Invalid or missing X-Api-Key" });
};

const authenticateToken = (req: any, res: Response, next: NextFunction) => {
    const authHeader = req.headers['authorization'];
    const apiKeyHeader = req.headers['x-api-key'] || req.query.api_key;
    const bearerToken = authHeader && (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : (authHeader.startsWith('bearer ') ? authHeader.slice(7) : authHeader));

    // 1. Verificar si es una API Key de servicio (ej. bot de Discord)
    if (isServiceApiKey(apiKeyHeader as string) || isServiceApiKey(bearerToken)) {
        req.user = { userId: 0, username: 'DiscordBot', role: 'admin', isBot: true };
        return next();
    }

    const token = bearerToken;
    if (!token) return res.status(401).json({ error: "No token." });
    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
        if (err) {
            const isExpired = err?.name === 'TokenExpiredError';
            return res.status(401).json({
                error: isExpired ? "Session expired." : "Invalid session.",
                code: isExpired ? "TOKEN_EXPIRED" : "TOKEN_INVALID"
            });
        }
        req.user = user;
        next();
    });
};

// Solo borra un archivo de disco si ninguna otra canción en la BD lo sigue referenciando
const unlinkTrackAssetIfUnused = async (dbPath: string | null | undefined, excludeTrackId?: string | number): Promise<boolean> => {
    if (!dbPath) return false;
    try {
        const filename = path.basename(dbPath.split('?')[0]);
        if (!filename || /^default[-_\s]?cover\./i.test(filename)) return false;
        const likePattern = `%/${filename}`;
        const [rows]: any = await pool.execute(
            'SELECT COUNT(*) as cnt FROM tracks WHERE id != ? AND (file_path = ? OR file_path LIKE ? OR cover_path = ? OR cover_path LIKE ? OR animated_cover_path = ? OR animated_cover_path LIKE ?)',
            [excludeTrackId ?? -1, `/uploads/${filename}`, likePattern, `/uploads/${filename}`, likePattern, `/uploads/${filename}`, likePattern]
        );
        if ((rows[0]?.cnt ?? 0) > 0) {
            return false; // Sigue en uso por otra canción (ej. portada compartida de álbum)
        }
        const diskPath = resolveDiskPath(dbPath);
        if (diskPath && fs.existsSync(diskPath)) {
            try { fs.unlinkSync(diskPath); } catch {}
        }
        if (isB2Configured()) {
            deleteFromB2(filename).catch(() => {});
        }
        return true;
    } catch (e) {
        console.error("Error checking/deleting asset:", e);
    }
    return false;
};

const deleteTrackFiles = async (trackId: string) => {
    try {
        const [rows]: any = await pool.execute('SELECT file_path, cover_path, animated_cover_path FROM tracks WHERE id = ?', [trackId]);
        if (rows[0]) {
            const track = rows[0];
            await unlinkTrackAssetIfUnused(track.file_path, trackId);
            await unlinkTrackAssetIfUnused(track.cover_path, trackId);
            await unlinkTrackAssetIfUnused(track.animated_cover_path, trackId);
        }
    } catch (e) { console.error("Cleanup failed", e); }
};

// --- AUTH ---

const isCapacitorApp = (req: Request) => {

    return req.headers.origin === 'https://localhost';

};



const authRateBuckets = new Map<string, { count: number; resetAt: number }>();
const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const AUTH_RATE_MAX_ATTEMPTS = 25;

const authRateLimiter = (req: Request, res: Response, next: NextFunction) => {
    const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();
    const now = Date.now();
    const entry = authRateBuckets.get(ip);
    if (!entry || entry.resetAt <= now) {
        authRateBuckets.set(ip, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
        if (authRateBuckets.size > 5000) {
            for (const [k, v] of authRateBuckets) {
                if (v.resetAt <= now) authRateBuckets.delete(k);
            }
        }
        return next();
    }
    if (entry.count >= AUTH_RATE_MAX_ATTEMPTS) {
        return res.status(429).json({ error: "Demasiados intentos. Espera unos minutos antes de volver a intentarlo." });
    }
    entry.count++;
    return next();
};

app.post('/api/auth/register', authRateLimiter, async (req: Request, res: Response) => {

    const { username, email, password, turnstileToken } = req.body;



    try {

        if (!isCapacitorApp(req)) {

            const verification = await axios.post(

                "https://challenges.cloudflare.com/turnstile/v0/siteverify",

                new URLSearchParams({

                    secret: process.env.TURNSTILE_SECRET!,

                    response: turnstileToken,

                    remoteip: req.ip as string

                }),

                {

                    headers: {

                        "Content-Type": "application/x-www-form-urlencoded"

                    }

                }

            );



            if (!verification.data.success) {

                return res.status(400).json({ error: "Captcha failed." });

            }

        }



        const hashedPassword = await bcrypt.hash(password, 10);



        await pool.execute(

            'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',

            [username, email, hashedPassword]

        );



        res.status(201).json({ message: "Success" });



    } catch (error) {

        res.status(400).json({ error: "User exists" });

    }

});



app.post('/api/auth/login', authRateLimiter, async (req: Request, res: Response) => {

    const { email, password, turnstileToken } = req.body;



    try {

        if (!isCapacitorApp(req)) {

            const verification = await axios.post(

                "https://challenges.cloudflare.com/turnstile/v0/siteverify",

                new URLSearchParams({

                    secret: process.env.TURNSTILE_SECRET!,

                    response: turnstileToken,

                    remoteip: req.ip as string

                }),

                {

                    headers: {

                        "Content-Type": "application/x-www-form-urlencoded"

                    }

                }

            );



            if (!verification.data.success) {

                return res.status(400).json({ error: "Captcha failed." });

            }

        }



        const [rows]: any = await pool.execute(

            'SELECT * FROM users WHERE email = ?',

            [email]

        );



        const user = rows[0];



        if (user && await bcrypt.compare(password, user.password_hash)) {

            const token = signUserToken(user);



            res.json({

                token,

                username: user.username,

                role: user.role,

                userId: user.id,

                profile_pic_path: user.profile_pic_path,

                custom_bg_path: user.custom_bg_path

            });

        } else {

            res.status(401).json({ error: "Invalid credentials" });

        }



    } catch (error) {

        res.status(500).json({ error: "Server error" });

    }

});

app.post('/api/auth/refresh', authenticateToken, async (req: any, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId || userId === 0) {
            return res.status(401).json({ error: "Invalid session.", code: "TOKEN_INVALID" });
        }
        const [rows]: any = await pool.execute(
            'SELECT id, username, role, profile_pic_path, custom_bg_path FROM users WHERE id = ? LIMIT 1',
            [userId]
        );
        const user = rows?.[0];
        if (!user) {
            return res.status(401).json({ error: "User not found.", code: "TOKEN_INVALID" });
        }
        const token = signUserToken(user);
        return res.json({
            token,
            username: user.username,
            role: user.role,
            userId: user.id,
            profile_pic_path: user.profile_pic_path,
            custom_bg_path: user.custom_bg_path
        });
    } catch (error) {
        console.error("Error refreshing auth token:", error);
        return res.status(500).json({ error: "Server error" });
    }
});



// --- APP AUTO-UPDATER ENDPOINTS ---

// 1. Consulta pública de la versión más reciente de la app
app.get(['/api/app/version', '/api/version'], async (req: Request, res: Response) => {
    try {
        const candidates = [
            path.join(ROOT_DIR, 'public', 'version.json'),
            path.join(ROOT_DIR, 'version.json'),
            path.join(DIST_DIR, 'version.json'),
            path.join(uploadDir, 'version.json')
        ];
        let versionData: any = null;
        for (const file of candidates) {
            if (fs.existsSync(file)) {
                try {
                    versionData = JSON.parse(fs.readFileSync(file, 'utf8'));
                    break;
                } catch (parseErr) {
                    console.error('Error parsing version file:', parseErr);
                }
            }
        }

        if (!versionData) {
            versionData = {
                platform: "android",
                latestVersion: "1.0.4",
                versionCode: 5,
                releaseNotes: "• Selector responsivo de 1 a 3 columnas para explorar canciones y álbumes en móvil.\n• Reactividad total al tono de acento: Aura DJ, divisor de 0 dB en ecualizador, deslizador de preamp, crossfade e icono de moderación.",
                downloadUrl: `${req.protocol}://${req.get('host')}/download/aura-latest.apk?v=1.0.4`,
                mandatory: false,
                publishedAt: new Date().toISOString()
            };
        }

        const currentParam = String(req.query.current || req.query.currentVersion || '').trim();
        if (currentParam && Array.isArray(versionData.history)) {
            const isNewer = (latest: string, curr: string) => {
                const pL = latest.replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
                const pC = curr.replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
                for (let i = 0; i < Math.max(pL.length, pC.length); i++) {
                    const l = pL[i] || 0;
                    const c = pC[i] || 0;
                    if (l > c) return true;
                    if (l < c) return false;
                }
                return false;
            };

            const relevant = versionData.history
                .filter((item: any) => isNewer(item.version, currentParam))
                .sort((a: any, b: any) => (isNewer(a.version, b.version) ? -1 : 1));

            if (relevant.length === 1) {
                versionData.releaseNotes = relevant[0].notes;
            } else if (relevant.length > 1) {
                versionData.releaseNotes = relevant
                    .map((item: any) => `✨ Versión v${item.version}:\n${item.notes}`)
                    .join('\n\n');
            }
        }

        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        return res.json(versionData);
    } catch (e: any) {
        console.error("Error al obtener versión de la app:", e);
        res.status(500).json({ error: "No se pudo consultar la versión" });
    }
});

// 2. Landing page amigable y descarga directa del APK de Android
app.get(['/download', '/descargar'], (req: Request, res: Response) => {
    const accept = (req.headers.accept || '').toLowerCase();
    // Si la petición viene de curl o pide explícitamente el APK, redirigir al binario
    if (accept.includes('application/vnd.android.package-archive')) {
        return res.redirect('/download/aura-latest.apk');
    }

    let version = '1.0.4';
    try {
        const vPath = path.join(ROOT_DIR, 'version.json');
        if (fs.existsSync(vPath)) {
            const vData = JSON.parse(fs.readFileSync(vPath, 'utf8'));
            if (vData.latestVersion) version = vData.latestVersion;
        }
    } catch {}

    const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Descargar Aura Music para Android</title>
  
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: #09090b;
      color: #fafafa;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 20px;
    }
    .card {
      background: #121215;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 28px;
      max-width: 440px;
      width: 100%;
      padding: 32px 24px;
      box-shadow: 0 25px 60px rgba(0,0,0,0.8), 0 0 40px rgba(242, 125, 38, 0.15);
      text-align: center;
      position: relative;
      overflow: hidden;
    }
    .glow {
      position: absolute;
      top: -60px;
      left: 50%;
      transform: translateX(-50%);
      width: 200px;
      height: 200px;
      background: radial-gradient(circle, rgba(242, 125, 38, 0.3) 0%, transparent 70%);
      pointer-events: none;
    }
    .badge {
      display: inline-block;
      padding: 4px 14px;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 700;
      background: rgba(242, 125, 38, 0.15);
      color: #F27D26;
      border: 1px solid rgba(242, 125, 38, 0.3);
      margin-bottom: 16px;
    }
    h1 {
      font-size: 26px;
      font-weight: 800;
      letter-spacing: -0.5px;
      margin-bottom: 8px;
      background: linear-gradient(135deg, #ffffff 40%, #a1a1aa 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    p.desc {
      color: #a1a1aa;
      font-size: 14px;
      line-height: 1.5;
      margin-bottom: 24px;
    }
    .btn {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      width: 100%;
      padding: 16px 24px;
      border-radius: 18px;
      font-size: 16px;
      font-weight: 700;
      color: #ffffff;
      background: linear-gradient(135deg, #f59e0b, #F27D26, #ef4444);
      text-decoration: none;
      box-shadow: 0 10px 25px rgba(242, 125, 38, 0.35);
      transition: transform 0.15s ease, filter 0.15s ease;
    }
    .btn:active { transform: scale(0.98); }
    .auto-notice {
      margin-top: 14px;
      font-size: 12px;
      color: #71717a;
    }
    .steps {
      margin-top: 28px;
      padding-top: 20px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      text-align: left;
    }
    .step-title {
      font-size: 13px;
      font-weight: 700;
      color: #e4e4e7;
      margin-bottom: 12px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .step-item {
      display: flex;
      gap: 12px;
      margin-bottom: 12px;
      font-size: 13px;
      color: #a1a1aa;
      line-height: 1.4;
    }
    .step-num {
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.1);
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 11px;
      flex-shrink: 0;
      margin-top: 2px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="glow"></div>
    <span class="badge">Aura Music v${version} (Android)</span>
    <h1>Descarga Oficial APK</h1>
    <p class="desc">La última versión con panel de personalización avanzado, estilos de reproductor y mayor velocidad.</p>
    <a href="/download/aura-latest.apk?v=${version}&t=${Date.now()}" class="btn" id="dlBtn" download="aura-latest.apk">
      <span>⬇️ Descargar APK (6.6 MB)</span>
    </a>
    <p class="auto-notice" id="timerNotice">La descarga comenzará automáticamente en 2 segundos...</p>
    
    <div class="steps">
      <div class="step-title">Pasos para instalar</div>
      <div class="step-item">
        <span class="step-num">1</span>
        <span>Pulsa el botón de descarga si tu navegador no ha iniciado la descarga.</span>
      </div>
      <div class="step-item">
        <span class="step-num">2</span>
        <span>Si Android te muestra <em>"¿Quieres descargar este archivo?"</em> o aviso de app externa, selecciona <strong>Descargar de todos modos</strong>.</span>
      </div>
      <div class="step-item">
        <span class="step-num">3</span>
        <span>Abre la barra de notificaciones y pulsa <strong>aura-latest.apk</strong> para actualizar tu app sin perder datos.</span>
      </div>
    </div>
  </div>
  <script>
    setTimeout(function() {
      try {
        var n = document.getElementById('timerNotice');
        if (n) n.innerText = 'Iniciando descarga... Si no aparece, pulsa el botón naranja.';
        var ifr = document.createElement('iframe');
        ifr.style.display = 'none';
        ifr.src = '/download/aura-latest.apk?v=' + encodeURIComponent('${version}') + '&t=' + Date.now();
        document.body.appendChild(ifr);
      } catch (e) {
        var n2 = document.getElementById('timerNotice');
        if (n2) n2.innerText = 'Pulsa el botón naranja arriba para descargar.';
      }
    }, 500);
  </script>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    return res.send(html);
});

// 2.1 Descarga directa del archivo binario APK
app.get(['/download/aura-latest.apk', '/download/aura-v:ver.apk', '/download/app-release.apk', '/api/app/download'], async (req: Request, res: Response) => {
    try {
        const apkCandidates = [
            path.join(uploadDir, 'aura-latest.apk'),
            path.join(uploadDir, 'app-release.apk'),
            path.join(ROOT_DIR, 'public', 'aura-latest.apk'),
            path.join(DIST_DIR, 'aura-latest.apk'),
            path.join(ROOT_DIR, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')
        ];

        for (const file of apkCandidates) {
            const resolvedPath = path.resolve(file);
            if (fs.existsSync(resolvedPath)) {
                const stat = fs.statSync(resolvedPath);
                if (stat.isFile() && stat.size > 1000000) {
                    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
                    res.setHeader('Content-Disposition', 'attachment; filename="aura-latest.apk"');
                    res.setHeader('Content-Length', stat.size);
                    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
                    res.setHeader('Accept-Ranges', 'bytes');
                    return res.sendFile(resolvedPath, (err) => {
                        if (err && !res.headersSent) {
                            console.error('[Download APK] Error enviando archivo:', err);
                            res.status(500).send('Error enviando el archivo APK.');
                        }
                    });
                }
            }
        }

        if (isB2Configured()) {
            const b2Obj = await getB2ObjectStream('aura-latest.apk');
            if (b2Obj && b2Obj.stream) {
                res.setHeader('Content-Type', 'application/vnd.android.package-archive');
                res.setHeader('Content-Disposition', 'attachment; filename="aura-latest.apk"');
                if (b2Obj.contentLength !== undefined) {
                    res.setHeader('Content-Length', b2Obj.contentLength);
                }
                res.setHeader('Cache-Control', 'public, max-age=60');
                res.setHeader('Accept-Ranges', 'bytes');
                b2Obj.stream.on('error', (err) => {
                    console.error('[Download APK] Error en stream B2:', err);
                    if (!res.headersSent) res.status(500).end();
                });
                return b2Obj.stream.pipe(res);
            }
        }

        return res.status(404).send("El instalador APK de la actualización aún no está disponible en el servidor.");
    } catch (e: any) {
        console.error("Error al servir el APK de actualización:", e);
        res.status(500).send("Error interno al descargar el APK.");
    }
});

// 3. Endpoint administrativo para actualizar la información de versión
app.post('/api/admin/app/version', authenticateToken, async (req: any, res: Response) => {
    if (req.user?.role !== 'admin') {
        return res.status(403).json({ error: "Acceso denegado: solo administradores" });
    }
    const { latestVersion, releaseNotes, mandatory, versionCode, downloadUrl } = req.body;
    if (!latestVersion) {
        return res.status(400).json({ error: "latestVersion es requerido" });
    }
    try {
        const versionData = {
            platform: "android",
            latestVersion: String(latestVersion).trim(),
            versionCode: versionCode ? Number(versionCode) : 1,
            releaseNotes: String(releaseNotes || "Novedades y mejoras de rendimiento.").trim(),
            downloadUrl: downloadUrl || `${req.protocol}://${req.get('host')}/download/aura-latest.apk`,
            mandatory: Boolean(mandatory),
            publishedAt: new Date().toISOString()
        };
        const dest = path.join(uploadDir, 'version.json');
        fs.writeFileSync(dest, JSON.stringify(versionData, null, 2), 'utf8');
        res.json({ success: true, versionData });
    } catch (e: any) {
        res.status(500).json({ error: e.message || "Error al actualizar versión" });
    }
});

// --- TRACKS (Con Soporte para Likes) ---

app.get('/api/tracks', async (req: any, res: Response) => { 
    const s = req.query.status || 'approved';
    const authHeader = req.headers['authorization'];
    const apiKeyHeader = req.headers['x-api-key'] || req.query.api_key;
    const bearerToken = authHeader && (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : (authHeader.startsWith('bearer ') ? authHeader.slice(7) : authHeader));

    let userId = null;
    if (isServiceApiKey(apiKeyHeader as string) || isServiceApiKey(bearerToken)) {
        userId = 0;
    } else if (bearerToken) {
        try { const decoded: any = jwt.verify(bearerToken, JWT_SECRET); userId = decoded.userId; } catch(e) {}
    }

    const q = req.query.q ? String(req.query.q).trim() : null;
    const limit = req.query.limit ? Math.max(1, Math.min(Number(req.query.limit) || 100, 1000)) : null;
    const genre = req.query.genre ? String(req.query.genre).trim() : null;
    const album = req.query.album ? String(req.query.album).trim() : null;
    const artist = req.query.artist ? String(req.query.artist).trim() : null;

    try { 
        let query = userId !== null
            ? `
            SELECT t.id, t.title, t.artist, t.album, t.file_path, t.cover_path, t.animated_cover_path,
                   t.added_by, t.status, t.format, t.tabs_url, t.video_url, t.track_number, t.duration, t.genre, t.created_at,
                   IF(ul.track_id IS NOT NULL, 1, 0) as is_liked
            FROM tracks t
            LEFT JOIN user_likes ul ON ul.track_id = t.id AND ul.user_id = ?
            WHERE t.status = ?
            `
            : `
            SELECT t.id, t.title, t.artist, t.album, t.file_path, t.cover_path, t.animated_cover_path,
                   t.added_by, t.status, t.format, t.tabs_url, t.video_url, t.track_number, t.duration, t.genre, t.created_at,
                   0 as is_liked
            FROM tracks t
            WHERE t.status = ?
            `;
        const params: any[] = userId !== null ? [userId, s] : [s];

        if (q) {
            query += ` AND (t.title LIKE ? OR t.artist LIKE ? OR t.album LIKE ?)`;
            params.push(`%${q}%`, `%${q}%`, `%${q}%`);
        }
        if (genre) {
            query += ` AND t.genre = ?`;
            params.push(genre);
        }
        if (album) {
            query += ` AND t.album = ?`;
            params.push(album);
        }
        if (artist) {
            query += ` AND t.artist LIKE ?`;
            params.push(`%${artist}%`);
        }

        query += ` ORDER BY t.album ASC, t.track_number ASC`;

        if (limit) {
            query += ` LIMIT ${limit}`;
        }

        const [t]: any = await pool.execute(query, params);

        const baseUrl = getRequestBaseUrl(req);
        const enriched = t.map(({ lyrics, lore_data, ...item }: any) => ({
            ...item,
            duration: item.duration !== null && item.duration !== undefined ? Number(item.duration) : null,
            genre: item.genre || null,
            track_number: item.track_number !== null && item.track_number !== undefined ? Number(item.track_number) : null,
            audio_url: item.file_path ? `${baseUrl}${item.file_path}` : null,
            cover_url: item.cover_path ? `${baseUrl}${item.cover_path}` : null,
            stream_url: `${baseUrl}/api/tracks/${item.id}/stream`
        }));

        res.json(enriched); 
    } catch (e) { 
        console.error("Error in GET /api/tracks:", e); 
        res.status(500).json({ error: "Error loading tracks" }); 
    } 
});



app.post('/api/tracks', authenticateToken, upload.fields([{ name: 'audio' }, { name: 'cover' }]), async (req: any, res: Response) => {
    const { title, artist, album, tabs_url, track_number, video_url, cover_url } = req.body;
    if (!req.files?.['audio']) return res.status(400).json({ error: "No audio" });

    let downloadedCoverFile: string | null = null;

    // Si algo falla, borrar los archivos que multer o la descarga remota ya guardo en disco
    const cleanupUploaded = () => {
        for (const field of ['audio', 'cover']) {
            const f = req.files?.[field]?.[0];
            if (f?.path && fs.existsSync(f.path)) {
                try { fs.unlinkSync(f.path); } catch {}
            }
        }
        if (downloadedCoverFile && fs.existsSync(downloadedCoverFile)) {
            try { fs.unlinkSync(downloadedCoverFile); } catch {}
        }
    };

    try {
        const format = path.extname(req.files['audio'][0].originalname).includes('flac') ? 'flac' : 'mp3';
        const initialStatus = (req.user.role === 'admin' || req.user.role === 'moderator') ? 'approved' : 'pending';

        let coverPath: string | null = null;
        if (req.files?.['cover']?.[0]) {
            coverPath = `/uploads/${req.files['cover'][0].filename}`;
        } else if (cover_url && typeof cover_url === 'string' && cover_url.startsWith('http')) {
            try {
                const imgRes = await axios.get(cover_url, {
                    responseType: 'arraybuffer',
                    timeout: 10000,
                    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
                });
                const filename = `cover_${Date.now()}_${Math.round(Math.random() * 1e9)}.jpg`;
                if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
                downloadedCoverFile = path.join(uploadDir, filename);
                fs.writeFileSync(downloadedCoverFile, Buffer.from(imgRes.data));
                coverPath = `/uploads/${filename}`;
            } catch (coverErr) {
                console.warn("No se pudo descargar la portada remota en el servidor:", coverErr);
            }
        }

        let duration: number | null = null;
        let genre: string | null = req.body.genre ? String(req.body.genre).trim() : null;

        try {
            const mm: any = await import('music-metadata');
            const audioPath = req.files['audio'][0].path;
            const audioMeta = await mm.parseFile(audioPath, { skipCovers: true });
            if (audioMeta?.format?.duration) {
                duration = Math.round(audioMeta.format.duration * 100) / 100;
            }
            if (!genre && audioMeta?.common?.genre && audioMeta.common.genre.length > 0) {
                genre = String(audioMeta.common.genre[0]).slice(0, 255);
            }
        } catch (mmErr) {
            console.warn("No se pudo extraer metadata/duración del archivo de audio:", mmErr);
        }

        // Comprobar si ya existe una pista idéntica subida recientemente (< 2 horas) por este usuario
        // (por ejemplo si el cliente sufrió un timeout de red pero el servidor la procesó)
        const cleanTitle = String(title || '').trim();
        const cleanArtist = String(artist || '').trim();
        const cleanAlbum = album ? String(album).trim() : null;
        const parsedTrackNum = track_number !== undefined && track_number !== null && track_number !== '' ? parseInt(String(track_number), 10) : null;

        const [existingTracks]: any = await pool.execute(
            `SELECT id, file_path FROM tracks 
             WHERE added_by = ? 
               AND LOWER(TRIM(title)) = LOWER(?)
               AND LOWER(TRIM(artist)) = LOWER(?)
               AND (
                 (? IS NOT NULL AND album IS NOT NULL AND LOWER(TRIM(album)) = LOWER(?))
                 OR (? IS NULL AND (album IS NULL OR album = ''))
               )
               AND (
                 (? IS NOT NULL AND track_number IS NOT NULL AND track_number = ?)
                 OR (? IS NULL AND track_number IS NULL)
               )
               AND created_at >= NOW() - INTERVAL 2 HOUR
             ORDER BY id DESC LIMIT 1`,
            [
                req.user.userId,
                cleanTitle,
                cleanArtist,
                cleanAlbum, cleanAlbum,
                cleanAlbum,
                parsedTrackNum, parsedTrackNum,
                parsedTrackNum
            ]
        );

        if (existingTracks && existingTracks.length > 0) {
            console.log(`ℹ️ [Upload] Pista ya existente detectada (ID ${existingTracks[0].id}) para "${cleanTitle}". Evitando duplicado.`);
            cleanupUploaded();
            return res.status(200).json({ id: existingTracks[0].id, alreadyExists: true });
        }

        let insertedTrackId: number | null = null;
        try {
            const [result]: any = await pool.execute(
                'INSERT INTO tracks (title, artist, album, file_path, cover_path, added_by, status, format, tabs_url, video_url, track_number, duration, genre) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [title, artist, album, `/uploads/${req.files['audio'][0].filename}`, coverPath, req.user.userId, initialStatus, format, tabs_url || null, video_url || null, parsedTrackNum, duration, genre]
            );
            insertedTrackId = result.insertId;

            // Subir directamente a Backblaze B2 y limpiar el archivo temporal local
            if (isB2Configured()) {
                const aFile = req.files['audio'][0];
                await syncFileToB2(aFile.filename, aFile.path, aFile.mimetype, aFile.size);
                if (req.files?.['cover']?.[0]) {
                    const cFile = req.files['cover'][0];
                    await syncFileToB2(cFile.filename, cFile.path, cFile.mimetype, cFile.size);
                } else if (downloadedCoverFile && fs.existsSync(downloadedCoverFile)) {
                    await syncFileToB2(path.basename(downloadedCoverFile), downloadedCoverFile, 'image/jpeg');
                }
            } else {
                console.warn(`⚠️ [Upload] Backblaze B2 no está configurado en .env. La pista "${title}" se guardó únicamente en el disco local (${uploadDir}).`);
            }

            return res.status(201).json({ id: insertedTrackId });
        } catch (innerErr) {
            // Revertir atómicamente la inserción en la base de datos si la sincronización con B2 o procesamiento falla
            if (insertedTrackId) {
                try {
                    await pool.execute('DELETE FROM tracks WHERE id = ?', [insertedTrackId]);
                    console.log(`🧹 [Upload] Revertida inserción en DB para track ID ${insertedTrackId} tras fallo en procesamiento/sincronización B2.`);
                } catch (cleanupDbErr) {
                    console.error(`Error revirtiendo inserción de track ID ${insertedTrackId}:`, cleanupDbErr);
                }
            }
            throw innerErr;
        }
    } catch (e) {
        console.error("Error uploading track:", e);
        cleanupUploaded();
        res.status(500).json({ error: "Error guardando la pista en la base de datos." });
    }
});

// Endpoint para verificar si una pista ya fue registrada recientemente por este usuario
// Evita falsos errores cuando la conexión del cliente o Cloudflare corta la respuesta antes de recibirla
app.get('/api/tracks/verify', authenticateToken, async (req: any, res: Response) => {
    const { title, artist, album, track_number } = req.query;
    if (!title || !artist) {
        return res.status(400).json({ error: "title y artist son requeridos" });
    }
    try {
        const cleanTitle = String(title).trim();
        const cleanArtist = String(artist).trim();
        const cleanAlbum = album ? String(album).trim() : null;
        const parsedTrackNum = track_number !== undefined && track_number !== null && track_number !== '' ? parseInt(String(track_number), 10) : null;

        const [rows]: any = await pool.execute(
            `SELECT id, title, artist, album, track_number, file_path 
             FROM tracks 
             WHERE added_by = ? 
               AND LOWER(TRIM(title)) = LOWER(?)
               AND LOWER(TRIM(artist)) = LOWER(?)
               AND (
                 (? IS NOT NULL AND album IS NOT NULL AND LOWER(TRIM(album)) = LOWER(?))
                 OR (? IS NULL AND (album IS NULL OR album = ''))
               )
               AND (
                 (? IS NOT NULL AND track_number IS NOT NULL AND track_number = ?)
                 OR (? IS NULL AND track_number IS NULL)
               )
               AND created_at >= NOW() - INTERVAL 2 HOUR
             ORDER BY id DESC LIMIT 1`,
            [
                req.user.userId,
                cleanTitle,
                cleanArtist,
                cleanAlbum, cleanAlbum,
                cleanAlbum,
                parsedTrackNum, parsedTrackNum,
                parsedTrackNum
            ]
        );

        if (rows && rows.length > 0) {
            return res.json({ exists: true, id: rows[0].id });
        }
        return res.json({ exists: false });
    } catch (err: any) {
        console.error("Error verificando track:", err);
        return res.status(500).json({ error: "Error verificando estado de la pista" });
    }
});

// ==========================================
// BOT DE DISCORD & VINCULACIÓN DE USUARIOS
// ==========================================

// 1. POST /api/bot/link con { discord_id, discord_username } -> { code, url, expires_at }
app.post('/api/bot/link', authenticateBot, async (req: Request, res: Response) => {
    try {
        const { discord_id, discord_username } = req.body || {};
        if (!discord_id) {
            return res.status(400).json({ error: "discord_id is required" });
        }

        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let part1 = '';
        let part2 = '';
        for (let i = 0; i < 4; i++) part1 += chars.charAt(Math.floor(Math.random() * chars.length));
        for (let i = 0; i < 4; i++) part2 += chars.charAt(Math.floor(Math.random() * chars.length));
        const code = `${part1}-${part2}`;

        const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutos

        await pool.execute(
            'INSERT INTO discord_link_codes (code, discord_id, discord_username, status, expires_at) VALUES (?, ?, ?, ?, ?)',
            [code, String(discord_id), discord_username ? String(discord_username) : null, 'pending', expiresAt]
        );

        const baseUrl = getRequestBaseUrl(req);
        const url = `${baseUrl}/link?code=${code}`;

        res.json({
            code,
            url,
            expires_at: expiresAt.toISOString()
        });
    } catch (e) {
        console.error("Error in POST /api/bot/link:", e);
        res.status(500).json({ error: "Error generating link code" });
    }
});

// 2. GET /api/bot/link/:code -> { status: "pending" | "linked" | "expired", user?: { id, username } }
app.get('/api/bot/link/:code', authenticateBot, async (req: Request, res: Response) => {
    try {
        const code = String(req.params.code).trim().toUpperCase();
        const [rows]: any = await pool.execute(
            'SELECT d.*, u.username FROM discord_link_codes d LEFT JOIN users u ON d.user_id = u.id WHERE d.code = ? LIMIT 1',
            [code]
        );

        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Code not found" });
        }

        const linkData = rows[0];
        const isExpired = new Date(linkData.expires_at).getTime() < Date.now();

        if (linkData.status === 'linked' && linkData.user_id) {
            return res.json({
                status: 'linked',
                user: {
                    id: linkData.user_id,
                    username: linkData.username
                }
            });
        }

        if (isExpired || linkData.status === 'expired') {
            return res.json({ status: 'expired' });
        }

        return res.json({ status: 'pending' });
    } catch (e) {
        console.error("Error in GET /api/bot/link/:code:", e);
        res.status(500).json({ error: "Error checking link status" });
    }
});

// 3. GET /api/link-info?code=... (información pública del código para la web)
app.get('/api/link-info', async (req: Request, res: Response) => {
    try {
        const code = String(req.query.code || '').trim().toUpperCase();
        if (!code) return res.status(400).json({ error: "code query parameter is required" });

        const [rows]: any = await pool.execute(
            'SELECT code, discord_username, status, expires_at FROM discord_link_codes WHERE code = ? LIMIT 1',
            [code]
        );

        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Código de vinculación no encontrado" });
        }

        const row = rows[0];
        const isExpired = new Date(row.expires_at).getTime() < Date.now();
        const currentStatus = isExpired ? 'expired' : row.status;

        res.json({
            code: row.code,
            discord_username: row.discord_username,
            status: currentStatus,
            expires_at: row.expires_at
        });
    } catch (e) {
        console.error("Error in GET /api/link-info:", e);
        res.status(500).json({ error: "Error checking link info" });
    }
});

// 4. POST /api/link-confirm (usuario logueado confirma vinculación con su cuenta de Aura)
app.post('/api/link-confirm', authenticateToken, async (req: any, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId || userId === 0) {
            return res.status(400).json({ error: "Debes iniciar sesión con tu cuenta de usuario para vincular Discord" });
        }

        const { code } = req.body || {};
        if (!code) return res.status(400).json({ error: "Falta el código de vinculación" });

        const cleanCode = String(code).trim().toUpperCase();
        const [rows]: any = await pool.execute(
            'SELECT * FROM discord_link_codes WHERE code = ? LIMIT 1',
            [cleanCode]
        );

        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Código no encontrado" });
        }

        const linkData = rows[0];
        if (new Date(linkData.expires_at).getTime() < Date.now()) {
            return res.status(400).json({ error: "Este código ha caducado. Vuelve a escribir /link en Discord." });
        }

        if (linkData.status === 'linked') {
            return res.status(400).json({ error: "Este código ya ha sido utilizado." });
        }

        // Desvincular de cualquier otra cuenta previa que tuviese este discord_id
        await pool.execute('UPDATE users SET discord_id = NULL, discord_username = NULL WHERE discord_id = ?', [linkData.discord_id]);

        // Vincular a la cuenta actual
        await pool.execute(
            'UPDATE users SET discord_id = ?, discord_username = ? WHERE id = ?',
            [linkData.discord_id, linkData.discord_username, userId]
        );

        // Marcar el código como vinculado
        await pool.execute(
            'UPDATE discord_link_codes SET status = "linked", user_id = ? WHERE code = ?',
            [userId, cleanCode]
        );

        res.json({
            success: true,
            message: "¡Cuenta de Discord vinculada con éxito!",
            discord_username: linkData.discord_username
        });
    } catch (e) {
        console.error("Error in POST /api/link-confirm:", e);
        res.status(500).json({ error: "Error confirmando vinculación" });
    }
});

// 5. POST /api/bot/plays con { plays: [{ discord_id, track_id, title, artist, album, ms, played_at }] }
app.post('/api/bot/plays', authenticateBot, async (req: Request, res: Response) => {
    try {
        const { plays } = req.body || {};
        if (!Array.isArray(plays)) {
            return res.status(400).json({ error: "plays must be an array" });
        }

        let saved = 0;
        const unlinkedSet = new Set<string>();
        const userCache = new Map<string, number | null>();

        for (const p of plays) {
            if (!p || !p.discord_id) continue;
            const discordId = String(p.discord_id);

            let userId = userCache.get(discordId);
            if (userId === undefined) {
                const [uRows]: any = await pool.execute('SELECT id FROM users WHERE discord_id = ? LIMIT 1', [discordId]);
                if (uRows && uRows.length > 0) {
                    userId = uRows[0].id;
                    userCache.set(discordId, userId);
                } else {
                    userId = null;
                    userCache.set(discordId, null);
                }
            }

            if (!userId) {
                unlinkedSet.add(discordId);
                continue;
            }

            const cleanMs = Math.max(1000, Number(p.ms) || 0);
            const playedAt = p.played_at ? new Date(p.played_at) : new Date();

            await pool.execute(
                'INSERT INTO listen_pings (user_id, track_id, title, artist, album, ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [
                    userId,
                    p.track_id || null,
                    String(p.title || 'Unknown').slice(0, 255),
                    String(p.artist || 'Unknown').slice(0, 255),
                    p.album ? String(p.album).slice(0, 255) : null,
                    cleanMs,
                    playedAt
                ]
            );
            saved++;
        }

        res.json({
            saved,
            unlinked: Array.from(unlinkedSet)
        });
    } catch (e) {
        console.error("Error in POST /api/bot/plays:", e);
        res.status(500).json({ error: "Error saving bot plays" });
    }
});

// 6. GET /api/bot/users/:discord_id?period=30d|year|all
app.get('/api/bot/users/:discord_id', authenticateBot, async (req: Request, res: Response) => {
    try {
        const discordId = String(req.params.discord_id);
        const [uRows]: any = await pool.execute(
            'SELECT id, username, profile_pic_path, role FROM users WHERE discord_id = ? LIMIT 1',
            [discordId]
        );

        if (!uRows || uRows.length === 0) {
            return res.status(404).json({ error: "User not linked" });
        }

        const user = uRows[0];
        const period = String(req.query.period || req.query.range || '30d').toLowerCase();
        const wherePeriod =
            period === 'year' ? 'YEAR(created_at) = YEAR(NOW())' :
            period === 'all' ? '1=1' :
            'created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)';

        const [likesRows]: any = await pool.execute('SELECT COUNT(*) as count FROM user_likes WHERE user_id = ?', [user.id]);
        const [playlistsRows]: any = await pool.execute('SELECT COUNT(*) as count FROM playlists WHERE owner_id = ?', [user.id]);
        const [uploadsRows]: any = await pool.execute('SELECT COUNT(*) as count FROM tracks WHERE added_by = ?', [user.id]);

        const [totalsRows]: any = await pool.execute(
            `SELECT COALESCE(SUM(ms),0) AS totalMs, COUNT(DISTINCT track_id) AS distinctTracks
             FROM listen_pings WHERE user_id = ? AND ${wherePeriod}`,
            [user.id]
        );

        const [topTracks]: any = await pool.execute(
            `SELECT title, artist, SUM(ms) AS totalMs, COUNT(*) AS plays
             FROM listen_pings WHERE user_id = ? AND ${wherePeriod}
             GROUP BY title, artist ORDER BY totalMs DESC LIMIT 5`,
            [user.id]
        );

        const [topArtists]: any = await pool.execute(
            `SELECT artist, SUM(ms) AS totalMs, COUNT(*) AS plays
             FROM listen_pings WHERE user_id = ? AND ${wherePeriod}
             GROUP BY artist ORDER BY totalMs DESC LIMIT 5`,
            [user.id]
        );

        const baseUrl = getRequestBaseUrl(req);
        const avatarUrl = user.profile_pic_path ? (user.profile_pic_path.startsWith('http') ? user.profile_pic_path : `${baseUrl}${user.profile_pic_path}`) : null;

        res.json({
            id: user.id,
            username: user.username,
            avatar_url: avatarUrl,
            likes: likesRows[0]?.count || 0,
            playlists: playlistsRows[0]?.count || 0,
            uploads: uploadsRows[0]?.count || 0,
            stats: {
                minutes: Math.round((totalsRows[0]?.totalMs || 0) / 60000),
                distinct_tracks: totalsRows[0]?.distinctTracks || 0,
                top_tracks: topTracks.map((t: any) => ({
                    title: t.title,
                    artist: t.artist,
                    plays: Number(t.plays),
                    minutes: Math.round((t.totalMs || 0) / 60000)
                })),
                top_artists: topArtists.map((a: any) => ({
                    artist: a.artist,
                    plays: Number(a.plays),
                    minutes: Math.round((a.totalMs || 0) / 60000)
                }))
            }
        });
    } catch (e) {
        console.error("Error in GET /api/bot/users/:discord_id:", e);
        res.status(500).json({ error: "Error retrieving user bot stats" });
    }
});

// 7. DELETE /api/bot/users/:discord_id
app.delete('/api/bot/users/:discord_id', authenticateBot, async (req: Request, res: Response) => {
    try {
        const discordId = String(req.params.discord_id);
        const [uRows]: any = await pool.execute('SELECT id, username FROM users WHERE discord_id = ? LIMIT 1', [discordId]);
        if (!uRows || uRows.length === 0) {
            return res.status(404).json({ error: "User not found or not linked" });
        }

        await pool.execute('UPDATE users SET discord_id = NULL, discord_username = NULL WHERE id = ?', [uRows[0].id]);
        res.json({ success: true, message: `Discord unlinked for user ${uRows[0].username}` });
    } catch (e) {
        console.error("Error in DELETE /api/bot/users/:discord_id:", e);
        res.status(500).json({ error: "Error unlinking discord user" });
    }
});

// 8. GET /api/stats/wrapped (para la web y app de Aura — desbloqueo anual cada 2 de diciembre)
app.get('/api/stats/wrapped', authenticateToken, async (req: any, res: Response) => {
    try {
        const now = new Date();
        const currentYear = now.getFullYear();
        const isDecemberWrappedUnlocked = now.getMonth() === 11 && now.getDate() >= 2;
        const activeWrappedYear = isDecemberWrappedUnlocked ? currentYear : currentYear - 1;
        const nextUnlockDate = isDecemberWrappedUnlocked
            ? new Date(currentYear + 1, 11, 2)
            : new Date(currentYear, 11, 2);
        const daysUntilUnlock = Math.max(0, Math.ceil((nextUnlockDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));

        const requestedRange = String(req.query.range || req.query.period || 'wrapped').toLowerCase();
        const requestedYear = req.query.year ? Number(req.query.year) : activeWrappedYear;
        const targetYear = Number.isFinite(requestedYear) && requestedYear >= 2020 && requestedYear <= currentYear + 1
            ? requestedYear
            : activeWrappedYear;

        let where = 'created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)';
        const whereParams: any[] = [];
        if (requestedRange === 'wrapped' || requestedRange === 'year') {
            where = 'YEAR(created_at) = ?';
            whereParams.push(requestedRange === 'year' ? currentYear : targetYear);
        } else if (requestedRange === 'all') {
            where = '1=1';
        }

        const [totalsRows]: any = await pool.execute(
            `SELECT COALESCE(SUM(ms),0) AS totalMs,
                    COUNT(DISTINCT track_id) AS distinctTracks,
                    COUNT(DISTINCT artist) AS distinctArtists,
                    COUNT(*) AS pings
             FROM listen_pings WHERE user_id = ? AND ${where}`,
            [req.user.userId, ...whereParams]
        );
        const [topTracksRaw]: any = await pool.execute(
            `SELECT track_id AS trackId, title, artist, album, SUM(ms) AS totalMs,
                    COALESCE(NULLIF(SUM(is_play), 0), GREATEST(1, ROUND(SUM(ms) / 180000))) AS plays
             FROM listen_pings WHERE user_id = ? AND ${where}
             GROUP BY track_id, title, artist, album ORDER BY totalMs DESC LIMIT 5`,
            [req.user.userId, ...whereParams]
        );
        const [topArtistsRaw]: any = await pool.execute(
            `SELECT artist, SUM(ms) AS totalMs,
                    COALESCE(NULLIF(SUM(is_play), 0), GREATEST(1, ROUND(SUM(ms) / 180000))) AS plays
             FROM listen_pings WHERE user_id = ? AND ${where}
             GROUP BY artist ORDER BY totalMs DESC LIMIT 5`,
            [req.user.userId, ...whereParams]
        );
        const [topAlbumsRaw]: any = await pool.execute(
            `SELECT album, MIN(artist) AS artist, SUM(ms) AS totalMs,
                    COALESCE(NULLIF(SUM(is_play), 0), GREATEST(1, ROUND(SUM(ms) / 180000))) AS plays
             FROM listen_pings
             WHERE user_id = ? AND ${where} AND album IS NOT NULL AND TRIM(album) != ''
             GROUP BY album ORDER BY totalMs DESC LIMIT 5`,
            [req.user.userId, ...whereParams]
        );

        let topGenre: string | null = null;
        try {
            const [genreRows]: any = await pool.execute(
                `SELECT t.genre, SUM(lp.ms) AS totalMs
                 FROM listen_pings lp
                 INNER JOIN tracks t ON t.id = lp.track_id
                 WHERE lp.user_id = ? AND ${where.replace(/created_at/g, 'lp.created_at')}
                   AND t.genre IS NOT NULL AND TRIM(t.genre) != ''
                 GROUP BY t.genre ORDER BY totalMs DESC LIMIT 1`,
                [req.user.userId, ...whereParams]
            );
            if (genreRows?.[0]?.genre) topGenre = String(genreRows[0].genre).trim();
        } catch {}

        const baseUrl = getRequestBaseUrl(req);
        const toAbsUrl = (p?: string | null): string | null => {
            if (!p) return null;
            const s = String(p).trim();
            if (!s) return null;
            return s.startsWith('http://') || s.startsWith('https://') ? s : `${baseUrl}${s.startsWith('/') ? '' : '/'}${s}`;
        };

        // Enriquecer portadas de topTracks
        const topTracks = await Promise.all((topTracksRaw || []).map(async (t: any) => {
            let coverUrl: string | null = null;
            try {
                if (t.trackId) {
                    const [r]: any = await pool.execute('SELECT cover_path FROM tracks WHERE id = ? LIMIT 1', [t.trackId]);
                    if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
                }
                if (!coverUrl && t.title && t.artist) {
                    const [r]: any = await pool.execute(
                        'SELECT cover_path FROM tracks WHERE LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?) AND cover_path IS NOT NULL LIMIT 1',
                        [t.title, t.artist]
                    );
                    if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
                }
            } catch {}
            return {
                trackId: t.trackId ? String(t.trackId) : null,
                title: t.title,
                artist: t.artist,
                album: t.album || null,
                totalMs: Number(t.totalMs || 0),
                plays: Number(t.plays || 0),
                coverUrl
            };
        }));

        // Enriquecer fotos de topArtists (artists.image_url -> fallback portada de track)
        const topArtists = await Promise.all((topArtistsRaw || []).map(async (a: any) => {
            let imageUrl: string | null = null;
            try {
                const [ar]: any = await pool.execute(
                    "SELECT image_url FROM artists WHERE LOWER(name) = LOWER(?) AND image_url IS NOT NULL AND image_url != '' LIMIT 1",
                    [a.artist]
                );
                if (ar?.[0]?.image_url) {
                    imageUrl = toAbsUrl(ar[0].image_url);
                } else {
                    const [tr]: any = await pool.execute(
                        "SELECT cover_path FROM tracks WHERE LOWER(artist) = LOWER(?) AND cover_path IS NOT NULL AND cover_path != '' LIMIT 1",
                        [a.artist]
                    );
                    if (tr?.[0]?.cover_path) imageUrl = toAbsUrl(tr[0].cover_path);
                }
            } catch {}
            return {
                artist: a.artist,
                totalMs: Number(a.totalMs || 0),
                plays: Number(a.plays || 0),
                imageUrl
            };
        }));

        // Enriquecer portadas de topAlbums
        const topAlbums = await Promise.all((topAlbumsRaw || []).map(async (alb: any) => {
            let coverUrl: string | null = null;
            try {
                const [r]: any = await pool.execute(
                    "SELECT cover_path FROM tracks WHERE LOWER(album) = LOWER(?) AND cover_path IS NOT NULL AND cover_path != '' LIMIT 1",
                    [alb.album]
                );
                if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
            } catch {}
            return {
                album: alb.album,
                artist: alb.artist || '',
                totalMs: Number(alb.totalMs || 0),
                plays: Number(alb.plays || 0),
                coverUrl
            };
        }));

        let username = req.user?.username || 'Aura Listener';
        let userAvatarUrl: string | null = null;
        try {
            const [uRows]: any = await pool.execute('SELECT username, profile_pic_path FROM users WHERE id = ? LIMIT 1', [req.user.userId]);
            if (uRows?.[0]) {
                username = uRows[0].username || username;
                userAvatarUrl = toAbsUrl(uRows[0].profile_pic_path);
            }
        } catch {}

        res.json({
            range: requestedRange,
            year: requestedRange === 'wrapped' ? targetYear : currentYear,
            username,
            userAvatarUrl,
            totalMinutes: Math.round((totalsRows[0]?.totalMs || 0) / 60000),
            distinctTracks: Number(totalsRows[0]?.distinctTracks || 0),
            distinctArtists: Number(totalsRows[0]?.distinctArtists || 0),
            topGenre,
            topTracks,
            topArtists,
            topAlbums,
            wrappedSeason: {
                currentYear,
                activeWrappedYear,
                isUnlocked: isDecemberWrappedUnlocked,
                unlockMonth: 12,
                unlockDay: 2,
                daysUntilUnlock
            }
        });
    } catch (err) {
        console.error('stats/wrapped error:', err);
        res.status(500).json({ error: 'No se pudo calcular el resumen' });
    }
});

app.post('/api/stats/ping', authenticateToken, async (req: any, res: Response) => {
    try {
        const { trackId, title, artist, album, ms, isPlay } = req.body || {};
        const cleanMs = Math.max(0, Math.min(Number(ms) || 0, 60000));
        const playFlag = isPlay ? 1 : 0;
        if (title && artist && (cleanMs >= 1000 || playFlag === 1)) {
            await pool.execute(
                'INSERT INTO listen_pings (user_id, track_id, title, artist, album, ms, is_play) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [
                    req.user.userId,
                    trackId || null,
                    String(title).slice(0, 255),
                    String(artist).slice(0, 255),
                    album ? String(album).slice(0, 255) : null,
                    cleanMs,
                    playFlag
                ]
            ).catch(() => {});
        }
        res.sendStatus(204);
    } catch {
        res.sendStatus(204);
    }
});

// 9. GET /api/stats/overview (estadísticas completas in-app: métricas, racha, horas y top 10)
app.get('/api/stats/overview', authenticateToken, async (req: any, res: Response) => {
    try {
        const range = String(req.query.range || '30d').toLowerCase();
        const where =
            range === '7d' ? 'created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)' :
            range === 'year' ? 'YEAR(created_at) = YEAR(NOW())' :
            range === 'all' ? '1=1' :
            'created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)';

        const [totalsRows]: any = await pool.execute(
            `SELECT COALESCE(SUM(ms), 0) AS totalMs,
                    COALESCE(SUM(is_play), 0) AS exactPlays,
                    COUNT(DISTINCT track_id) AS distinctTracks,
                    COUNT(DISTINCT artist) AS distinctArtists,
                    COUNT(DISTINCT NULLIF(TRIM(album), '')) AS distinctAlbums,
                    COUNT(DISTINCT DATE(created_at)) AS activeDays
             FROM listen_pings WHERE user_id = ? AND ${where}`,
            [req.user.userId]
        );

        const [hourlyRows]: any = await pool.execute(
            `SELECT HOUR(created_at) AS hr, COALESCE(SUM(ms), 0) AS totalMs
             FROM listen_pings WHERE user_id = ? AND ${where}
             GROUP BY HOUR(created_at)`,
            [req.user.userId]
        );
        const hourlyDistribution = Array.from({ length: 24 }, () => 0);
        for (const row of hourlyRows || []) {
            const h = Number(row.hr);
            if (h >= 0 && h < 24) {
                hourlyDistribution[h] = Math.round(Number(row.totalMs || 0) / 60000);
            }
        }

        // Calcular racha actual y racha máxima (histórica del usuario)
        const [dayRows]: any = await pool.execute(
            `SELECT DISTINCT DATE_FORMAT(created_at, '%Y-%m-%d') AS dayKey
             FROM listen_pings WHERE user_id = ? AND ms > 0
             ORDER BY dayKey DESC`,
            [req.user.userId]
        );
        const daySet = new Set<string>((dayRows || []).map((r: any) => String(r.dayKey)));
        let currentStreakDays = 0;
        let longestStreakDays = 0;
        if (daySet.size > 0) {
            const fmtDate = (d: Date) =>
                `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const cursor = new Date();
            if (!daySet.has(fmtDate(cursor))) {
                cursor.setDate(cursor.getDate() - 1);
            }
            while (daySet.has(fmtDate(cursor))) {
                currentStreakDays++;
                cursor.setDate(cursor.getDate() - 1);
            }

            const sortedAsc = Array.from(daySet).sort();
            let run = 0;
            let prevTime = 0;
            for (const key of sortedAsc) {
                const t = new Date(`${key}T12:00:00Z`).getTime();
                if (prevTime > 0 && Math.round((t - prevTime) / 86400000) === 1) {
                    run++;
                } else {
                    run = 1;
                }
                if (run > longestStreakDays) longestStreakDays = run;
                prevTime = t;
            }
        }

        const [topTracksRaw]: any = await pool.execute(
            `SELECT track_id AS trackId, title, artist, album, SUM(ms) AS totalMs,
                    COALESCE(NULLIF(SUM(is_play), 0), GREATEST(1, ROUND(SUM(ms) / 180000))) AS plays
             FROM listen_pings WHERE user_id = ? AND ${where}
             GROUP BY track_id, title, artist, album ORDER BY totalMs DESC LIMIT 10`,
            [req.user.userId]
        );
        const [topArtistsRaw]: any = await pool.execute(
            `SELECT artist, SUM(ms) AS totalMs,
                    COALESCE(NULLIF(SUM(is_play), 0), GREATEST(1, ROUND(SUM(ms) / 180000))) AS plays
             FROM listen_pings WHERE user_id = ? AND ${where}
             GROUP BY artist ORDER BY totalMs DESC LIMIT 10`,
            [req.user.userId]
        );
        const [topAlbumsRaw]: any = await pool.execute(
            `SELECT album, MIN(artist) AS artist, SUM(ms) AS totalMs,
                    COALESCE(NULLIF(SUM(is_play), 0), GREATEST(1, ROUND(SUM(ms) / 180000))) AS plays
             FROM listen_pings
             WHERE user_id = ? AND ${where} AND album IS NOT NULL AND TRIM(album) != ''
             GROUP BY album ORDER BY totalMs DESC LIMIT 10`,
            [req.user.userId]
        );

        const baseUrl = getRequestBaseUrl(req);
        const toAbsUrl = (p?: string | null): string | null => {
            if (!p) return null;
            const s = String(p).trim();
            if (!s) return null;
            return s.startsWith('http://') || s.startsWith('https://') ? s : `${baseUrl}${s.startsWith('/') ? '' : '/'}${s}`;
        };

        const topTracks = await Promise.all((topTracksRaw || []).map(async (t: any) => {
            let coverUrl: string | null = null;
            try {
                if (t.trackId) {
                    const [r]: any = await pool.execute('SELECT cover_path FROM tracks WHERE id = ? LIMIT 1', [t.trackId]);
                    if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
                }
                if (!coverUrl && t.title && t.artist) {
                    const [r]: any = await pool.execute(
                        'SELECT cover_path FROM tracks WHERE LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?) AND cover_path IS NOT NULL LIMIT 1',
                        [t.title, t.artist]
                    );
                    if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
                }
            } catch {}
            return {
                trackId: t.trackId ? String(t.trackId) : null,
                title: t.title,
                artist: t.artist,
                album: t.album || null,
                minutes: Math.round(Number(t.totalMs || 0) / 60000),
                plays: Number(t.plays || 0),
                coverUrl
            };
        }));

        const topArtists = await Promise.all((topArtistsRaw || []).map(async (a: any) => {
            let imageUrl: string | null = null;
            try {
                const [ar]: any = await pool.execute(
                    "SELECT image_url FROM artists WHERE LOWER(name) = LOWER(?) AND image_url IS NOT NULL AND image_url != '' LIMIT 1",
                    [a.artist]
                );
                if (ar?.[0]?.image_url) {
                    imageUrl = toAbsUrl(ar[0].image_url);
                } else {
                    const [tr]: any = await pool.execute(
                        "SELECT cover_path FROM tracks WHERE LOWER(artist) = LOWER(?) AND cover_path IS NOT NULL AND cover_path != '' LIMIT 1",
                        [a.artist]
                    );
                    if (tr?.[0]?.cover_path) imageUrl = toAbsUrl(tr[0].cover_path);
                }
            } catch {}
            return {
                artist: a.artist,
                minutes: Math.round(Number(a.totalMs || 0) / 60000),
                plays: Number(a.plays || 0),
                imageUrl
            };
        }));

        const topAlbums = await Promise.all((topAlbumsRaw || []).map(async (alb: any) => {
            let coverUrl: string | null = null;
            try {
                const [r]: any = await pool.execute(
                    "SELECT cover_path FROM tracks WHERE LOWER(album) = LOWER(?) AND cover_path IS NOT NULL AND cover_path != '' LIMIT 1",
                    [alb.album]
                );
                if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
            } catch {}
            return {
                album: alb.album,
                artist: alb.artist || '',
                minutes: Math.round(Number(alb.totalMs || 0) / 60000),
                plays: Number(alb.plays || 0),
                coverUrl
            };
        }));

        const totalMs = Number(totalsRows[0]?.totalMs || 0);
        const exactPlays = Number(totalsRows[0]?.exactPlays || 0);

        res.json({
            range,
            totalMinutes: Math.round(totalMs / 60000),
            totalPlays: exactPlays > 0 ? exactPlays : (totalMs > 0 ? Math.max(1, Math.round(totalMs / 180000)) : 0),
            distinctTracks: Number(totalsRows[0]?.distinctTracks || 0),
            distinctArtists: Number(totalsRows[0]?.distinctArtists || 0),
            distinctAlbums: Number(totalsRows[0]?.distinctAlbums || 0),
            activeDays: Number(totalsRows[0]?.activeDays || 0),
            currentStreakDays,
            longestStreakDays,
            hourlyDistribution,
            topArtists,
            topTracks,
            topAlbums
        });
    } catch (err) {
        console.error('stats/overview error:', err);
        res.status(500).json({ error: 'No se pudieron cargar las estadísticas' });
    }
});

// 10. GET /api/stats/calendar?month=YYYY-MM (resumen por día del mes)
app.get('/api/stats/calendar', authenticateToken, async (req: any, res: Response) => {
    try {
        const now = new Date();
        const rawMonth = String(req.query.month || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
        const match = /^(\d{4})-(\d{2})$/.exec(rawMonth);
        const year = match ? Number(match[1]) : now.getFullYear();
        const month = match ? Number(match[2]) : now.getMonth() + 1;

        const [rows]: any = await pool.execute(
            `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS dayKey,
                    COALESCE(SUM(ms), 0) AS totalMs,
                    COALESCE(SUM(is_play), 0) AS exactPlays,
                    COUNT(DISTINCT CONCAT(COALESCE(track_id, ''), '|', title)) AS tracksCount
             FROM listen_pings
             WHERE user_id = ? AND YEAR(created_at) = ? AND MONTH(created_at) = ?
             GROUP BY dayKey`,
            [req.user.userId, year, month]
        );

        const days: Record<string, { minutes: number; plays: number; tracksCount: number }> = {};
        for (const r of rows || []) {
            const ms = Number(r.totalMs || 0);
            const exact = Number(r.exactPlays || 0);
            days[String(r.dayKey)] = {
                minutes: Math.round(ms / 60000),
                plays: exact > 0 ? exact : (ms > 0 ? Math.max(1, Math.round(ms / 180000)) : 0),
                tracksCount: Number(r.tracksCount || 0)
            };
        }

        res.json({
            month: `${year}-${String(month).padStart(2, '0')}`,
            days
        });
    } catch (err) {
        console.error('stats/calendar error:', err);
        res.status(500).json({ error: 'No se pudo cargar el calendario' });
    }
});

// 11. GET /api/stats/day?date=YYYY-MM-DD (detalle de canciones escuchadas un día concreto)
app.get('/api/stats/day', authenticateToken, async (req: any, res: Response) => {
    try {
        const rawDate = String(req.query.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
            return res.status(400).json({ error: 'Fecha inválida (usa YYYY-MM-DD)' });
        }

        const [rows]: any = await pool.execute(
            `SELECT track_id AS trackId, title, artist, album,
                    COALESCE(SUM(ms), 0) AS totalMs,
                    COALESCE(NULLIF(SUM(is_play), 0), GREATEST(1, ROUND(SUM(ms) / 180000))) AS plays,
                    MAX(created_at) AS lastPlayedAt
             FROM listen_pings
             WHERE user_id = ? AND DATE(created_at) = ?
             GROUP BY track_id, title, artist, album
             ORDER BY lastPlayedAt DESC`,
            [req.user.userId, rawDate]
        );

        const baseUrl = getRequestBaseUrl(req);
        const toAbsUrl = (p?: string | null): string | null => {
            if (!p) return null;
            const s = String(p).trim();
            if (!s) return null;
            return s.startsWith('http://') || s.startsWith('https://') ? s : `${baseUrl}${s.startsWith('/') ? '' : '/'}${s}`;
        };

        let totalMs = 0;
        let totalPlays = 0;
        const tracks = await Promise.all((rows || []).map(async (t: any) => {
            const ms = Number(t.totalMs || 0);
            const plays = Number(t.plays || 0);
            totalMs += ms;
            totalPlays += plays;

            let coverUrl: string | null = null;
            try {
                if (t.trackId) {
                    const [r]: any = await pool.execute('SELECT cover_path FROM tracks WHERE id = ? LIMIT 1', [t.trackId]);
                    if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
                }
                if (!coverUrl && t.title && t.artist) {
                    const [r]: any = await pool.execute(
                        'SELECT cover_path FROM tracks WHERE LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?) AND cover_path IS NOT NULL LIMIT 1',
                        [t.title, t.artist]
                    );
                    if (r?.[0]?.cover_path) coverUrl = toAbsUrl(r[0].cover_path);
                }
            } catch {}

            return {
                trackId: t.trackId ? String(t.trackId) : null,
                title: t.title,
                artist: t.artist,
                album: t.album || null,
                minutes: Math.max(1, Math.round(ms / 60000)),
                ms,
                plays,
                coverUrl,
                lastPlayedAt: t.lastPlayedAt
            };
        }));

        res.json({
            date: rawDate,
            totalMinutes: Math.round(totalMs / 60000),
            totalPlays,
            distinctTracks: tracks.length,
            tracks
        });
    } catch (err) {
        console.error('stats/day error:', err);
        res.status(500).json({ error: 'No se pudo cargar el detalle del día' });
    }
});

app.post('/api/tracks/:id/like', authenticateToken, async (req: any, res: Response) => {

    try {

        const [exists]: any = await pool.execute('SELECT * FROM user_likes WHERE user_id = ? AND track_id = ?', [req.user.userId, req.params.id]);

        if (exists.length > 0) {

            await pool.execute('DELETE FROM user_likes WHERE user_id = ? AND track_id = ?', [req.user.userId, req.params.id]);

            res.json({ liked: false });

        } else {

            await pool.execute('INSERT INTO user_likes (user_id, track_id) VALUES (?, ?)', [req.user.userId, req.params.id]);

            res.json({ liked: true });

        }

    } catch (e) { res.status(500).send(); }

});



app.patch('/api/tracks/:id', authenticateToken, upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'animated_cover', maxCount: 1 }]), async (req: any, res: Response) => { 

    if (req.user.role !== 'admin' && req.user.role !== 'moderator') return res.status(403).json({ error: "Forbidden" });

    const { title, artist, album, track_number, tabs_url, video_url } = req.body;

    try {
        const [rows]: any = await pool.execute('SELECT cover_path, animated_cover_path FROM tracks WHERE id = ?', [req.params.id]);
        const oldCover = rows[0]?.cover_path || null;
        const oldAnimCover = rows[0]?.animated_cover_path || null;

        let coverPath = req.body.cover_path !== undefined ? normalizeMediaPath(req.body.cover_path) : normalizeMediaPath(oldCover);
        let animatedCoverPath = req.body.animated_cover_path !== undefined ? normalizeMediaPath(req.body.animated_cover_path) : normalizeMediaPath(oldAnimCover);

        if (req.files && req.files['cover']) {
            coverPath = `/uploads/${req.files['cover'][0].filename}`;
        }

        if (req.files && req.files['animated_cover']) {
            animatedCoverPath = `/uploads/${req.files['animated_cover'][0].filename}`;
        }

        const cleanT = (track_number === "" || track_number === "null" || track_number === "0") ? null : parseInt(track_number);
        const cleanDuration = req.body.duration !== undefined && req.body.duration !== null && !isNaN(Number(req.body.duration)) ? Number(req.body.duration) : undefined;
        const cleanGenre = req.body.genre !== undefined ? (String(req.body.genre).trim() || null) : undefined;

        let updateQuery = 'UPDATE tracks SET title = ?, artist = ?, album = ?, track_number = ?, tabs_url = ?, video_url = ?, cover_path = ?, animated_cover_path = ?';
        const updateParams: any[] = [title, artist, album, cleanT, tabs_url || null, video_url || null, coverPath, animatedCoverPath || null];

        if (cleanDuration !== undefined) {
            updateQuery += ', duration = ?';
            updateParams.push(cleanDuration);
        }
        if (cleanGenre !== undefined) {
            updateQuery += ', genre = ?';
            updateParams.push(cleanGenre);
        }
        if (req.body.lyrics !== undefined) {
            updateQuery += ', lyrics = ?';
            updateParams.push(req.body.lyrics ? String(req.body.lyrics).trim() : null);
        }

        updateQuery += ' WHERE id = ?';
        updateParams.push(req.params.id);

        await pool.execute(updateQuery, updateParams);

        // Borrado seguro: solo después de actualizar la BD y solo si ninguna otra canción usa el archivo antiguo
        if (oldCover && normalizeMediaPath(oldCover) !== coverPath) {
            await unlinkTrackAssetIfUnused(oldCover, req.params.id);
        }
        if (oldAnimCover && normalizeMediaPath(oldAnimCover) !== animatedCoverPath) {
            await unlinkTrackAssetIfUnused(oldAnimCover, req.params.id);
        }

        // Sincronizar nuevas portadas con Backblaze B2 y limpiar archivo local
        if (isB2Configured()) {
            if (req.files && req.files['cover']?.[0]) {
                const c = req.files['cover'][0];
                await syncFileToB2(c.filename, c.path, c.mimetype, c.size);
            }
            if (req.files && req.files['animated_cover']?.[0]) {
                const ac = req.files['animated_cover'][0];
                await syncFileToB2(ac.filename, ac.path, ac.mimetype, ac.size);
            }
        }

        res.send(); 
    } catch (e) { 
        console.error("Error updating track:", e);
        res.status(500).send(); 
    }
});



// --- ENDPOINTS DE LETRAS (SINCRONIZADAS Y MANUALES) ---

const cleanSongQueryTerm = (str: string): string => {
    if (!str) return '';
    return str
        .replace(/\s*[\(\[](?:feat\.?|ft\.?|with|prod\.?|official|video|audio|lyrics|visualizer|remaster(?:ed)?|live|version|edit)[^\)\]]*[\)\]]/gi, '')
        .replace(/\s*-\s*(?:remaster(?:ed)?|live|single|version|edit|mix).*$/gi, '')
        .trim();
};

const cleanPrimaryArtist = (artist: string): string => {
    if (!artist) return '';
    return artist
        .split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\bwith\b/i)[0]
        .trim();
};

const fetchLrclibFromServer = async (artist: string, title: string, album?: string | null, duration?: number | null): Promise<{ syncedLyrics?: string | null; plainLyrics?: string | null } | null> => {
    const headers = {
        'User-Agent': 'AuraMusic/1.0 (https://aura.basildo.me)',
        'Accept': 'application/json'
    };

    const pickBestResult = (results: any[]) => {
        if (!Array.isArray(results) || results.length === 0) return null;
        const withSynced = results.find(r => r && typeof r.syncedLyrics === 'string' && r.syncedLyrics.trim().length > 0);
        if (withSynced) return { syncedLyrics: withSynced.syncedLyrics, plainLyrics: withSynced.plainLyrics || null };
        const withPlain = results.find(r => r && typeof r.plainLyrics === 'string' && r.plainLyrics.trim().length > 0);
        if (withPlain) return { syncedLyrics: null, plainLyrics: withPlain.plainLyrics };
        return null;
    };

    const queries: string[] = [];

    // 1. Búsqueda estructurada por track_name + artist_name
    const structuredParams = new URLSearchParams({ track_name: title, artist_name: artist });
    queries.push(`https://lrclib.net/api/search?${structuredParams.toString()}`);

    // 2. Búsqueda libre q = artist + title
    queries.push(`https://lrclib.net/api/search?q=${encodeURIComponent(`${artist} ${title}`)}`);

    // 3. Búsqueda limpia sin (feat...), [Official...], etc.
    const cleanedTitle = cleanSongQueryTerm(title);
    const cleanedArtist = cleanPrimaryArtist(artist);
    if (cleanedTitle && cleanedArtist && (cleanedTitle !== title || cleanedArtist !== artist)) {
        const cleanStructured = new URLSearchParams({ track_name: cleanedTitle, artist_name: cleanedArtist });
        queries.push(`https://lrclib.net/api/search?${cleanStructured.toString()}`);
        queries.push(`https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanedArtist} ${cleanedTitle}`)}`);
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
        // Primero intentar /api/get si tenemos datos completos
        try {
            const getParams = new URLSearchParams({ artist_name: artist, track_name: title });
            if (album && album.trim()) getParams.append('album_name', album.trim());
            if (duration && duration > 0) getParams.append('duration', String(Math.round(duration)));
            const getRes = await fetch(`https://lrclib.net/api/get?${getParams.toString()}`, {
                headers,
                signal: AbortSignal.timeout(5000)
            });
            if (getRes.ok) {
                const data: any = await getRes.json();
                if (data?.syncedLyrics || data?.plainLyrics) {
                    return { syncedLyrics: data.syncedLyrics || null, plainLyrics: data.plainLyrics || null };
                }
            }
        } catch {}

        // Intentar cada variante de /api/search
        for (const url of queries) {
            try {
                const searchRes = await fetch(url, {
                    headers,
                    signal: AbortSignal.timeout(5000)
                });
                if (searchRes.ok) {
                    const results: any = await searchRes.json();
                    const best = pickBestResult(results);
                    if (best) return best;
                }
            } catch {}
        }

        if (attempt < 3) {
            await new Promise(r => setTimeout(r, 400 * attempt));
        }
    }

    return null;
};

const parseTrackLoreData = (raw: any) => {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    try {
        return JSON.parse(String(raw));
    } catch {
        return null;
    }
};

app.get('/api/tracks/:id/lyrics', async (req: any, res: Response) => {
    try {
        const [rows]: any = await pool.execute('SELECT id, lyrics, lore_data, title, artist, album, duration FROM tracks WHERE id = ?', [req.params.id]);
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Track not found" });
        }
        const track = rows[0];
        const lore = parseTrackLoreData(track.lore_data);

        if (track.lyrics && String(track.lyrics).trim().length > 0) {
            return res.json({
                trackId: track.id,
                lyrics: track.lyrics,
                lore,
                source: 'custom'
            });
        }

        // Si no hay letras guardadas en BD, intentar obtenerlas desde el servidor con reintentos
        const remote = await fetchLrclibFromServer(track.artist, track.title, track.album, track.duration);
        if (remote?.syncedLyrics) {
            // Guardar automáticamente en la BD para que futuras consultas sean instantáneas
            try {
                await pool.execute('UPDATE tracks SET lyrics = ? WHERE id = ? AND (lyrics IS NULL OR lyrics = "")', [remote.syncedLyrics.trim(), track.id]);
            } catch {}
            return res.json({
                trackId: track.id,
                lyrics: remote.syncedLyrics,
                lore,
                source: 'lrclib_synced'
            });
        } else if (remote?.plainLyrics) {
            return res.json({
                trackId: track.id,
                lyrics: null,
                plainLyrics: remote.plainLyrics,
                lore,
                source: 'lrclib_plain'
            });
        }

        res.json({
            trackId: track.id,
            lyrics: null,
            lore
        });
    } catch (e: any) {
        console.error("Error fetching lyrics:", e);
        res.status(500).json({ error: "Error fetching lyrics" });
    }
});

app.get('/api/tracks/:id/lore', async (req: any, res: Response) => {
    try {
        const [rows]: any = await pool.execute('SELECT id, lore_data FROM tracks WHERE id = ?', [req.params.id]);
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Track not found" });
        }
        res.json({
            trackId: rows[0].id,
            lore: parseTrackLoreData(rows[0].lore_data)
        });
    } catch (e: any) {
        console.error("Error fetching lore:", e);
        res.status(500).json({ error: "Error fetching lore" });
    }
});

app.put('/api/tracks/:id/lore', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: "Forbidden" });
    }
    try {
        const { lore } = req.body;
        if (lore !== null && typeof lore !== 'object') {
            return res.status(400).json({ error: "Invalid lore format" });
        }
        const serialized = lore ? JSON.stringify(lore) : null;
        await pool.execute('UPDATE tracks SET lore_data = ? WHERE id = ?', [serialized, req.params.id]);
        res.json({ success: true, lore });
    } catch (e: any) {
        console.error("Error saving lore:", e);
        res.status(500).json({ error: "Error saving lore" });
    }
});

app.post('/api/tracks/:id/lore/generate', authenticateToken, async (req: any, res: Response) => {
    try {
        const [rows]: any = await pool.execute(
            'SELECT id, title, artist, album, genre, lyrics, lore_data FROM tracks WHERE id = ? LIMIT 1',
            [req.params.id]
        );
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Track not found" });
        }
        const track = rows[0];

        let geminiKey = (req.body?.apiKey && typeof req.body.apiKey === 'string' && req.body.apiKey.trim())
            ? req.body.apiKey.trim()
            : null;

        if (!geminiKey && req.user?.userId) {
            try {
                const [uRows]: any = await pool.execute('SELECT gemini_api_key FROM users WHERE id = ?', [req.user.userId]);
                if (uRows?.[0]?.gemini_api_key) {
                    geminiKey = decryptApiKey(uRows[0].gemini_api_key);
                }
            } catch {}
        }

        if (!geminiKey) {
            try {
                const [adminKeyRows]: any = await pool.execute(
                    "SELECT gemini_api_key FROM users WHERE gemini_api_key IS NOT NULL AND gemini_api_key != '' ORDER BY (role = 'admin') DESC LIMIT 1"
                );
                if (adminKeyRows?.[0]?.gemini_api_key) {
                    geminiKey = decryptApiKey(adminKeyRows[0].gemini_api_key);
                }
            } catch {}
        }

        if (!geminiKey) {
            geminiKey = process.env.GEMINI_API_KEY || null;
        }

        if (!geminiKey) {
            return res.status(400).json({
                error: "MISSING_API_KEY",
                message: "Configura primero tu API Key de Gemini en Aura DJ o en el servidor."
            });
        }

        const normalizeVerseKeyServer = (text: string): string =>
            (text || '')
                .toLowerCase()
                .replace(/[^\p{L}\p{N}\s]/gu, '')
                .replace(/\s+/g, ' ')
                .trim();

        const sourceLines: Array<{ index: number; text: string }> = [];
        if (Array.isArray(req.body?.lyricsLines) && req.body.lyricsLines.length > 0) {
            req.body.lyricsLines.slice(0, 180).forEach((item: any, idx: number) => {
                const raw = typeof item === 'string' ? item : item?.text;
                const clean = typeof raw === 'string' ? raw.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim() : '';
                if (clean) {
                    const lineIdx = typeof item?.index === 'number' && Number.isFinite(item.index) ? item.index : idx;
                    sourceLines.push({ index: lineIdx, text: clean });
                }
            });
        } else if (typeof track.lyrics === 'string' && track.lyrics.trim()) {
            const rawLines = track.lyrics.split(/\r?\n/);
            let runningIdx = 0;
            for (const rawLine of rawLines) {
                const clean = rawLine.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim();
                if (clean) {
                    sourceLines.push({ index: runningIdx, text: clean });
                    runningIdx++;
                }
            }
        }

        const numberedLyricsBlock = sourceLines.length > 0
            ? sourceLines.slice(0, 140).map(l => `[${l.index}] ${l.text}`).join('\n').slice(0, 4500)
            : '';

        const prompt = `Eres un historiador musical y periodista especializado en rock, pop, indie y música contemporánea para la app AURA Music.
Tu objetivo es redactar el trasfondo ("Lore") documentado, riguroso y apasionante de la siguiente canción, incluyendo anotaciones sobre frases concretas de la letra cuando haya referencias reales o comentarios en entrevistas:
- Canción: "${track.title || 'Desconocida'}"
- Artista / Banda: "${track.artist || 'Desconocido'}"
- Álbum: "${track.album || 'Single'}"
${track.genre ? `- Género: "${track.genre}"` : ''}
${numberedLyricsBlock ? `- Letra numerada por verso (usa estos índices y textos exactos para "annotations"):\n${numberedLyricsBlock}` : ''}

Devuelve ÚNICAMENTE un objeto JSON válido en español con esta estructura exacta:
{
  "summary": "2 o 3 párrafos separados por saltos de línea (\\n\\n) explicando la historia detrás de la canción, el significado e inspiración de su letra, y detalles o anécdotas de su composición, grabación y producción.",
  "artistReflection": "1 o 2 párrafos explicando en qué etapa vital, creativa y musical se encontraba ${track.artist || 'el artista'} durante la creación de este tema y su álbum (${track.album || 'esta época'}), qué buscaban transmitir y qué impacto tuvo en su carrera.",
  "interviews": [
    {
      "quote": "Cita textual o declaración documentada en español del artista, compositor o productor hablando sobre esta canción o sobre el proceso del álbum.",
      "source": "Nombre del medio, entrevista, documental o miembro de la banda (ej. Billie Joe Armstrong en Rolling Stone, 2004)",
      "url": ""
    }
  ],
  "annotations": [
    {
      "lineIndex": 0,
      "lineText": "Verso exacto copiado de la letra numerada (o verso célebre de la canción si no se aportó letra)",
      "content": "Explicación concisa y reveladora (1 a 3 frases) sobre qué referencia cultural, literaria (libros, autores), cinematográfica, histórica, geográfica, musical o metáfora esconde este verso concreto, o qué explicó el artista sobre esta frase en entrevistas.",
      "quote": "Opcional: cita breve del artista o de la obra referenciada si aporta valor (si no aplica, cadena vacía)",
      "quoteSource": "Opcional: entrevista, libro, película o fuente de la referencia (ej. 'Walden — Henry David Thoreau' o 'Entrevista en MondoSonoro')"
    }
  ]
}
Reglas importantes:
- Incluye entre 1 y 3 citas relevantes en "interviews".
- En "annotations", incluye entre 0 y 6 anotaciones SOLO para versos donde realmente exista una referencia identificable (libro, película, lugar, hecho histórico, guiño a otra canción), una frase comentada en entrevistas/trasfondo o una metáfora especialmente significativa. NUNCA inventes referencias ni libros/citas inexistentes; si no hay referencias claras, devuelve menos anotaciones o [].
- Si se proporcionó letra numerada, "lineText" debe coincidir literalmente con uno de los versos y "lineIndex" con su número entre corchetes.
- No incluyas bloques markdown ni texto fuera del JSON.`;

        let candidateModels = [
            'gemini-2.5-flash',
            'gemini-2.0-flash',
            'gemini-3.5-flash-lite',
            'gemini-3-flash-preview',
            'gemini-flash-latest',
            'gemini-1.5-flash-latest',
            'gemini-1.5-flash'
        ];

        try {
            const listRes = await axios.get(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiKey}`, { timeout: 5000 });
            if (Array.isArray(listRes.data?.models)) {
                const supported = listRes.data.models
                    .filter((m: any) =>
                        Array.isArray(m.supportedGenerationMethods) &&
                        m.supportedGenerationMethods.includes('generateContent') &&
                        !m.name.includes('-tts') &&
                        !m.name.includes('-image') &&
                        !m.name.includes('-transcribe') &&
                        !m.name.includes('embedding')
                    )
                    .map((m: any) => m.name.replace(/^models\//, ''));
                const prioritized = [
                    'gemini-2.5-flash',
                    'gemini-2.0-flash',
                    'gemini-3.5-flash-lite',
                    'gemini-3-flash-preview',
                    'gemini-flash-latest',
                    'gemini-1.5-flash'
                ];
                const sorted = [
                    ...prioritized.filter(p => supported.includes(p)),
                    ...supported.filter((s: string) => !prioritized.includes(s) && s.includes('flash')),
                    ...supported.filter((s: string) => !prioritized.includes(s) && !s.includes('flash'))
                ];
                if (sorted.length > 0) candidateModels = Array.from(new Set(sorted));
            }
        } catch {}

        let response: any = null;
        let lastError: any = null;
        for (const model of candidateModels) {
            try {
                const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
                response = await axios.post(
                    geminiUrl,
                    {
                        contents: [{ role: 'user', parts: [{ text: prompt }] }],
                        generationConfig: {
                            responseMimeType: "application/json",
                            temperature: 0.55
                        }
                    },
                    {
                        headers: { 'Content-Type': 'application/json' },
                        timeout: 22000
                    }
                );
                if (response?.data?.candidates?.[0]?.content?.parts?.[0]?.text) {
                    break;
                }
            } catch (err: any) {
                lastError = err;
                const msg = err.response?.data?.error?.message || err.message;
                if (err.response?.status === 400 && msg?.includes('API key')) {
                    throw err;
                }
                continue;
            }
        }

        if (!response && lastError) {
            throw lastError;
        }

        const rawText = response?.data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) {
            return res.status(502).json({ error: "AI_EMPTY_RESPONSE", message: "La IA no devolvió información para esta canción." });
        }

        const cleanedJson = String(rawText).replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
        const parsed = JSON.parse(cleanedJson);

        const existingLore = parseTrackLoreData(track.lore_data) || {};
        const mergedAnnotations: Record<string, any> = {
            ...(existingLore.annotations && typeof existingLore.annotations === 'object' ? existingLore.annotations : {})
        };

        if (Array.isArray(parsed.annotations)) {
            const nowIso = new Date().toISOString();
            for (const rawAnn of parsed.annotations.slice(0, 8)) {
                if (!rawAnn || typeof rawAnn.content !== 'string' || !rawAnn.content.trim()) continue;
                const rawLineText = typeof rawAnn.lineText === 'string' ? rawAnn.lineText.trim() : '';
                if (!rawLineText) continue;

                const annNorm = normalizeVerseKeyServer(rawLineText);
                if (!annNorm) continue;

                let matchedLine: { index: number; text: string } | undefined;
                if (sourceLines.length > 0) {
                    // 1. Si lineIndex apunta a una línea cuyo texto coincide o contiene la frase
                    if (typeof rawAnn.lineIndex === 'number' && Number.isFinite(rawAnn.lineIndex)) {
                        const byIdx = sourceLines.find(l => l.index === rawAnn.lineIndex);
                        if (byIdx) {
                            const byIdxNorm = normalizeVerseKeyServer(byIdx.text);
                            if (byIdxNorm === annNorm || byIdxNorm.includes(annNorm) || annNorm.includes(byIdxNorm)) {
                                matchedLine = byIdx;
                            }
                        }
                    }
                    // 2. Coincidencia exacta normalizada en cualquier verso
                    if (!matchedLine) {
                        matchedLine = sourceLines.find(l => normalizeVerseKeyServer(l.text) === annNorm);
                    }
                    // 3. Coincidencia parcial (si la IA citó una parte del verso)
                    if (!matchedLine && annNorm.length >= 8) {
                        matchedLine = sourceLines.find(l => {
                            const lNorm = normalizeVerseKeyServer(l.text);
                            return lNorm.includes(annNorm) || (lNorm.length >= 8 && annNorm.includes(lNorm));
                        });
                    }
                }

                const finalLineText = matchedLine ? matchedLine.text : rawLineText;
                const finalNorm = normalizeVerseKeyServer(finalLineText);
                if (!finalNorm) continue;
                const key = matchedLine ? `${matchedLine.index}::${finalNorm}` : finalNorm;

                // Preservar anotaciones manuales ya existentes para esa misma frase
                const alreadyExists = Boolean(
                    mergedAnnotations[key]?.content?.trim() ||
                    mergedAnnotations[finalNorm]?.content?.trim()
                );
                if (alreadyExists) continue;

                mergedAnnotations[key] = {
                    key,
                    ...(matchedLine ? { lineIndex: matchedLine.index } : {}),
                    lineText: finalLineText,
                    content: rawAnn.content.trim(),
                    ...(typeof rawAnn.quote === 'string' && rawAnn.quote.trim() ? { quote: rawAnn.quote.trim() } : {}),
                    ...(typeof rawAnn.quoteSource === 'string' && rawAnn.quoteSource.trim() ? { quoteSource: rawAnn.quoteSource.trim() } : {}),
                    ...(typeof rawAnn.quoteUrl === 'string' && rawAnn.quoteUrl.trim().startsWith('http') ? { quoteUrl: rawAnn.quoteUrl.trim() } : {}),
                    updatedAt: nowIso
                };
            }
        }

        const lore = {
            summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : undefined,
            artistReflection: typeof parsed.artistReflection === 'string' && parsed.artistReflection.trim() ? parsed.artistReflection.trim() : undefined,
            interviews: Array.isArray(parsed.interviews)
                ? parsed.interviews
                    .filter((i: any) => i && typeof i.quote === 'string' && i.quote.trim())
                    .map((i: any) => ({
                        quote: String(i.quote).trim(),
                        source: typeof i.source === 'string' && i.source.trim() ? String(i.source).trim() : (track.artist || 'Entrevista'),
                        ...(typeof i.url === 'string' && i.url.trim().startsWith('http') ? { url: String(i.url).trim() } : {})
                    }))
                : undefined,
            ...(Object.keys(mergedAnnotations).length > 0 ? { annotations: mergedAnnotations } : {}),
            updatedAt: new Date().toISOString()
        };

        const hasGeneratedContent = Boolean(
            lore.summary ||
            lore.artistReflection ||
            (lore.interviews && lore.interviews.length > 0) ||
            (lore.annotations && Object.keys(lore.annotations).length > 0)
        );
        const shouldAutoSave = req.body?.autoSave === true || (!track.lore_data && req.body?.autoSave !== false);
        if (shouldAutoSave && hasGeneratedContent) {
            await pool.execute('UPDATE tracks SET lore_data = ? WHERE id = ?', [JSON.stringify(lore), track.id]);
        }

        return res.json({ success: true, lore, saved: shouldAutoSave });
    } catch (e: any) {
        console.error("Error generating lore with AI:", e.response?.data || e.message);
        const errMsg = e.response?.data?.error?.message || e.message || "Error generando el trasfondo con IA";
        return res.status(500).json({ error: "AI_LORE_ERROR", message: errMsg });
    }
});

app.put('/api/tracks/:id/lyrics', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: "Forbidden" });
    }
    try {
        const { lyrics } = req.body;
        if (lyrics !== null && typeof lyrics !== 'string') {
            return res.status(400).json({ error: "Invalid lyrics format" });
        }
        const cleanLyrics = typeof lyrics === 'string' ? lyrics.trim() : null;
        await pool.execute('UPDATE tracks SET lyrics = ? WHERE id = ?', [cleanLyrics || null, req.params.id]);
        res.json({ success: true, lyrics: cleanLyrics });
    } catch (e: any) {
        console.error("Error saving lyrics:", e);
        res.status(500).json({ error: "Error saving lyrics" });
    }
});

app.post('/api/moderation/:id', authenticateToken, async (req: any, res: Response) => {

    if (req.user.role !== 'admin' && req.user.role !== 'moderator') return res.status(403).json({ error: "Forbidden" });

    try {

        if (req.body.status === 'rejected') {

            if (req.user.role !== 'admin') return res.status(403).json({ error: "Only admins can reject." });

            await deleteTrackFiles(req.params.id);

            await pool.execute('DELETE FROM tracks WHERE id = ?', [req.params.id]);

            return res.send({ message: "Deleted" });

        }

        await pool.execute('UPDATE tracks SET status = ? WHERE id = ?', [req.body.status, req.params.id]);

        res.send();

    } catch (e) { res.status(500).send(); }

});



app.delete('/api/tracks/:id', authenticateToken, async (req: any, res: Response) => { 

    try { 

        const [trackRows]: any = await pool.execute('SELECT added_by FROM tracks WHERE id = ?', [req.params.id]);

        if (trackRows.length === 0) return res.status(404).json({ error: "Not found" });

        

        // Permite borrar si es admin O si es el dueño que la acaba de subir

        if (req.user.role !== 'admin' && trackRows[0].added_by !== req.user.userId) {

            return res.status(403).json({ error: "Forbidden" });

        }



        await deleteTrackFiles(req.params.id);

        await pool.execute('DELETE FROM tracks WHERE id = ?', [req.params.id]); 

        res.send(); 

    } catch (e) { res.status(500).send(); } 

});



// --- ARTIST PROFILE & BIO ---

// Obtener todos los artistas en una sola consulta para evitar saturar conexiones
app.get('/api/artists', async (req: Request, res: Response) => {
    try {
        const [rows]: any = await pool.execute("SELECT name, image_url FROM artists WHERE image_url IS NOT NULL AND image_url != ''");
        const map: Record<string, { bio: string | null; image_url: string | null }> = {};
        if (Array.isArray(rows)) {
            for (const r of rows) {
                if (r.name) {
                    map[r.name] = { bio: null, image_url: r.image_url };
                }
            }
        }
        res.json(map);
    } catch (e) {
        console.error("Error fetching all artists:", e);
        res.status(500).json({ error: "Error fetching artists" });
    }
});

app.get('/api/artists/:name', async (req: Request, res: Response) => {

    try {

        const [rows]: any = await pool.execute('SELECT * FROM artists WHERE name = ?', [req.params.name]);

        if (rows.length > 0) {

            res.json(rows[0]);

        } else {

            res.json({ name: req.params.name, bio: null });

        }

    } catch (e) {

        res.status(500).json({ error: "Error fetching artist" });

    }

});



app.put('/api/artists/:name/bio', authenticateToken, async (req: any, res: Response) => {

    // Solo admins y moderadores pueden guardar/editar la biografía

    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {

        return res.status(403).json({ error: "Forbidden" });

    }



    const { bio } = req.body;

    try {

        await pool.execute(

            'INSERT INTO artists (name, bio) VALUES (?, ?) ON DUPLICATE KEY UPDATE bio = VALUES(bio)',

            [req.params.name, bio]

        );

        res.json({ success: true, bio });

    } catch (e) {

        res.status(500).json({ error: "Error saving artist bio" });

    }

});



// SUBIR FOTO DE PERFIL DE ARTISTA

app.post('/api/artists/:name/image', authenticateToken, upload.single('image'), async (req: any, res: Response) => {

    if (req.user.role !== 'admin' && req.user.role !== 'moderator') return res.status(403).json({ error: "Forbidden" });

    if (!req.file) return res.status(400).json({ error: "No image uploaded" });



    const newImagePath = `/uploads/${req.file.filename}`;



    try {
        // Borramos la imagen vieja del disco y de B2 si ya tenía una
        const [rows]: any = await pool.execute('SELECT image_url FROM artists WHERE name = ?', [req.params.name]);
        if (rows.length > 0 && rows[0].image_url) {
            const oldPath = resolveDiskPath(rows[0].image_url);
            if (oldPath && fs.existsSync(oldPath)) {
                try { fs.unlinkSync(oldPath); } catch {}
            }
            if (isB2Configured()) {
                const oldFilename = path.basename(rows[0].image_url.split('?')[0]);
                deleteFromB2(oldFilename).catch(() => {});
            }
        }

        // Guardamos o actualizamos la foto en la base de datos
        await pool.execute(
            'INSERT INTO artists (name, image_url) VALUES (?, ?) ON DUPLICATE KEY UPDATE image_url = VALUES(image_url)',
            [req.params.name, newImagePath]
        );

        // Sincronizar nueva imagen a B2 y limpiar archivo local
        if (isB2Configured()) {
            await syncFileToB2(req.file.filename, req.file.path, req.file.mimetype, req.file.size);
        }

        res.json({ image_url: newImagePath });
    } catch (e) {

        console.error("Error subiendo foto de artista:", e);

        res.status(500).json({ error: "Error al guardar foto del artista" });

    }

});



// --- USERS & PROFILE ---


// --- USER GEMINI API KEY (ENCRYPTED) ---

app.get('/api/user/gemini-key', authenticateToken, async (req: any, res: Response) => {
    try {
        const [rows]: any = await pool.execute('SELECT gemini_api_key FROM users WHERE id = ?', [req.user.userId]);
        if (!rows || rows.length === 0 || !rows[0].gemini_api_key) {
            return res.json({ apiKey: null });
        }
        const decrypted = decryptApiKey(rows[0].gemini_api_key);
        res.json({ apiKey: decrypted });
    } catch (e) {
        console.error("Error obteniendo gemini-key:", e);
        res.status(500).json({ error: "Error al consultar la API key" });
    }
});

app.post('/api/user/gemini-key', authenticateToken, async (req: any, res: Response) => {
    try {
        const { apiKey } = req.body;
        if (apiKey && typeof apiKey === 'string' && apiKey.trim()) {
            const encrypted = encryptApiKey(apiKey.trim());
            await pool.execute('UPDATE users SET gemini_api_key = ? WHERE id = ?', [encrypted, req.user.userId]);
        } else {
            await pool.execute('UPDATE users SET gemini_api_key = NULL WHERE id = ?', [req.user.userId]);
        }
        res.json({ success: true });
    } catch (e) {
        console.error("Error guardando gemini-key:", e);
        res.status(500).json({ error: "Error al guardar la API key" });
    }
});

app.get('/api/users/me', authenticateToken, async (req: any, res: Response) => {

    try {

        // 1. Get user details

        const [userRows]: any = await pool.execute(

            'SELECT id, username, email, role, profile_pic_path, custom_bg_path FROM users WHERE id = ?', 

            [req.user.userId]

        );

        

        if (userRows.length === 0) return res.status(404).json({ error: "User not found" });



        // 2. Calculate contributions (tracks uploaded)

        const [trackRows]: any = await pool.execute(

            'SELECT COUNT(*) as count FROM tracks WHERE added_by = ?', 

            [req.user.userId]

        );

        

        // 3. Calculate library lists (playlists owned)

        const [playlistRows]: any = await pool.execute(

            'SELECT COUNT(*) as count FROM playlists WHERE owner_id = ?', 

            [req.user.userId]

        );



        // Return everything merged

        res.json({

            ...userRows[0],

            stats: {

                tracks: trackRows[0].count,

                playlists: playlistRows[0].count

            }

        });

    } catch (error) {

        console.error("Profile fetch error:", error);

        res.status(500).json({ error: "Server error fetching profile" });

    }

});



app.patch('/api/users/me/last-track', authenticateToken, async (req: any, res: Response) => {

  const { trackId } = req.body;



  try {

    if (trackId === null || trackId === undefined) {

      await pool.execute(

        'UPDATE users SET last_track_id = NULL WHERE id = ?',

        [req.user.userId]

      );



      return res.json({ success: true });

    }



    const [trackRows]: any = await pool.execute(

      'SELECT id FROM tracks WHERE id = ?',

      [trackId]

    );



    if (trackRows.length === 0) {

      return res.status(404).json({ error: "Track not found" });

    }



    await pool.execute(

      'UPDATE users SET last_track_id = ? WHERE id = ?',

      [trackId, req.user.userId]

    );



    res.json({ success: true });



  } catch (error) {

    console.error("Save last track error:", error);

    res.status(500).json({ error: "Server error saving last track" });

  }

});





app.get('/api/users/me/last-track', authenticateToken, async (req: any, res: Response) => {

  try {

    const [rows]: any = await pool.execute(`

      SELECT t.*

      FROM tracks t

      INNER JOIN users u ON u.last_track_id = t.id

      WHERE u.id = ?

    `, [req.user.userId]);



    if (rows.length === 0) {

      return res.json(null);

    }



    res.json(rows[0]);



  } catch (error) {

    console.error("Last track fetch error:", error);

    res.status(500).json({ error: "Server error fetching last track" });

  }

});



app.post('/api/users/profile-pic', authenticateToken, upload.single('profile_pic'), async (req: any, res: Response) => {

    try {

        if (!req.file) return res.status(400).json({ error: "No image uploaded" });



        const newPicPath = `/uploads/${req.file.filename}`;



        // Get current profile pic so we can delete the old file from the hard drive and B2
        const [userRows]: any = await pool.execute('SELECT profile_pic_path FROM users WHERE id = ?', [req.user.userId]);
        if (userRows[0]?.profile_pic_path) {
            const oldPath = resolveDiskPath(userRows[0].profile_pic_path);
            if (oldPath && fs.existsSync(oldPath)) {
                try { fs.unlinkSync(oldPath); } catch {}
            }
            if (isB2Configured()) {
                const oldFilename = path.basename(userRows[0].profile_pic_path.split('?')[0]);
                deleteFromB2(oldFilename).catch(() => {});
            }
        }

        // Update the database with the new image path
        await pool.execute('UPDATE users SET profile_pic_path = ? WHERE id = ?', [newPicPath, req.user.userId]);

        // Sync new picture to B2 and clean local file
        if (isB2Configured()) {
            await syncFileToB2(req.file.filename, req.file.path, req.file.mimetype, req.file.size);
        }
        
        res.json({ profile_pic_path: newPicPath });
    } catch (error) {
        console.error("Profile pic upload error:", error);
        res.status(500).json({ error: "Server error uploading profile pic" });
    }
});

app.post('/api/users/custom-bg', authenticateToken, upload.single('custom_bg'), async (req: any, res: Response) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: "No image uploaded" });
        }

        const newBgPath = `/uploads/${req.file.filename}`;

        // Obtener el wallpaper anterior
        const [userRows]: any = await pool.execute(
            'SELECT custom_bg_path FROM users WHERE id = ?',
            [req.user.userId]
        );

        // Eliminar el wallpaper anterior del disco y de B2
        if (userRows[0]?.custom_bg_path) {
            const oldPath = resolveDiskPath(userRows[0].custom_bg_path);
            if (oldPath && fs.existsSync(oldPath)) {
                try { fs.unlinkSync(oldPath); } catch {}
            }
            if (isB2Configured()) {
                const oldFilename = path.basename(userRows[0].custom_bg_path.split('?')[0]);
                deleteFromB2(oldFilename).catch(() => {});
            }
        }

        // Guardar el nuevo wallpaper en la base de datos
        await pool.execute(
            'UPDATE users SET custom_bg_path = ? WHERE id = ?',
            [newBgPath, req.user.userId]
        );

        // Sincronizar nuevo wallpaper a B2 y limpiar archivo local
        if (isB2Configured()) {
            await syncFileToB2(req.file.filename, req.file.path, req.file.mimetype, req.file.size);
        }

        res.json({

            custom_bg_path: newBgPath

        });



    } catch (error) {

        console.error("Custom background upload error:", error);

        res.status(500).json({

            error: "Server error uploading custom background"

        });

    }

});



// --- PLAYLISTS & SESSIONS ---





async function getPlaylistAccess(playlistId: any, userId: any, userRole: any, isBot: boolean): Promise<{
    exists: boolean;
    isOwner: boolean;
    isCollaborator: boolean;
    canView: boolean;
    canEditTracks: boolean;
    playlist?: any;
}> {
    if (isBot || userRole === 'admin') {
        const [rows]: any = await pool.execute('SELECT * FROM playlists WHERE id = ? LIMIT 1', [playlistId]);
        if (!rows || rows.length === 0) return { exists: false, isOwner: false, isCollaborator: false, canView: false, canEditTracks: false };
        return { exists: true, isOwner: true, isCollaborator: false, canView: true, canEditTracks: true, playlist: rows[0] };
    }
    try {
        const [rows]: any = await pool.execute(`
            SELECT p.*,
                   (p.owner_id = ?) as is_owner,
                   EXISTS(SELECT 1 FROM playlist_collaborators pc WHERE pc.playlist_id = p.id AND pc.user_id = ?) as is_collab
            FROM playlists p
            WHERE p.id = ?
            LIMIT 1
        `, [userId, userId, playlistId]);
        if (!rows || rows.length === 0) {
            return { exists: false, isOwner: false, isCollaborator: false, canView: false, canEditTracks: false };
        }
        const p = rows[0];
        const isOwner = Boolean(p.is_owner);
        const isCollaborator = Boolean(p.is_collab && p.is_collaborative);
        return {
            exists: true,
            isOwner,
            isCollaborator,
            canView: isOwner || isCollaborator,
            canEditTracks: isOwner || isCollaborator,
            playlist: p
        };
    } catch (e) {
        // Fallback si la tabla colaborativa tuviese cualquier problema
        const [rows]: any = await pool.execute('SELECT *, 1 as is_owner, 0 as is_collab FROM playlists WHERE id = ? LIMIT 1', [playlistId]);
        if (!rows || rows.length === 0) return { exists: false, isOwner: false, isCollaborator: false, canView: false, canEditTracks: false };
        const isOwner = rows[0].owner_id === userId;
        return { exists: true, isOwner, isCollaborator: false, canView: isOwner, canEditTracks: isOwner, playlist: rows[0] };
    }
}

app.get('/api/playlists', authenticateToken, async (req: any, res: Response) => {
    try {
        let query = `
            SELECT p.*, 
                   u.username as owner_name,
                   (p.owner_id = ?) as is_owner,
                   EXISTS(SELECT 1 FROM playlist_collaborators pc WHERE pc.playlist_id = p.id AND pc.user_id = ?) as is_collaborator,
                   (SELECT COUNT(*) FROM playlist_collaborators pc2 WHERE pc2.playlist_id = p.id) as collaborator_count
            FROM playlists p 
            LEFT JOIN users u ON p.owner_id = u.id 
            WHERE p.owner_id = ? OR EXISTS(SELECT 1 FROM playlist_collaborators pc3 WHERE pc3.playlist_id = p.id AND pc3.user_id = ?)
            ORDER BY p.name ASC
        `;
        let params: any[] = [req.user.userId, req.user.userId, req.user.userId, req.user.userId];
        if (req.user.isBot || (req.user.role === 'admin' && req.query.all === 'true')) {
            query = `
                SELECT p.*, 
                       u.username as owner_name,
                       (p.owner_id = ?) as is_owner,
                       EXISTS(SELECT 1 FROM playlist_collaborators pc WHERE pc.playlist_id = p.id AND pc.user_id = ?) as is_collaborator,
                       (SELECT COUNT(*) FROM playlist_collaborators pc2 WHERE pc2.playlist_id = p.id) as collaborator_count
                FROM playlists p 
                LEFT JOIN users u ON p.owner_id = u.id 
                ORDER BY p.name ASC
            `;
            params = [req.user.userId, req.user.userId];
        }
        const [r]: any = await pool.execute(query, params);
        for (const pl of (r || [])) {
            if (Boolean(pl.is_collaborative) && (!pl.invite_code || pl.invite_code === 'null')) {
                const freshCode = crypto.randomBytes(6).toString('hex').toUpperCase();
                await pool.execute('UPDATE playlists SET invite_code = ? WHERE id = ?', [freshCode, pl.id]).catch(() => {});
                pl.invite_code = freshCode;
            }
        }
        res.json(r);
    } catch (e) {
        console.error("Get playlists error, attempting safe fallback:", e);
        try {
            const [fallbackRows]: any = await pool.execute(
                'SELECT p.*, u.username as owner_name, 1 as is_owner, 0 as is_collaborator, 0 as collaborator_count FROM playlists p LEFT JOIN users u ON p.owner_id = u.id WHERE p.owner_id = ? ORDER BY p.name ASC',
                [req.user.userId]
            );
            return res.json(fallbackRows);
        } catch (err2) {
            console.error("Get playlists fatal error:", err2);
            res.status(500).json({ error: "Error loading playlists" });
        }
    }
});

app.get('/api/playlists/:id', authenticateToken, async (req: any, res: Response) => {
    try {
        const [rows]: any = await pool.execute(
            `SELECT p.*, 
                    u.username as owner_name,
                    (p.owner_id = ?) as is_owner,
                    EXISTS(SELECT 1 FROM playlist_collaborators pc WHERE pc.playlist_id = p.id AND pc.user_id = ?) as is_collaborator,
                    (SELECT COUNT(*) FROM playlist_collaborators pc2 WHERE pc2.playlist_id = p.id) as collaborator_count
             FROM playlists p 
             LEFT JOIN users u ON p.owner_id = u.id 
             WHERE p.id = ? 
             LIMIT 1`,
            [req.user.userId, req.user.userId, req.params.id]
        );
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: 'Playlist not found' });
        }
        const pl = rows[0];
        if (!req.user.isBot && req.user.role !== 'admin' && !pl.is_owner && !(pl.is_collaborator && pl.is_collaborative)) {
            return res.status(403).json({ error: 'Forbidden' });
        }
        if (Boolean(pl.is_collaborative) && (!pl.invite_code || pl.invite_code === 'null')) {
            const freshCode = crypto.randomBytes(6).toString('hex').toUpperCase();
            await pool.execute('UPDATE playlists SET invite_code = ? WHERE id = ?', [freshCode, pl.id]).catch(() => {});
            pl.invite_code = freshCode;
        }
        res.json(pl);
    } catch (e) {
        console.error("Get playlist error:", e);
        res.status(500).json({ error: "Error loading playlist" });
    }
});

app.post('/api/playlists', authenticateToken, upload.single('cover'), async (req: any, res: Response) => {
    try {
        const name = (req.body.name || '').trim();
        if (!name) {
            return res.status(400).json({ error: "Playlist name is required" });
        }
        const description = req.body.description !== undefined && req.body.description !== null 
            ? (String(req.body.description).trim() || null) 
            : null;
        let cover_path: string | null = null;

        if (req.file) {
            cover_path = `/uploads/${req.file.filename}`;
            if (isB2Configured()) {
                await syncFileToB2(req.file.filename, req.file.path, req.file.mimetype, req.file.size);
            }
        }

        const isCollab = req.body.is_collaborative === 'true' || req.body.is_collaborative === true || req.body.is_collaborative === 1 || req.body.is_collaborative === '1' ? 1 : 0;
        const inviteCode = isCollab ? crypto.randomBytes(6).toString('hex').toUpperCase() : null;

        const [result]: any = await pool.execute(
            'INSERT INTO playlists (name, description, cover_path, owner_id, is_collaborative, invite_code) VALUES (?, ?, ?, ?, ?, ?)',
            [name, description, cover_path, req.user.userId, isCollab, inviteCode]
        );

        res.json({ id: result.insertId, name, description, cover_path, is_collaborative: isCollab, invite_code: inviteCode, is_owner: 1, collaborator_count: 0 });
    } catch (e) {
        console.error("Create playlist error:", e);
        res.status(500).json({ error: "Error creating playlist" });
    }
});

app.patch('/api/playlists/:id', authenticateToken, upload.single('cover'), async (req: any, res: Response) => {
    try {
        const playlistId = req.params.id;
        const [rows]: any = await pool.execute(
            'SELECT * FROM playlists WHERE id = ? AND owner_id = ?',
            [playlistId, req.user.userId]
        );
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Playlist not found or unauthorized" });
        }
        const current = rows[0];

        let name = req.body.name !== undefined ? String(req.body.name).trim() : current.name;
        if (!name) name = current.name;

        let description = req.body.description !== undefined 
            ? (String(req.body.description).trim() || null) 
            : current.description;
        let cover_path = current.cover_path;

        if (req.file) {
            const newCoverPath = `/uploads/${req.file.filename}`;
            if (current.cover_path) {
                const oldPath = resolveDiskPath(current.cover_path);
                if (oldPath && fs.existsSync(oldPath)) {
                    try { fs.unlinkSync(oldPath); } catch {}
                }
                if (isB2Configured()) {
                    const oldFilename = path.basename(current.cover_path.split('?')[0]);
                    deleteFromB2(oldFilename).catch(() => {});
                }
            }
            if (isB2Configured()) {
                await syncFileToB2(req.file.filename, req.file.path, req.file.mimetype, req.file.size);
            }
            cover_path = newCoverPath;
        } else if (req.body.removeCover === 'true' || req.body.removeCover === true) {
            if (current.cover_path) {
                const oldPath = resolveDiskPath(current.cover_path);
                if (oldPath && fs.existsSync(oldPath)) {
                    try { fs.unlinkSync(oldPath); } catch {}
                }
                if (isB2Configured()) {
                    const oldFilename = path.basename(current.cover_path.split('?')[0]);
                    deleteFromB2(oldFilename).catch(() => {});
                }
            }
            cover_path = null;
        }

        let isCollab = current.is_collaborative ? 1 : 0;
        let inviteCode = current.invite_code;

        if (req.body.is_collaborative !== undefined) {
            const val = req.body.is_collaborative === 'true' || req.body.is_collaborative === true || req.body.is_collaborative === 1 || req.body.is_collaborative === '1';
            isCollab = val ? 1 : 0;
            if (isCollab && !inviteCode) {
                inviteCode = crypto.randomBytes(6).toString('hex').toUpperCase();
            }
        }

        if (req.body.regenerate_invite === 'true' || req.body.regenerate_invite === true) {
            inviteCode = crypto.randomBytes(6).toString('hex').toUpperCase();
            isCollab = 1;
        }

        await pool.execute(
            'UPDATE playlists SET name = ?, description = ?, cover_path = ?, is_collaborative = ?, invite_code = ? WHERE id = ? AND owner_id = ?',
            [name, description, cover_path, isCollab, inviteCode, playlistId, req.user.userId]
        );

        res.json({ id: Number(playlistId), name, description, cover_path, is_collaborative: isCollab, invite_code: inviteCode });
    } catch (e) {
        console.error("Update playlist error:", e);
        res.status(500).json({ error: "Error updating playlist" });
    }
});

app.post('/api/playlists/:id/invite-code', authenticateToken, async (req: any, res: Response) => {
    try {
        const playlistId = req.params.id;
        const [rows]: any = await pool.execute('SELECT owner_id FROM playlists WHERE id = ? LIMIT 1', [playlistId]);
        if (!rows || rows.length === 0) return res.status(404).json({ error: "Playlist no encontrada" });
        if (rows[0].owner_id !== req.user.userId && req.user.role !== 'admin') {
            return res.status(403).json({ error: "Solo el creador puede regenerar el enlace" });
        }
        const inviteCode = crypto.randomBytes(6).toString('hex').toUpperCase();
        await pool.execute('UPDATE playlists SET invite_code = ?, is_collaborative = 1 WHERE id = ?', [inviteCode, playlistId]);
        res.json({ invite_code: inviteCode });
    } catch (e) {
        console.error("Regenerate invite error:", e);
        res.status(500).json({ error: "Error regenerando enlace de invitación" });
    }
});

app.post('/api/playlists/join/:code', authenticateToken, async (req: any, res: Response) => {
    try {
        const code = String(req.params.code).trim().toUpperCase();
        if (!code) {
            return res.status(400).json({ error: "Código de invitación no proporcionado" });
        }
        const [rows]: any = await pool.execute(
            'SELECT p.*, u.username as owner_name FROM playlists p LEFT JOIN users u ON p.owner_id = u.id WHERE p.invite_code = ? AND p.is_collaborative = 1 LIMIT 1',
            [code]
        );
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "Playlist colaborativa no encontrada o invitación no válida/expirada" });
        }
        const pl = rows[0];
        if (pl.owner_id === req.user.userId) {
            return res.json({ success: true, playlistId: pl.id, name: pl.name, message: "Ya eres el dueño de esta playlist" });
        }
        await pool.execute(
            'INSERT IGNORE INTO playlist_collaborators (playlist_id, user_id) VALUES (?, ?)',
            [pl.id, req.user.userId]
        );
        res.json({ success: true, playlistId: pl.id, name: pl.name, message: `¡Te has unido como colaborador a "${pl.name}"!` });
    } catch (e) {
        console.error("Join playlist error:", e);
        res.status(500).json({ error: "Error al unirse a la playlist" });
    }
});

app.get('/api/playlists/:id/collaborators', authenticateToken, async (req: any, res: Response) => {
    try {
        const access = await getPlaylistAccess(req.params.id, req.user.userId, req.user.role, req.user.isBot);
        if (!access.exists || !access.canView) {
            return res.status(403).json({ error: "Forbidden" });
        }
        const [collabs]: any = await pool.execute(`
            SELECT u.id, u.username, pc.created_at
            FROM playlist_collaborators pc
            JOIN users u ON pc.user_id = u.id
            WHERE pc.playlist_id = ?
            ORDER BY pc.created_at ASC
        `, [req.params.id]);
        res.json(collabs);
    } catch (e) {
        console.error("Get collaborators error:", e);
        res.status(500).json({ error: "Error al obtener colaboradores" });
    }
});

app.delete('/api/playlists/:id/collaborators/:targetUserId', authenticateToken, async (req: any, res: Response) => {
    try {
        const playlistId = req.params.id;
        const targetUserId = parseInt(req.params.targetUserId, 10);
        if (isNaN(targetUserId)) return res.status(400).json({ error: "ID de usuario inválido" });
        const access = await getPlaylistAccess(playlistId, req.user.userId, req.user.role, req.user.isBot);
        if (!access.exists) return res.status(404).json({ error: "Playlist no encontrada" });

        const isOwner = access.isOwner;
        const isSelf = targetUserId === req.user.userId;

        if (!isOwner && !isSelf && req.user.role !== 'admin') {
            return res.status(403).json({ error: "No tienes permiso para realizar esta acción" });
        }

        await pool.execute(
            'DELETE FROM playlist_collaborators WHERE playlist_id = ? AND user_id = ?',
            [playlistId, targetUserId]
        );

        res.json({ success: true });
    } catch (e) {
        console.error("Delete collaborator error:", e);
        res.status(500).json({ error: "Error al eliminar colaborador" });
    }
});

app.delete('/api/playlists/:id', authenticateToken, async (req: any, res: Response) => {
    try {
        const [rows]: any = await pool.execute(
            'SELECT cover_path FROM playlists WHERE id = ? AND owner_id = ?',
            [req.params.id, req.user.userId]
        );
        if (!rows || rows.length === 0) {
            return res.status(403).json({ error: "Forbidden" });
        }
        if (rows?.[0]?.cover_path) {
            const oldPath = resolveDiskPath(rows[0].cover_path);
            if (oldPath && fs.existsSync(oldPath)) {
                try { fs.unlinkSync(oldPath); } catch {}
            }
            if (isB2Configured()) {
                const oldFilename = path.basename(rows[0].cover_path.split('?')[0]);
                deleteFromB2(oldFilename).catch(() => {});
            }
        }

        await pool.execute('DELETE FROM playlist_collaborators WHERE playlist_id = ?', [req.params.id]);
        await pool.execute('DELETE FROM playlist_tracks WHERE playlist_id = ?', [req.params.id]);
        await pool.execute(
            'DELETE FROM playlists WHERE id = ? AND owner_id = ?',
            [req.params.id, req.user.userId]
        );

        res.send();
    } catch (e) {
        console.error("Delete playlist error:", e);
        res.status(500).json({ error: "Error deleting playlist" });
    }
});

app.get('/api/playlists/:id/tracks', authenticateToken, async (req: any, res: Response) => {
    try {
        const access = await getPlaylistAccess(req.params.id, req.user.userId, req.user.role, req.user.isBot);
        if (!access.exists || !access.canView) {
            return res.status(403).json({ error: "Forbidden" });
        }

        // Obtener canciones respetando el orden personalizado
        const [t] = await pool.execute(`
            SELECT 
                t.*,
                (
                    SELECT COUNT(*)
                    FROM user_likes
                    WHERE track_id = t.id
                    AND user_id = ?
                ) as is_liked
            FROM tracks t
            JOIN playlist_tracks pt ON t.id = pt.track_id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC, pt.track_id ASC
        `, [
            req.user.userId,
            req.params.id
        ]);

        res.json(t);
    } catch (e) {
        console.error("Get playlist tracks error:", e);
        res.status(500).json({ error: "Error loading playlist tracks" });
    }
});

app.post('/api/playlists/:id/tracks', authenticateToken, async (req: any, res: Response) => {
    try {
        const access = await getPlaylistAccess(req.params.id, req.user.userId, req.user.role, req.user.isBot);
        if (!access.exists || !access.canEditTracks) {
            return res.status(403).json({ error: "Forbidden" });
        }

        // Evitar duplicados
        const [existingRows]: any = await pool.execute(
            'SELECT track_id FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?',
            [req.params.id, req.body.trackId]
        );

        if (existingRows.length > 0) {
            return res.status(409).json({ error: "Track already in playlist" });
        }

        // Poner la canción al final
        const [positionRows]: any = await pool.execute(
            `SELECT COALESCE(MAX(position), -1) + 1 AS next_position
             FROM playlist_tracks
             WHERE playlist_id = ?`,
            [req.params.id]
        );

        const nextPosition = positionRows[0].next_position;

        await pool.execute(
            `INSERT INTO playlist_tracks (playlist_id, track_id, position)
             VALUES (?, ?, ?)`,
            [
                req.params.id,
                req.body.trackId,
                nextPosition
            ]
        );

        res.send();
    } catch (e) {
        console.error("Add track to playlist error:", e);
        res.status(500).json({ error: "Error adding track to playlist" });
    }
});

app.delete('/api/playlists/:id/tracks/:tid', authenticateToken, async (req: any, res: Response) => {
    try {
        const access = await getPlaylistAccess(req.params.id, req.user.userId, req.user.role, req.user.isBot);
        if (!access.exists || !access.canEditTracks) {
            return res.status(403).json({ error: "Forbidden" });
        }

        await pool.execute(
            `DELETE FROM playlist_tracks
             WHERE playlist_id = ?
             AND track_id = ?`,
            [
                req.params.id,
                req.params.tid
            ]
        );

        res.send();
    } catch (e) {
        console.error("Remove track from playlist error:", e);
        res.status(500).json({ error: "Error removing track from playlist" });
    }
});

// Reemplazar / sobrescribir todas las canciones de una playlist (ej. por Aura DJ)
app.put('/api/playlists/:id/tracks', authenticateToken, async (req: any, res: Response) => {
    const { trackIds } = req.body;
    if (!Array.isArray(trackIds)) {
        return res.status(400).json({ error: "trackIds must be an array" });
    }

    const access = await getPlaylistAccess(req.params.id, req.user.userId, req.user.role, req.user.isBot);
    if (!access.exists || !access.canEditTracks) {
        return res.status(403).json({ error: "Forbidden" });
    }

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        await connection.execute('DELETE FROM playlist_tracks WHERE playlist_id = ?', [req.params.id]);

        for (let i = 0; i < trackIds.length; i++) {
            await connection.execute(
                'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)',
                [req.params.id, trackIds[i], i]
            );
        }

        await connection.commit();
        res.json({ success: true, count: trackIds.length });
    } catch (e) {
        await connection.rollback();
        console.error("Error overwriting playlist tracks:", e);
        res.status(500).json({ error: "Error updating playlist tracks" });
    } finally {
        connection.release();
    }
});

app.patch('/api/playlists/:id/tracks/reorder', authenticateToken, async (req: any, res: Response) => {
    const { trackIds } = req.body;

    if (!Array.isArray(trackIds)) {
        return res.status(400).json({
            error: "trackIds must be an array"
        });
    }

    const access = await getPlaylistAccess(req.params.id, req.user.userId, req.user.role, req.user.isBot);
    if (!access.exists || !access.canEditTracks) {
        return res.status(403).json({ error: "Forbidden" });
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // Actualizar posición de cada canción
        for (let i = 0; i < trackIds.length; i++) {
            await connection.execute(
                `UPDATE playlist_tracks
                 SET position = ?
                 WHERE playlist_id = ?
                 AND track_id = ?`,
                [
                    i,
                    req.params.id,
                    trackIds[i]
                ]
            );
        }

        await connection.commit();
        res.send();
    } catch (e) {
        await connection.rollback();
        console.error("Reorder playlist error:", e);
        res.status(500).json({
            error: "Error reordering playlist"
        });
    } finally {
        connection.release();
    }
});


app.post('/api/sessions/create', authenticateToken, async (req: any, res: Response) => {
    try {
        const c = Math.random().toString(36).substring(2, 8).toUpperCase();
        const userId = String(req.user.userId);
        await pool.execute('INSERT INTO sessions (code, host_id) VALUES (?, ?)', [c, userId]);
        sessionHosts.set(c, userId);
        scheduleSessionDeletion(c, NEVER_JOINED_GRACE_MS);
        res.json({ code: c });
    } catch (err) {
        console.error('Error creating session:', err);
        res.status(500).json({ error: 'Error creating session' });
    }
});



// --- ESTADO DE SESIONES (en memoria) ---

// Guarda lo último que se sabe de cada sesión para poder ponerle al día a quien

// entra a mitad de una canción (p. ej. desde el botón de Discord).

type SessionState = {

    song: any | null;

    songId: string | null;

    queue: any[];

    isPlaying: boolean;

    position: number;      // segundos, válida en el instante updatedAt

    updatedAt: number;     // Date.now() del servidor (así no depende del reloj de los clientes)

    isShuffle: boolean;

    shuffledQueue: any[];

    isLoop: boolean;

    votes?: Record<string, string[]>;

};

const sessionStates = new Map<string, SessionState>();

const reorderQueueByVotes = (list: any[], currentSongId: string | null, votes: Record<string, string[]> = {}): any[] => {
    if (!Array.isArray(list) || list.length <= 1) return list;
    const idx = currentSongId ? list.findIndex((s: any) => String(s?.id) === String(currentSongId)) : -1;
    const prefix = idx >= 0 ? list.slice(0, idx + 1) : [];
    const upcoming = idx >= 0 ? list.slice(idx + 1) : list.slice();
    const indexed = upcoming.map((item, i) => ({
        item,
        i,
        v: Array.isArray(votes[String(item?.id)]) ? votes[String(item?.id)].length : 0
    }));
    indexed.sort((a, b) => (b.v - a.v) || (a.i - b.i));
    return [...prefix, ...indexed.map(x => x.item)];
};

const getSessionState = (code: string): SessionState => {

    let st = sessionStates.get(code);

    if (!st) {

        st = { song: null, songId: null, queue: [], isPlaying: false, position: 0, updatedAt: Date.now(), isShuffle: false, shuffledQueue: [], isLoop: false, votes: {} };

        sessionStates.set(code, st);

    }

    return st;

};



const livePosition = (st: SessionState) =>

    st.isPlaying ? st.position + (Date.now() - st.updatedAt) / 1000 : st.position;



const snapshot = (code: string) => {

    const st = sessionStates.get(code);

    return st ? { ...st, position: livePosition(st) } : null;

};



const trackCommand = (code: string, command: string, data: any) => {

    const st = getSessionState(code);

    const now = Date.now();

    switch (command) {

        case 'play-track': {
            if (Array.isArray(data?.queue)) st.queue = data.queue;
            if (data?.song?.id) {
                st.song = data.song;
                st.songId = data.song.id;
                st.isPlaying = data.isPlaying !== undefined ? !!data.isPlaying : true;
                st.position = Number(data.position) || 0;
                st.updatedAt = now;
                if (st.votes && st.votes[String(data.song.id)]) {
                    delete st.votes[String(data.song.id)];
                }
                if (st.votes && Object.keys(st.votes).length > 0) {
                    st.queue = reorderQueueByVotes(st.queue, String(st.songId), st.votes);
                    if (Array.isArray(st.shuffledQueue) && st.shuffledQueue.length > 0) {
                        st.shuffledQueue = reorderQueueByVotes(st.shuffledQueue, String(st.songId), st.votes);
                    }
                }
                io.to(code).emit('session-votes-updated', {
                    votes: st.votes || {},
                    queue: st.queue,
                    shuffledQueue: st.shuffledQueue
                });
            }
            break;
        }

        case 'update-queue': {
            if (Array.isArray(data?.queue)) st.queue = data.queue;
            if (Array.isArray(data?.shuffledQueue)) st.shuffledQueue = data.shuffledQueue;
            break;
        }

        case 'sync-time':
            if (data?.song?.id) {
                st.song = data.song;
                st.songId = String(data.song.id);
            }
            if (typeof data?.isPlaying === 'boolean') {
                st.isPlaying = data.isPlaying;
            }
            if (data?.songId && String(data.songId) === String(st.songId)) {
                st.position = Number(data.position) || 0;
                st.updatedAt = now;
            }
            break;

        case 'seek':

            st.position = Number(data?.time) || 0;

            st.updatedAt = now;

            break;

        case 'toggle-play':
            if (data?.song?.id) {
                st.song = data.song;
                st.songId = String(data.song.id);
            }
            if (data?.position !== undefined) {
                st.position = Number(data.position) || 0;
            } else {
                st.position = livePosition(st);
            }
            st.isPlaying = !!data?.isPlaying;
            st.updatedAt = now;
            break;

        case 'toggle-shuffle':

            st.isShuffle = !!data?.isShuffle;

            st.shuffledQueue = Array.isArray(data?.shuffledQueue) ? data.shuffledQueue : [];

            break;

        case 'toggle-loop':

            st.isLoop = !!data?.isLoop;

            break;

    }

};



// Limpieza de sesiones que llevan horas sin actividad y sin nadie dentro.

setInterval(() => {

    const limit = Date.now() - 6 * 60 * 60 * 1000;

    for (const [code, st] of sessionStates) {

        if (st.updatedAt < limit && !io.sockets.adapter.rooms.get(code)) sessionStates.delete(code);

    }

}, 30 * 60 * 1000);



// --- BORRADO DE SESIONES VACÍAS ---

// Cuando no queda nadie en la sala, se espera un margen (por si alguien se reconecta

// o recarga la página) y después se borra la fila de la BD y el estado en memoria.

const EMPTY_GRACE_MS = 60 * 1000;        // margen tras quedarse vacía

const NEVER_JOINED_GRACE_MS = 2 * 60 * 1000; // margen para sesiones recién creadas

const SESSION_CODE_RE = /^[A-Z0-9]{4,10}$/;

const deleteTimers = new Map<string, NodeJS.Timeout>();

const roomSize = (code: string) => io.sockets.adapter.rooms.get(code)?.size ?? 0;



const cancelSessionDeletion = (code: string) => {

    const t = deleteTimers.get(code);

    if (t) { clearTimeout(t); deleteTimers.delete(code); }

};



const scheduleSessionDeletion = (code: string, delay = EMPTY_GRACE_MS) => {

    cancelSessionDeletion(code);

    deleteTimers.set(code, setTimeout(async () => {

        deleteTimers.delete(code);

        if (roomSize(code) > 0) return; // alguien volvió a entrar

        try {

            await pool.execute('DELETE FROM sessions WHERE code = ?', [code]);

            sessionStates.delete(code);

        } catch (err) {

            console.error('delete empty session error:', err);

        }

    }, delay));

};



// Al arrancar: sesiones que quedaron huérfanas de antes (o tras un reinicio).

setTimeout(async () => {

    try {

        const [rows]: any = await pool.execute('SELECT code FROM sessions');

        for (const r of rows) scheduleSessionDeletion(r.code, NEVER_JOINED_GRACE_MS);

    } catch (err) {

        console.error('startup session cleanup error:', err);

    }

}, 10 * 1000);



// --- PRESENCIA EN SESIONES ---

// Cada socket guarda con qué usuario entró a cada sala (socket.data.sessionUsers).

// Los miembros se deducen de las salas de socket.io, deduplicando por userId

// (así una misma persona con dos pestañas cuenta una sola vez).

type Member = { userId: string; username: string; avatar: string | null; isHost: boolean };

const sessionHosts = new Map<string, string>(); // code -> host userId

const pendingLeaves = new Map<string, NodeJS.Timeout>(); // `${code}:${userId}` -> aviso de salida diferido

const LEAVE_ANNOUNCE_DELAY_MS = 8000; // por si solo es una recarga / reconexión



const cleanUser = (u: any) => ({

    userId: String(u?.userId ?? u?.id ?? ''),

    username: String(u?.username ?? 'Alguien').slice(0, 40),

    avatar: (u?.profile_pic_path ?? null) as string | null,

});



const getMembers = (code: string): Member[] => {

    const ids = io.sockets.adapter.rooms.get(code);

    const seen = new Map<string, Member>();

    if (ids) for (const id of ids) {

        const u = io.sockets.sockets.get(id)?.data?.sessionUsers?.[code];

        if (u && u.userId && !seen.has(u.userId)) seen.set(u.userId, { ...u, isHost: u.userId === sessionHosts.get(code) });

    }

    // Anfitrión primero, luego por nombre

    return [...seen.values()].sort((a, b) => Number(b.isHost) - Number(a.isHost) || a.username.localeCompare(b.username));

};



const broadcastMembers = (code: string) => io.to(code).emit('session-members', { code, members: getMembers(code) });

const systemChat = (code: string, message: string, kind: 'join' | 'leave' | 'info' = 'info') => {
    const msgId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    io.to(code).emit('receive-chat', { id: msgId, system: true, kind, message, time: new Date() });
};

const userStillInRoom = (code: string, userId: string) => getMembers(code).some(m => m.userId === userId);

// Si el anfitrión se marcha, transferir automáticamente la corona al siguiente miembro activo
const ensureHostInRoom = async (code: string) => {
    const currentHost = sessionHosts.get(code);
    const members = getMembers(code);
    if (members.length === 0) return;

    const hostStillPresent = members.some(m => m.userId === currentHost);
    if (!hostStillPresent) {
        const newHost = members[0];
        sessionHosts.set(code, newHost.userId);
        await pool.execute('UPDATE sessions SET host_id = ? WHERE code = ?', [newHost.userId, code]).catch(() => {});
        broadcastMembers(code);
        systemChat(code, `${newHost.username} es ahora el nuevo anfitrión de la sesión 👑`, 'info');
    }
};

const announceLeave = (code: string, u: { userId: string; username: string }, delayed: boolean) => {
    const key = `${code}:${u.userId}`;
    const doIt = () => {
        pendingLeaves.delete(key);
        broadcastMembers(code);
        if (!userStillInRoom(code, u.userId)) {
            systemChat(code, `${u.username} ha salido de la sesión 👋`, 'leave');
            ensureHostInRoom(code);
        }
    };
    if (!delayed) return doIt();
    broadcastMembers(code);
    if (pendingLeaves.has(key)) clearTimeout(pendingLeaves.get(key)!);
    pendingLeaves.set(key, setTimeout(doIt, LEAVE_ANNOUNCE_DELAY_MS));
};



io.on('connection', (socket) => {

    socket.on('identify', (uid) => { socket.join(`user_${uid}`); });



    // Unirse a una sesión. Valida que el código exista y responde con un "ack"

    // que incluye el estado actual (canción, posición, cola...) para sincronizar.

    socket.on('join-session', async (payload: any, ack?: (res: any) => void) => {

        const reply = typeof ack === 'function' ? ack : () => {};

        try {

            const code = String(payload?.code ?? '').trim().toUpperCase();

            if (!/^[A-Z0-9]{4,10}$/.test(code)) return reply({ ok: false, error: 'INVALID_CODE' });



            const [rows]: any = await pool.execute('SELECT code, host_id FROM sessions WHERE code = ?', [code]);

            if (!rows.length) return reply({ ok: false, error: 'SESSION_NOT_FOUND' });

            sessionHosts.set(code, String(rows[0].host_id));



            const u = cleanUser(payload?.user);

            if (!u.userId) return reply({ ok: false, error: 'INVALID_USER' });

            // Foto y nombre se leen de la BD (no se fía del cliente).

            const [urows]: any = await pool.execute('SELECT username, profile_pic_path FROM users WHERE id = ?', [u.userId]);

            if (urows[0]) { u.username = String(urows[0].username).slice(0, 40); u.avatar = urows[0].profile_pic_path || null; }



            const wasIn = userStillInRoom(code, u.userId);     // ya estaba (otra pestaña)

            const key = `${code}:${u.userId}`;

            const wasPendingLeave = pendingLeaves.has(key);    // vuelve tras una recarga/reconexión

            if (wasPendingLeave) { clearTimeout(pendingLeaves.get(key)!); pendingLeaves.delete(key); }



            socket.data.sessionUsers = { ...(socket.data.sessionUsers ?? {}), [code]: u };

            socket.join(code);

            cancelSessionDeletion(code);



            broadcastMembers(code);

            io.to(code).emit('user-joined', payload?.user);

            if (!wasIn && !wasPendingLeave) {

                systemChat(code, `${u.username} ha entrado a la sesión. ¡Saludad! 👋`, 'join');

            }

            const list = getMembers(code);

            reply({ ok: true, code, members: list.length, membersList: list, state: snapshot(code) });

        } catch (err) {

            console.error('join-session error:', err);

            reply({ ok: false, error: 'SERVER_ERROR' });

        }

    });



    socket.on('leave-session', ({ code }: any = {}) => {

        if (!code) return;

        const c = String(code).toUpperCase();

        const u = socket.data.sessionUsers?.[c];

        socket.leave(c);

        if (socket.data.sessionUsers) delete socket.data.sessionUsers[c];

        if (u) {
            announceLeave(c, u, false);
            ensureHostInRoom(c);
        }
        if (SESSION_CODE_RE.test(c) && roomSize(c) === 0) scheduleSessionDeletion(c);

    });



    // Desconexión (cerrar pestaña, perder red...): el socket aún figura en sus salas.

    socket.on('disconnecting', () => {

        for (const room of socket.rooms) {

            if (!SESSION_CODE_RE.test(room)) continue;

            if (roomSize(room) <= 1) scheduleSessionDeletion(room);

            const u = socket.data.sessionUsers?.[room];

            if (u) {

                // El socket sigue en la sala en este evento: lo quitamos ya para que la lista sea correcta.

                socket.leave(room);

                delete socket.data.sessionUsers[room];

                announceLeave(room, u, true);

            }

        }

    });



    // Re-sincronizar bajo demanda (p. ej. al darle a play tras un autoplay bloqueado).

    socket.on('get-session-state', ({ code }: any = {}, ack?: (res: any) => void) => {

        const c = String(code ?? '').toUpperCase();

        if (typeof ack === 'function') ack({ ok: socket.rooms.has(c), state: snapshot(c) });

    });



    // Comandos que cambian lo que suena para todos: solo el anfitrión puede darlos.

    // El resto de la sesión solo escucha, así no hay peleas por el control.

    const HOST_ONLY_COMMANDS = new Set(['play-track', 'toggle-play', 'seek', 'toggle-shuffle', 'toggle-loop', 'sync-time']);

    socket.on('send-command', ({ code, command, data }) => {
        const c = String(code ?? '').trim().toUpperCase();
        if (!c || !socket.rooms.has(c)) return;

        if (HOST_ONLY_COMMANDS.has(command)) {
            const u = socket.data.sessionUsers?.[c];
            if (!u || sessionHosts.get(c) !== u.userId) return;
        }

        trackCommand(c, command, data);
        socket.to(c).emit('receive-command', { command, data });
    });



    // Ceder el control a otra persona de la sesión. Solo puede hacerlo el anfitrión actual.

    socket.on('transfer-host', async ({ code, targetUserId }: any = {}, ack?: (res: any) => void) => {

        const reply = typeof ack === 'function' ? ack : () => {};

        try {

            const c = String(code ?? '').trim().toUpperCase();

            const caller = socket.data.sessionUsers?.[c];

            if (!caller) return reply({ ok: false, error: 'NOT_IN_SESSION' });

            if (sessionHosts.get(c) !== caller.userId) return reply({ ok: false, error: 'NOT_HOST' });



            const target = String(targetUserId ?? '');

            if (!target || !userStillInRoom(c, target)) return reply({ ok: false, error: 'TARGET_NOT_IN_SESSION' });



            sessionHosts.set(c, target);

            await pool.execute('UPDATE sessions SET host_id = ? WHERE code = ?', [target, c]);



            broadcastMembers(c);

            const newHost = getMembers(c).find(m => m.userId === target);

            systemChat(c, `${newHost?.username ?? 'Alguien'} es ahora el anfitrión de la sesión 👑`, 'info');

            reply({ ok: true });

        } catch (err) {

            console.error('transfer-host error:', err);

            reply({ ok: false, error: 'SERVER_ERROR' });

        }

    });

    socket.on('send-chat', ({ code, user, message }) => {
        const c = String(code ?? '').trim().toUpperCase();
        const text = String(message ?? '').trim().slice(0, 500);
        if (!c || !text || !socket.rooms.has(c)) return;
        const msgId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        io.to(c).emit('receive-chat', {
            id: msgId,
            user: socket.data.sessionUsers?.[c] ?? user,
            message: text,
            time: new Date()
        });
    });

    socket.on('send-reaction', ({ code, messageId, reaction, userId }) => {
        const c = String(code ?? '').trim().toUpperCase();
        if (!c || !socket.rooms.has(c) || !messageId || !reaction) return;
        const effectiveUserId = String(userId ?? socket.data.sessionUsers?.[c]?.userId ?? '');
        io.to(c).emit('receive-reaction', {
            messageId,
            userId: effectiveUserId,
            reaction
        });
    });

    socket.on('vote-queue-track', ({ code, songId, userId }) => {
        const c = String(code ?? '').trim().toUpperCase();
        if (!c || !socket.rooms.has(c) || !songId) return;
        const st = getSessionState(c);
        if (!st.votes) st.votes = {};
        const effectiveUserId = String(userId ?? socket.data.sessionUsers?.[c]?.userId ?? '');
        if (!effectiveUserId) return;
        const sid = String(songId);
        const currentVoters = Array.isArray(st.votes[sid]) ? st.votes[sid] : [];
        if (currentVoters.includes(effectiveUserId)) {
            st.votes[sid] = currentVoters.filter(id => id !== effectiveUserId);
            if (st.votes[sid].length === 0) delete st.votes[sid];
        } else {
            st.votes[sid] = [...currentVoters, effectiveUserId];
        }
        st.queue = reorderQueueByVotes(st.queue, st.songId, st.votes);
        if (Array.isArray(st.shuffledQueue) && st.shuffledQueue.length > 0) {
            st.shuffledQueue = reorderQueueByVotes(st.shuffledQueue, st.songId, st.votes);
        }
        io.to(c).emit('session-votes-updated', {
            votes: st.votes,
            queue: st.queue,
            shuffledQueue: st.shuffledQueue
        });
    });

    socket.on('propose-queue-track', ({ code, song, user }) => {
        const c = String(code ?? '').trim().toUpperCase();
        if (!c || !socket.rooms.has(c) || !song?.id) return;
        const st = getSessionState(c);
        if (!st.votes) st.votes = {};
        const u = socket.data.sessionUsers?.[c] ?? cleanUser(user);
        const effectiveUserId = String(u?.userId || '');
        const sid = String(song.id);
        const { lyrics, lore_data, ...cleanSong } = song;

        const insertIntoList = (list: any[]) => {
            const arr = Array.isArray(list) ? [...list] : [];
            const existingIdx = arr.findIndex((s: any) => String(s?.id) === sid);
            const curIdx = st.songId ? arr.findIndex((s: any) => String(s?.id) === String(st.songId)) : -1;
            if (existingIdx === -1) {
                if (curIdx >= 0) {
                    arr.splice(curIdx + 1, 0, cleanSong);
                } else {
                    arr.push(cleanSong);
                }
            } else if (curIdx >= 0 && existingIdx < curIdx) {
                const [item] = arr.splice(existingIdx, 1);
                const newCurIdx = arr.findIndex((s: any) => String(s?.id) === String(st.songId));
                arr.splice(newCurIdx + 1, 0, item || cleanSong);
            }
            return arr;
        };

        st.queue = insertIntoList(st.queue);
        if (st.isShuffle || (Array.isArray(st.shuffledQueue) && st.shuffledQueue.length > 0)) {
            st.shuffledQueue = insertIntoList(st.shuffledQueue);
        }

        if (effectiveUserId) {
            const currentVoters = Array.isArray(st.votes[sid]) ? st.votes[sid] : [];
            if (!currentVoters.includes(effectiveUserId)) {
                st.votes[sid] = [...currentVoters, effectiveUserId];
            }
        }

        st.queue = reorderQueueByVotes(st.queue, st.songId, st.votes);
        if (Array.isArray(st.shuffledQueue) && st.shuffledQueue.length > 0) {
            st.shuffledQueue = reorderQueueByVotes(st.shuffledQueue, st.songId, st.votes);
        }

        io.to(c).emit('session-votes-updated', {
            votes: st.votes,
            queue: st.queue,
            shuffledQueue: st.shuffledQueue
        });
        systemChat(c, `🎵 ${u?.username || 'Alguien'} ha propuesto "${cleanSong.title}" en la cola`, 'info');
    });

    socket.on('send-live-reaction', ({ code, emoji, user }) => {
        const c = String(code ?? '').trim().toUpperCase();
        if (!c || !socket.rooms.has(c) || !emoji) return;
        const u = socket.data.sessionUsers?.[c] ?? cleanUser(user);
        const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        io.to(c).emit('receive-live-reaction', {
            id,
            emoji: String(emoji).slice(0, 8),
            username: u?.username || 'Alguien',
            userId: u?.userId || ''
        });
    });

    socket.on('send-private-message', ({ sender, receiverId, message }) => { io.to(`user_${receiverId}`).emit('receive-private-message', { sender_id: sender.userId, receiver_id: receiverId, message, created_at: new Date() }); });

    socket.on('send-session-invite', ({ senderName, receiverId, code }) => { io.to(`user_${receiverId}`).emit('receive-session-invite', { from: senderName, code }); });

});

// --- AUTO-BUSCADOR MASIVO DE TABS (SONGSTERR) Y VÍDEOS OFICIALES (YOUTUBE) ---
const normalizeSlugWords = (str: string): string[] => {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3 && !['the', 'and', 'for', 'with', 'remaster', 'remastered', 'deluxe', 'edition', 'version'].includes(w));
};

const findSongsterrTabUrl = async (title: string, artist: string): Promise<string | null> => {
    try {
        const cleanTitle = cleanSongQueryTerm(title);
        const cleanArtist = cleanPrimaryArtist(artist);
        if (!cleanTitle || !cleanArtist) return null;

        const url = `https://www.songsterr.com/a/wa/bestMatchForQueryString?s=${encodeURIComponent(cleanTitle)}&a=${encodeURIComponent(cleanArtist)}`;
        const res = await fetch(url, {
            redirect: 'manual',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
            },
            signal: AbortSignal.timeout(7000)
        });

        const loc = res.headers.get('location') || '';
        const match = loc.match(/(\/a\/wsa\/([a-z0-9-]+)-tab-s\d+)/i);
        if (!match) return null;

        const pathPart = match[1];
        const slug = match[2].toLowerCase();
        const titleWords = normalizeSlugWords(cleanTitle);
        const artistWords = normalizeSlugWords(cleanArtist);

        // Validar que el slug devuelto por Songsterr coincida al menos parcialmente con el título o artista
        const hasTitleMatch = titleWords.length === 0 || titleWords.some(w => slug.includes(w));
        const hasArtistMatch = artistWords.length === 0 || artistWords.some(w => slug.includes(w));
        if (!hasTitleMatch && !hasArtistMatch) {
            return null;
        }

        return `https://www.songsterr.com${pathPart}`;
    } catch {
        return null;
    }
};

const findOfficialYouTubeUrl = async (title: string, artist: string): Promise<string | null> => {
    try {
        const cleanTitle = cleanSongQueryTerm(title);
        const cleanArtist = cleanPrimaryArtist(artist);
        if (!cleanTitle || !cleanArtist) return null;

        const query = `${cleanArtist} - ${cleanTitle} official music video`;
        const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
        const res = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                'Accept-Language': 'en-US,en;q=0.9'
            },
            signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) return null;
        const html = await res.text();
        const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
        if (match && match[1]) {
            return `https://www.youtube.com/watch?v=${match[1]}`;
        }
        return null;
    } catch {
        return null;
    }
};

let autoFillLinksState = {
    running: false,
    processed: 0,
    total: 0,
    tabsAdded: 0,
    videosAdded: 0,
    currentTrack: ''
};

app.get('/api/admin/auto-fill-links/status', authenticateToken, (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: 'Forbidden' });
    }
    res.json(autoFillLinksState);
});

app.post('/api/admin/auto-fill-links', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: 'Forbidden: Admins only' });
    }

    if (autoFillLinksState.running) {
        return res.json({ alreadyRunning: true, ...autoFillLinksState });
    }

    try {
        const [tracks]: any = await pool.execute(`
            SELECT id, title, artist, tabs_url, video_url
            FROM tracks
            WHERE (tabs_url IS NULL OR TRIM(tabs_url) = '')
               OR (video_url IS NULL OR TRIM(video_url) = '')
            ORDER BY id DESC
        `);

        const list = Array.isArray(tracks) ? tracks : [];
        autoFillLinksState = {
            running: true,
            processed: 0,
            total: list.length,
            tabsAdded: 0,
            videosAdded: 0,
            currentTrack: list[0] ? `${list[0].artist} - ${list[0].title}` : ''
        };

        res.json({ started: true, ...autoFillLinksState });

        // Ejecutar en segundo plano por lotes para no bloquear ni sufrir timeouts de Cloudflare
        (async () => {
            try {
                console.log(`🎸🎬 [Auto-Fill Links] Iniciando búsqueda para ${list.length} canciones sin tab o vídeo...`);
                const BATCH_SIZE = 3;

                for (let i = 0; i < list.length; i += BATCH_SIZE) {
                    const batch = list.slice(i, i + BATCH_SIZE);
                    await Promise.all(batch.map(async (track: any) => {
                        const needsTab = !track.tabs_url || !String(track.tabs_url).trim();
                        const needsVideo = !track.video_url || !String(track.video_url).trim();
                        autoFillLinksState.currentTrack = `${track.artist} - ${track.title}`;

                        let newTabUrl: string | null = null;
                        let newVideoUrl: string | null = null;

                        const [tabRes, videoRes] = await Promise.all([
                            needsTab ? findSongsterrTabUrl(track.title, track.artist) : Promise.resolve(null),
                            needsVideo ? findOfficialYouTubeUrl(track.title, track.artist) : Promise.resolve(null)
                        ]);

                        newTabUrl = tabRes;
                        newVideoUrl = videoRes;

                        if (newTabUrl || newVideoUrl) {
                            await pool.execute(
                                `UPDATE tracks
                                 SET tabs_url = COALESCE(NULLIF(TRIM(tabs_url), ''), ?),
                                     video_url = COALESCE(NULLIF(TRIM(video_url), ''), ?)
                                 WHERE id = ?`,
                                [newTabUrl || track.tabs_url || null, newVideoUrl || track.video_url || null, track.id]
                            );
                            if (newTabUrl) autoFillLinksState.tabsAdded++;
                            if (newVideoUrl) autoFillLinksState.videosAdded++;
                        }

                        autoFillLinksState.processed++;
                    }));

                    await new Promise(r => setTimeout(r, 220));
                }
                console.log(`✅ [Auto-Fill Links] Completado. Tabs añadidos: ${autoFillLinksState.tabsAdded}, Vídeos añadidos: ${autoFillLinksState.videosAdded}`);
            } catch (err) {
                console.error('❌ [Auto-Fill Links] Error en proceso de fondo:', err);
            } finally {
                autoFillLinksState.running = false;
                autoFillLinksState.currentTrack = '';
            }
        })();
    } catch (error) {
        console.error('Error iniciando auto-fill-links:', error);
        autoFillLinksState.running = false;
        res.status(500).json({ error: 'Error al iniciar la búsqueda automática de links' });
    }
});

// --- RUTA API PARA PURGAR Y UNIFICAR PORTADAS DE ÁLBUMES ---
app.post('/api/admin/purge-album-covers', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: "Forbidden: Admins only" });
    }

    let albumsCount = 0;
    let updatedTracksCount = 0;
    let deletedFilesCount = 0;

    try {
        console.log(`💿 Iniciando purga y normalización inteligente de álbumes...`);
        const b2FilesSet = isB2Configured() ? new Set(await listB2Files()) : new Set<string>();

        const [albums]: any = await pool.execute(`
            SELECT DISTINCT artist, album 
            FROM tracks 
            WHERE album IS NOT NULL AND album != '' AND album != 'Unknown Album'
        `);

        albumsCount = albums.length;

        const hasValidMediaAsset = (mediaPath?: string | null): boolean => {
            if (!mediaPath || mediaPath === '') return false;
            const diskPath = resolveDiskPath(mediaPath);
            if (diskPath && fs.existsSync(diskPath)) return true;
            const filename = path.basename(String(mediaPath).split('?')[0]);
            return Boolean(filename && b2FilesSet.has(filename));
        };

        for (const item of albums) {
            const { artist, album } = item;
            
            // Obtenemos todas las pistas del álbum. 
            // Ordenamos inteligentemente: primero las que tienen track_number válido y cover_path no nulo.
            const [tracks]: any = await pool.execute(`
                SELECT id, title, track_number, cover_path, animated_cover_path 
                FROM tracks 
                WHERE artist = ? AND album = ? 
                ORDER BY 
                    CASE WHEN cover_path IS NOT NULL AND cover_path != '' THEN 0 ELSE 1 END,
                    CASE WHEN track_number IS NOT NULL AND track_number > 0 THEN track_number ELSE 9999 END ASC,
                    id ASC
            `, [artist, album]);

            if (tracks.length <= 1) continue;

            // Elegimos como maestra la primera pista cuya portada EXISTA físicamente en el disco duro o en Backblaze B2
            const masterTrack = tracks.find((t: any) => hasValidMediaAsset(t.cover_path));
            if (!masterTrack) continue; // Si ninguna canción del álbum tiene portada válida, no destruimos nada

            const masterCover = normalizeMediaPath(masterTrack.cover_path);
            const masterAnimTrack = tracks.find((t: any) => hasValidMediaAsset(t.animated_cover_path));
            const masterAnimCover = masterAnimTrack ? normalizeMediaPath(masterAnimTrack.animated_cover_path) : null;

            if (masterTrack.cover_path !== masterCover) {
                await pool.execute('UPDATE tracks SET cover_path = ? WHERE id = ?', [masterCover, masterTrack.id]);
            }

            // Aplicamos la portada maestra a TODAS las demás pistas del álbum
            for (let i = 0; i < tracks.length; i++) {
                const currentTrack = tracks[i];
                if (currentTrack.id === masterTrack.id) continue;

                const oldCover = currentTrack.cover_path;
                const oldAnim = currentTrack.animated_cover_path;

                const newCover = masterCover;
                const newAnimCover = masterAnimCover || normalizeMediaPath(oldAnim);

                const coverChanged = normalizeMediaPath(oldCover) !== newCover;
                const animChanged = Boolean(masterAnimCover && normalizeMediaPath(oldAnim) !== masterAnimCover);

                if (coverChanged || animChanged) {
                    await pool.execute(
                        'UPDATE tracks SET cover_path = ?, animated_cover_path = ? WHERE id = ?',
                        [newCover, newAnimCover, currentTrack.id]
                    );
                    updatedTracksCount++;

                    if (coverChanged && oldCover) {
                        const deleted = await unlinkTrackAssetIfUnused(oldCover, currentTrack.id);
                        if (deleted) deletedFilesCount++;
                    }
                    if (animChanged && oldAnim) {
                        const deleted = await unlinkTrackAssetIfUnused(oldAnim, currentTrack.id);
                        if (deleted) deletedFilesCount++;
                    }
                }
            }
        }

        res.json({
            success: true,
            albumsProcessed: albumsCount,
            processedAlbums: albumsCount,
            updatedTracks: updatedTracksCount,
            tracksUpdated: updatedTracksCount,
            deletedFiles: deletedFilesCount,
            filesDeleted: deletedFilesCount
        });

    } catch (error) {
        console.error("❌ Error en la purga inteligente:", error);
        res.status(500).json({ error: "Error interno al purgar portadas" });
    }
});

// Auto-reparación de portadas perdidas (extrae del FLAC/MP3 en disco o Backblaze B2, o descarga de iTunes SOLO si el archivo no existe en ningún sitio)
const healInFlight = new Map<string, Promise<string | null>>();

const streamToBuffer = async (stream: NodeJS.ReadableStream, maxBytes = 2 * 1024 * 1024): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    let total = 0;
    return new Promise((resolve, reject) => {
        stream.on('data', (chunk: Buffer) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            chunks.push(buf);
            total += buf.length;
            if (total >= maxBytes) {
                try { (stream as any).destroy?.(); } catch {}
                resolve(Buffer.concat(chunks));
            }
        });
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', (err) => {
            if (chunks.length > 0) resolve(Buffer.concat(chunks));
            else reject(err);
        });
    });
};

const getJpegDimensions = (buf: Buffer | null): { width: number; height: number } | null => {
    if (!buf || buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
    let i = 2;
    while (i + 9 < buf.length) {
        if (buf[i] !== 0xFF) { i++; continue; }
        const marker = buf[i + 1];
        if (marker === 0xFF) { i++; continue; }
        if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xC0 && marker <= 0xC3) {
            return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
    }
    return null;
};

const extractEmbeddedCoverFromTrackAudio = async (track: any): Promise<Buffer | null> => {
    if (!track?.file_path) return null;
    try {
        const mm: any = await import('music-metadata');
        const audioDiskPath = resolveDiskPath(track.file_path);
        if (audioDiskPath && fs.existsSync(audioDiskPath)) {
            const meta = await mm.parseFile(audioDiskPath, { skipCovers: false });
            const pic = meta?.common?.picture?.[0];
            if (pic?.data && pic.data.length > 0) {
                return Buffer.from(pic.data);
            }
        }
        if (isB2Configured()) {
            const audioFilename = path.basename(String(track.file_path).split('?')[0]);
            if (audioFilename && audioFilename !== '.' && audioFilename !== '..') {
                const b2Obj = await getB2ObjectStream(audioFilename, 'bytes=0-2097151');
                if (b2Obj?.stream) {
                    const headerBuf = await streamToBuffer(b2Obj.stream, 2 * 1024 * 1024);
                    const ext = path.extname(audioFilename).toLowerCase();
                    const mimeType = ext === '.flac' ? 'audio/flac' : 'audio/mpeg';
                    const meta = await mm.parseBuffer(headerBuf, { mimeType }, { skipCovers: false });
                    const pic = meta?.common?.picture?.[0];
                    if (pic?.data && pic.data.length > 0) {
                        return Buffer.from(pic.data);
                    }
                }
            }
        }
    } catch {}
    return null;
};

const healTrackCoverToDisk = async (track: any, knownMissingInB2 = false): Promise<string | null> => {
    const rawCover = track.cover_path ? String(track.cover_path).trim() : '';
    const existingDisk = rawCover ? resolveDiskPath(rawCover) : null;
    if (existingDisk && fs.existsSync(existingDisk)) {
        const norm = normalizeMediaPath(rawCover);
        if (norm && norm !== rawCover) {
            await pool.execute('UPDATE tracks SET cover_path = ? WHERE id = ?', [norm, track.id]);
        }
        return existingDisk;
    }

    const filename = rawCover
        ? path.basename(rawCover.split('?')[0])
        : `healed-${track.id}-${Date.now()}.jpg`;
    const destPath = path.join(uploadDir, filename);
    const normalizedDbPath = `/uploads/${filename}`;

    if (healInFlight.has(filename)) {
        return healInFlight.get(filename)!;
    }

    const job = (async (): Promise<string | null> => {
        try {
            // 0. Si Backblaze B2 está activo y aún no hemos comprobado si la portada existe en B2,
            // verificar primero en B2 para NUNCA pisar una portada sana con una de iTunes.
            if (rawCover && isB2Configured() && !knownMissingInB2) {
                const existsInB2 = await checkB2FileExists(filename);
                if (existsInB2) {
                    const norm = normalizeMediaPath(rawCover);
                    if (norm && norm !== rawCover) {
                        await pool.execute('UPDATE tracks SET cover_path = ? WHERE id = ?', [norm, track.id]);
                    }
                    return normalizedDbPath;
                }
            }

            // 1. Intentar extraer la carátula embebida del propio archivo de audio (.flac / .mp3) en disco o Backblaze B2
            const embeddedPic = await extractEmbeddedCoverFromTrackAudio(track);
            if (embeddedPic && embeddedPic.length > 0) {
                fs.writeFileSync(destPath, embeddedPic);
                await pool.execute('UPDATE tracks SET cover_path = ? WHERE id = ?', [normalizedDbPath, track.id]);
                console.log(`🎨 Portada restaurada desde audio embebido para "${track.title}" -> ${filename}`);
                return destPath;
            }

            // 2. Fallback: descargar carátula de alta resolución desde iTunes API
            const queries = [
                `${track.artist || ''} ${track.title || ''}`.trim(),
                `${track.artist || ''} ${track.album || ''}`.trim()
            ].filter(Boolean);

            for (const q of queries) {
                try {
                    const searchRes = await axios.get('https://itunes.apple.com/search', {
                        params: { term: q, entity: 'song', limit: 5 },
                        timeout: 10000
                    });
                    const results: any[] = searchRes.data?.results || [];
                    const match = results.find((r) => r.artworkUrl100) || results[0];
                    if (match?.artworkUrl100) {
                        const artworkUrl = String(match.artworkUrl100).replace('100x100bb', '600x600bb');
                        const imgRes = await axios.get(artworkUrl, {
                            responseType: 'arraybuffer',
                            timeout: 12000,
                            headers: { 'User-Agent': 'Mozilla/5.0 (AuraMusic/2.0)' }
                        });
                        if (imgRes.data && imgRes.data.byteLength > 0) {
                            fs.writeFileSync(destPath, Buffer.from(imgRes.data));
                            await pool.execute('UPDATE tracks SET cover_path = ? WHERE id = ?', [normalizedDbPath, track.id]);
                            console.log(`🌐 Portada restaurada desde iTunes para "${track.title}" -> ${filename}`);
                            return destPath;
                        }
                    }
                } catch {}
            }
        } catch (err) {
            console.warn(`No se pudo auto-restaurar portada de "${track.title}":`, err);
        } finally {
            healInFlight.delete(filename);
        }
        return null;
    })();

    healInFlight.set(filename, job);
    return job;
};

// Localiza el archivo default-cover.jpg (o "default cover.jpg") en uploads
const resolveDefaultCoverDiskPath = (): string | null => {
    const candidates = ['default_cover.jpg', 'default-cover.jpg', 'default cover.jpg', 'default-cover.png', 'default-cover.webp'];
    const dirs = [
        uploadDir,
        path.join(ROOT_DIR, 'public', 'uploads'),
        path.join(DIST_DIR, 'uploads'),
        path.join(ROOT_DIR, 'public'),
        DIST_DIR
    ];
    for (const d of dirs) {
        for (const name of candidates) {
            const p = path.join(d, name);
            if (fs.existsSync(p)) return p;
        }
    }
    return null;
};

const readCurrentCoverBytes = async (coverFilename: string, diskPath: string | null): Promise<Buffer | null> => {
    try {
        if (diskPath && fs.existsSync(diskPath)) {
            return fs.readFileSync(diskPath);
        }
        if (isB2Configured() && coverFilename) {
            const b2Obj = await getB2ObjectStream(coverFilename);
            if (b2Obj?.stream) {
                return await streamToBuffer(b2Obj.stream, 5 * 1024 * 1024);
            }
        }
    } catch {}
    return null;
};

const healMissingCoversOnStartup = async () => {
    try {
        const [tracks]: any = await pool.execute('SELECT id, title, artist, album, file_path, cover_path FROM tracks');
        let healedCount = 0;
        let restoredEmbeddedCount = 0;
        const defaultCoverDisk = resolveDefaultCoverDiskPath();
        const defaultCoverDbPath = defaultCoverDisk ? `/uploads/${path.basename(defaultCoverDisk)}` : '/uploads/default-cover.jpg';

        // Consultar de una sola vez qué archivos existen en Backblaze B2 (con fallback si la key no tiene permiso de listado)
        let b2FilesSet = new Set<string>();
        let b2ListSucceeded = false;
        if (isB2Configured()) {
            try {
                b2FilesSet = new Set(await listB2Files());
                b2ListSucceeded = true;
            } catch (err: any) {
                console.warn('⚠️ No se pudo listar el bucket B2 de una vez, se comprobará archivo por archivo:', err?.message || err);
            }
        }

        // 1. Restauración única de portadas que habían sido sobrescritas por el fallback de iTunes (600x600)
        // extrayendo la portada original embebida directamente del archivo .flac/.mp3 (en disco o B2)
        // y eliminando la portada antigua de iTunes tanto del disco como del bucket de Backblaze B2.
        const embeddedRestoreMarker = path.join(uploadDir, '.b2-embedded-covers-restored-v2');
        if (!fs.existsSync(embeddedRestoreMarker)) {
            console.log('🔍 Verificando portadas sobrescritas por iTunes (600x600) para restaurar desde los archivos .flac/.mp3...');
            const tracksByCover = new Map<string, any[]>();
            for (const t of tracks || []) {
                if (t.cover_path) {
                    const list = tracksByCover.get(t.cover_path) || [];
                    list.push(t);
                    tracksByCover.set(t.cover_path, list);
                }
            }

            const entries = Array.from(tracksByCover.entries());
            const CONCURRENCY = 4;
            for (let i = 0; i < entries.length; i += CONCURRENCY) {
                const batch = entries.slice(i, i + CONCURRENCY);
                await Promise.all(batch.map(async ([oldCoverPath, groupTracks]) => {
                    const sampleTrack = groupTracks[0];
                    try {
                        const oldFilename = path.basename(String(oldCoverPath).split('?')[0]);
                        if (!oldFilename || oldFilename.startsWith('emb-') || /default[-_\s]?cover/i.test(oldFilename)) return;

                        const diskPath = resolveDiskPath(oldCoverPath);
                        const currBytes = await readCurrentCoverBytes(oldFilename, diskPath);
                        const dims = getJpegDimensions(currBytes);
                        const isItunes600 = dims && dims.width === 600 && dims.height === 600;
                        if (currBytes && !isItunes600) return;

                        let embeddedPic: Buffer | null = null;
                        for (const candidate of groupTracks.slice(0, 3)) {
                            embeddedPic = await extractEmbeddedCoverFromTrackAudio(candidate);
                            if (embeddedPic && embeddedPic.length > 0 && (!currBytes || Math.abs(embeddedPic.length - currBytes.length) > 64)) {
                                break;
                            }
                        }
                        if (!embeddedPic || embeddedPic.length === 0) return;
                        if (currBytes && Math.abs(embeddedPic.length - currBytes.length) <= 64) return;

                        const newFilename = `emb-${sampleTrack.id}-${Date.now()}.jpg`;
                        const newDiskPath = path.join(uploadDir, newFilename);
                        const newDbPath = `/uploads/${newFilename}`;

                        fs.writeFileSync(newDiskPath, embeddedPic);
                        if (isB2Configured()) {
                            await uploadToB2(newFilename, embeddedPic, 'image/jpeg', embeddedPic.length);
                            b2FilesSet.add(newFilename);
                        }
                        await pool.execute('UPDATE tracks SET cover_path = ? WHERE cover_path = ?', [newDbPath, oldCoverPath]);

                        // Eliminar la portada antigua de iTunes del disco local y del bucket Backblaze B2
                        if (diskPath && fs.existsSync(diskPath)) {
                            try {
                                fs.unlinkSync(diskPath);
                            } catch {}
                        }
                        if (isB2Configured()) {
                            await deleteFromB2(oldFilename).catch(() => {});
                            b2FilesSet.delete(oldFilename);
                        }

                        restoredEmbeddedCount++;
                        console.log(`🎨 Restaurada portada original desde audio (${sampleTrack.album || sampleTrack.title}) -> ${newFilename} (borrada antigua: ${oldFilename})`);
                    } catch (err: any) {
                        console.warn(`Aviso restaurando portada embebida de "${sampleTrack?.title}":`, err?.message || err);
                    }
                }));
            }

            try {
                fs.writeFileSync(embeddedRestoreMarker, new Date().toISOString());
            } catch {}
            if (restoredEmbeddedCount > 0) {
                console.log(`✅ Restauración desde audio completada: ${restoredEmbeddedCount} portadas originales recuperadas y portadas de iTunes eliminadas.`);
            }
        }

        // Recargar lista tras posibles actualizaciones de cover_path
        const [freshTracks]: any = await pool.execute('SELECT id, title, artist, album, file_path, cover_path FROM tracks');

        for (const track of freshTracks || []) {
            if (track.cover_path && String(track.cover_path).includes('/uploads/') && String(track.cover_path).startsWith('http')) {
                const norm = normalizeMediaPath(track.cover_path);
                if (norm) {
                    await pool.execute('UPDATE tracks SET cover_path = ? WHERE id = ?', [norm, track.id]);
                    track.cover_path = norm;
                }
            }

            const coverFilename = track.cover_path
                ? path.basename(String(track.cover_path).split('?')[0])
                : null;
            const diskPath = track.cover_path ? resolveDiskPath(track.cover_path) : null;
            const existsOnDisk = Boolean(diskPath && fs.existsSync(diskPath));
            const existsInB2 = Boolean(
                coverFilename &&
                isB2Configured() &&
                (b2ListSucceeded ? b2FilesSet.has(coverFilename) : await checkB2FileExists(coverFilename))
            );

            if (existsInB2 || existsOnDisk) {
                continue;
            }

            const restored = await healTrackCoverToDisk(track, true);
            if (restored) {
                if (isB2Configured() && fs.existsSync(restored)) {
                    await syncFileToB2(path.basename(restored), restored, 'image/jpeg', undefined, false);
                }
                healedCount++;
            } else if (defaultCoverDisk) {
                await pool.execute('UPDATE tracks SET cover_path = ? WHERE id = ?', [defaultCoverDbPath, track.id]);
                console.log(`🖼️ Asignada portada por defecto (${defaultCoverDbPath}) a "${track.title}"`);
            }
            await new Promise((r) => setTimeout(r, 200));
        }
        if (healedCount > 0) {
            console.log(`✨ Auto-reparación completada: ${healedCount} portadas recuperadas en ${uploadDir}`);
        }
    } catch (e) {
        console.warn("Aviso en auto-reparación inicial de portadas:", e);
    }
};

// Soportar tanto /default-cover.jpg como /uploads/default-cover.jpg
app.get(['/default_cover.jpg', '/default-cover.jpg', '/uploads/default_cover.jpg', '/uploads/default-cover.jpg', '/uploads/default%20cover.jpg'], async (req, res, next) => {
    const fallback = resolveDefaultCoverDiskPath();
    if (fallback && fs.existsSync(fallback)) {
        return res.sendFile(fallback);
    }
    if (isB2Configured()) {
        try {
            const b2Obj = await getB2ObjectStream('default_cover.jpg');
            if (b2Obj?.stream) {
                res.setHeader('Content-Type', b2Obj.contentType || 'image/jpeg');
                res.setHeader('Cache-Control', 'public, max-age=86400');
                return b2Obj.stream.pipe(res);
            }
        } catch {}
    }
    next();
});



// Endpoint de miniaturas responsivas para portadas:
// Intercepta peticiones /uploads/:filename?w=... antes de que express.static devuelva el archivo original gigante.
// Permite que móviles y pantallas de distintas densidades carguen exactamente la resolución que necesitan.
const thumbsDir = path.join(uploadDir, 'thumbs');
if (!fs.existsSync(thumbsDir)) {
    try { fs.mkdirSync(thumbsDir, { recursive: true }); } catch {}
}

const ALLOWED_THUMB_WIDTHS = [150, 300, 480, 600, 800, 1000, 1200];

// Limitar concurrencia de procesamiento de imágenes con Sharp para no saturar los hilos de libuv
// ni quitarle CPU o I/O a las peticiones de streaming de audio.
let activeThumbJobs = 0;
const MAX_CONCURRENT_THUMBS = 6;
const thumbWaitQueue: (() => void)[] = [];
const acquireThumbSlot = (): Promise<void> => {
    if (activeThumbJobs < MAX_CONCURRENT_THUMBS) {
        activeThumbJobs++;
        return Promise.resolve();
    }
    return new Promise((resolve) => thumbWaitQueue.push(resolve));
};
const releaseThumbSlot = () => {
    activeThumbJobs--;
    const next = thumbWaitQueue.shift();
    if (next) {
        activeThumbJobs++;
        next();
    }
};

// Deduplicar peticiones simultáneas de la misma miniatura
const thumbJobsInFlight = new Map<string, Promise<Buffer | null>>();

const generateThumbnailBuffer = async (filename: string, targetWidth: number, cachedThumbPath: string): Promise<Buffer | null> => {
    const jobKey = `${filename}_w${targetWidth}`;
    const existingJob = thumbJobsInFlight.get(jobKey);
    if (existingJob) return existingJob;

    const job = (async (): Promise<Buffer | null> => {
        await acquireThumbSlot();
        try {
            if (fs.existsSync(cachedThumbPath)) {
                return await fs.promises.readFile(cachedThumbPath);
            }

            let sourceBuffer: Buffer | null = null;
            const localSourcePath = resolveDiskPath(filename);

            if (localSourcePath && fs.existsSync(localSourcePath)) {
                sourceBuffer = await fs.promises.readFile(localSourcePath);
            } else if (isB2Configured()) {
                const b2Obj = await getB2ObjectStream(filename);
                if (b2Obj && b2Obj.stream) {
                    const chunks: Buffer[] = [];
                    for await (const chunk of b2Obj.stream) {
                        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                    }
                    sourceBuffer = Buffer.concat(chunks);
                    if (localSourcePath && !fs.existsSync(localSourcePath)) {
                        try { await fs.promises.writeFile(localSourcePath, sourceBuffer); } catch {}
                    }
                }
            }

            if (!sourceBuffer || sourceBuffer.length === 0) {
                return null;
            }

            const sharp = (await import('sharp')).default;
            const thumbBuffer = await sharp(sourceBuffer, { failOn: 'none' })
                .rotate()
                .resize({ width: targetWidth, withoutEnlargement: true })
                .webp({ quality: 80, effort: 2 })
                .toBuffer();

            try {
                await fs.promises.writeFile(cachedThumbPath, thumbBuffer);
            } catch {}

            return thumbBuffer;
        } finally {
            releaseThumbSlot();
            thumbJobsInFlight.delete(jobKey);
        }
    })();

    thumbJobsInFlight.set(jobKey, job);
    return job;
};

const transcodedDir = path.join(uploadDir, 'transcoded');
if (!fs.existsSync(transcodedDir)) {
    try { fs.mkdirSync(transcodedDir, { recursive: true }); } catch {}
}
const transcodeJobsInFlight = new Map<string, Promise<string | null>>();

const serveAudioFileWithRange = (req: Request, res: Response, filePath: string, mime = 'audio/mpeg') => {
    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    let start = 0;
    let end = totalSize - 1;
    let isPartial = false;

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
        const parts = rangeHeader.replace(/bytes=/, '').split('-');
        start = parseInt(parts[0], 10) || 0;
        end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;
        if (start >= totalSize) start = 0;
        if (end >= totalSize) end = totalSize - 1;
        isPartial = true;
    }

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');

    if (isPartial) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', (end - start) + 1);
    } else {
        res.status(200);
        res.setHeader('Content-Length', totalSize);
    }

    const stream = fs.createReadStream(filePath, { start, end });
    res.on('close', () => { stream.destroy(); });
    return stream.pipe(res);
};

const getOrTranscodeAudio = async (filename: string, quality: 'high' | 'low'): Promise<string | null> => {
    const baseName = path.parse(filename).name;
    const cachedMp3Path = path.join(transcodedDir, `${baseName}_${quality}.mp3`);
    try {
        if (fs.existsSync(cachedMp3Path) && fs.statSync(cachedMp3Path).size > 1024) {
            return cachedMp3Path;
        }
    } catch {}

    const jobKey = `${filename}_${quality}`;
    if (transcodeJobsInFlight.has(jobKey)) {
        return transcodeJobsInFlight.get(jobKey)!;
    }

    const job = (async (): Promise<string | null> => {
        try {
            let srcPath = resolveDiskPath(`/uploads/${filename}`);
            if ((!srcPath || !fs.existsSync(srcPath)) && isB2Configured()) {
                const tempDownloadPath = path.join(uploadDir, filename);
                const downloaded = await downloadB2FileToDisk(filename, tempDownloadPath);
                if (downloaded && fs.existsSync(tempDownloadPath)) {
                    srcPath = tempDownloadPath;
                }
            }
            if (!srcPath || !fs.existsSync(srcPath)) return null;

            const bitrate = quality === 'low' ? '128k' : '320k';
            const tempOut = `${cachedMp3Path}.tmp.${Date.now()}`;

            await new Promise<void>((resolve, reject) => {
                const ff = spawn('ffmpeg', [
                    '-y',
                    '-i', srcPath!,
                    '-vn',
                    '-ar', '44100',
                    '-ac', '2',
                    '-codec:a', 'libmp3lame',
                    '-b:a', bitrate,
                    tempOut
                ], { stdio: 'ignore' });

                ff.on('error', (err) => reject(err));
                ff.on('close', (code) => {
                    if (code === 0) resolve();
                    else reject(new Error(`ffmpeg exited with code ${code}`));
                });
            });

            if (fs.existsSync(tempOut) && fs.statSync(tempOut).size > 1024) {
                fs.renameSync(tempOut, cachedMp3Path);
                return cachedMp3Path;
            }
            try { if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut); } catch {}
            return null;
        } catch (err: any) {
            console.warn(`[Transcode] Fallback a audio original para ${filename} (${quality}):`, err?.message || err);
            return null;
        } finally {
            transcodeJobsInFlight.delete(jobKey);
        }
    })();

    transcodeJobsInFlight.set(jobKey, job);
    return job;
};

app.get('/uploads/:filename', async (req: Request, res: Response, next: NextFunction) => {
    const filename = path.basename(decodeURIComponent(req.params.filename.split('?')[0]));
    const rawQuality = String(req.query.quality || '').toLowerCase();

    if ((rawQuality === 'high' || rawQuality === 'low') && /\.(flac|mp3|wav|m4a|ogg|aac|opus)$/i.test(filename)) {
        // Si ya es MP3 y piden calidad 'high' (320k), servir el MP3 original directamente
        if (rawQuality === 'high' && /\.mp3$/i.test(filename)) {
            return next();
        }
        const transcodedPath = await getOrTranscodeAudio(filename, rawQuality as 'high' | 'low');
        if (transcodedPath && fs.existsSync(transcodedPath)) {
            return serveAudioFileWithRange(req, res, transcodedPath, 'audio/mpeg');
        }
        return next();
    }

    const rawW = req.query.w ? parseInt(String(req.query.w), 10) : null;

    if (!rawW || isNaN(rawW) || !/\.(jpe?g|png|webp)$/i.test(filename)) {
        return next();
    }

    const targetWidth = ALLOWED_THUMB_WIDTHS.reduce((prev, curr) =>
        Math.abs(curr - rawW) < Math.abs(prev - rawW) ? curr : prev
    );

    const baseName = path.parse(filename).name;
    const thumbFilename = `${baseName}_w${targetWidth}.webp`;
    const cachedThumbPath = path.join(thumbsDir, thumbFilename);

    if (fs.existsSync(cachedThumbPath)) {
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.sendFile(cachedThumbPath);
    }

    try {
        const thumbBuffer = await generateThumbnailBuffer(filename, targetWidth, cachedThumbPath);
        if (!thumbBuffer) {
            return next();
        }

        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.send(thumbBuffer);
    } catch (err: any) {
        console.warn(`[Thumbnails] Fallback a imagen completa para ${filename}:`, err?.message || err);
        return next();
    }
});

// Servir uploads desde uploadDir persistente (y respaldos si existieran)
app.use('/uploads', express.static(uploadDir));
app.use('/uploads', express.static(path.join(ROOT_DIR, 'public', 'uploads')));
app.use('/uploads', express.static(path.join(DIST_DIR, 'uploads')));

// Si un archivo en /uploads no existe en disco local, servir desde Backblaze B2 con soporte de Range (streaming)
app.use('/uploads', async (req, res) => {
    const requestedFile = path.basename(decodeURIComponent(req.path.split('?')[0]));
    if (!requestedFile || requestedFile === '.' || requestedFile === '..') {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.status(404).send('Asset not found');
    }

    let b2TransientError = false;
    if (isB2Configured()) {
        try {
            const b2Obj = await getB2ObjectStream(requestedFile, req.headers.range);
            if (b2Obj) {
                res.status(b2Obj.statusCode);
                res.setHeader('Content-Type', b2Obj.contentType);
                res.setHeader('Accept-Ranges', b2Obj.acceptRanges);
                if (b2Obj.contentLength !== undefined) {
                    res.setHeader('Content-Length', b2Obj.contentLength);
                }
                if (b2Obj.contentRange) {
                    res.setHeader('Content-Range', b2Obj.contentRange);
                }
                if (b2Obj.etag) {
                    res.setHeader('ETag', b2Obj.etag);
                }
                res.setHeader('Cache-Control', 'public, max-age=86400');

                // Si el navegador cancela o cierra el Range request, abortar inmediatamente el stream S3
                // para no dejar descargas huérfanas saturando el ancho de banda del servidor.
                res.on('close', () => {
                    if (!res.writableEnded) {
                        try { b2Obj.stream.destroy(); } catch {}
                    }
                });

                b2Obj.stream.on('error', (streamErr: any) => {
                    if (streamErr?.name !== 'AbortError' && streamErr?.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
                        console.error(`Error streaming B2 asset ${requestedFile}:`, streamErr);
                    }
                    if (!res.headersSent) res.status(500).end();
                    else { try { res.end(); } catch {} }
                });

                return b2Obj.stream.pipe(res);
            }
        } catch (b2Err: any) {
            b2TransientError = true;
            console.warn(`Aviso al consultar B2 para ${requestedFile}:`, b2Err.message);
        }
    }

    // Si tampoco está en B2 (y NO fue un error temporal de red con B2), intentar auto-repararlo si es portada;
    // y si nada funciona, devolver default-cover.jpg para que ninguna portada salga rota.
    if (/\.(jpg|jpeg|png|webp|gif)$/i.test(requestedFile)) {
        if (!b2TransientError) {
            try {
                const [rows]: any = await pool.execute(
                    'SELECT id, title, artist, album, file_path, cover_path FROM tracks WHERE cover_path = ? OR cover_path LIKE ? LIMIT 1',
                    [`/uploads/${requestedFile}`, `%/${requestedFile}`]
                );
                if (rows?.[0]) {
                    const restoredPath = await healTrackCoverToDisk(rows[0], true);
                    if (restoredPath && fs.existsSync(restoredPath)) {
                        if (isB2Configured()) {
                            syncFileToB2(requestedFile, restoredPath);
                        }
                        return res.sendFile(restoredPath);
                    }
                }
            } catch {}
        }

        const defaultCover = resolveDefaultCoverDiskPath();
        if (defaultCover && fs.existsSync(defaultCover)) {
            res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
            return res.sendFile(defaultCover);
        }
        if (isB2Configured()) {
            try {
                const b2Obj = await getB2ObjectStream('default_cover.jpg');
                if (b2Obj?.stream) {
                    res.setHeader('Content-Type', b2Obj.contentType || 'image/jpeg');
                    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
                    return b2Obj.stream.pipe(res);
                }
            } catch {}
        }
    }

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.status(404).send('Asset not found');
});


// --- NUEVOS ENDPOINTS PARA DISCORD BOT Y SERVICIOS EXTERNOS ---

// GET /api/tracks/random?limit=N&genre=X
app.get('/api/tracks/random', async (req: any, res: Response) => {
    try {
        const limit = req.query.limit ? Math.max(1, Math.min(Number(req.query.limit) || 1, 100)) : 1;
        const genre = req.query.genre ? String(req.query.genre).trim() : null;

        let rows: any[] = [];
        if (genre) {
            // Búsqueda flexible de género (coincide en género, o en artista/álbum)
            const [genreRows]: any = await pool.execute(
                `SELECT t.* FROM tracks t WHERE t.status = 'approved' AND (LOWER(t.genre) LIKE LOWER(?) OR LOWER(t.artist) LIKE LOWER(?) OR LOWER(t.album) LIKE LOWER(?)) ORDER BY RAND() LIMIT ${limit}`,
                [`%${genre}%`, `%${genre}%`, `%${genre}%`]
            );
            rows = genreRows || [];
        }

        // Si no se pasó género o si ninguna canción coincidía con ese término, devolver temas al azar de la biblioteca
        if (rows.length === 0) {
            const [fallbackRows]: any = await pool.execute(
                `SELECT t.* FROM tracks t WHERE t.status = 'approved' ORDER BY RAND() LIMIT ${limit}`
            );
            rows = fallbackRows || [];
        }

        const baseUrl = getRequestBaseUrl(req);
        const enriched = rows.map((item: any) => ({
            ...item,
            duration: item.duration !== null && item.duration !== undefined ? Number(item.duration) : null,
            genre: item.genre || null,
            track_number: item.track_number !== null && item.track_number !== undefined ? Number(item.track_number) : null,
            audio_url: item.file_path ? `${baseUrl}${item.file_path}` : null,
            cover_url: item.cover_path ? `${baseUrl}${item.cover_path}` : null,
            stream_url: `${baseUrl}/api/tracks/${item.id}/stream`
        }));
        res.json(enriched);
    } catch (e) {
        console.error("Error in GET /api/tracks/random:", e);
        res.status(500).json({ error: "Error loading random tracks" });
    }
});

// GET /api/tracks/:id público
app.get('/api/tracks/:id', async (req: any, res: Response) => {
    try {
        const authHeader = req.headers['authorization'];
        const apiKeyHeader = req.headers['x-api-key'] || req.query.api_key;
        const bearerToken = authHeader && (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : (authHeader.startsWith('bearer ') ? authHeader.slice(7) : authHeader));
        let userId = null;
        if (isServiceApiKey(apiKeyHeader as string) || isServiceApiKey(bearerToken)) {
            userId = 0;
        } else if (bearerToken) {
            try { const decoded: any = jwt.verify(bearerToken, JWT_SECRET); userId = decoded.userId; } catch(e) {}
        }

        const [rows]: any = await pool.execute(`
            SELECT t.*, 
            (SELECT COUNT(*) FROM user_likes WHERE track_id = t.id AND user_id = ?) as is_liked 
            FROM tracks t 
            WHERE t.id = ? LIMIT 1
        `, [userId, req.params.id]);

        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: 'Track not found' });
        }

        const item = rows[0];
        const baseUrl = getRequestBaseUrl(req);
        res.json({
            ...item,
            duration: item.duration !== null && item.duration !== undefined ? Number(item.duration) : null,
            genre: item.genre || null,
            track_number: item.track_number !== null && item.track_number !== undefined ? Number(item.track_number) : null,
            audio_url: item.file_path ? `${baseUrl}${item.file_path}` : null,
            cover_url: item.cover_path ? `${baseUrl}${item.cover_path}` : null,
            stream_url: `${baseUrl}/api/tracks/${item.id}/stream`
        });
    } catch (e) {
        console.error("Error in GET /api/tracks/:id:", e);
        res.status(500).json({ error: "Error loading track" });
    }
});

// GET /api/tracks/:id/similar (para radio y autoplay del bot)
app.get('/api/tracks/:id/similar', async (req: any, res: Response) => {
    try {
        const trackId = req.params.id;
        const limit = req.query.limit ? Math.max(1, Math.min(Number(req.query.limit) || 10, 50)) : 10;

        const [seedRows]: any = await pool.execute(
            'SELECT id, title, artist, album, genre FROM tracks WHERE id = ? LIMIT 1',
            [trackId]
        );
        if (!seedRows || seedRows.length === 0) {
            return res.status(404).json({ error: 'Seed track not found' });
        }
        const seed = seedRows[0];

        const [candidates]: any = await pool.execute(
            "SELECT t.* FROM tracks t WHERE t.status = 'approved' AND t.id != ?",
            [trackId]
        );

        const seedArtistLower = (seed.artist || '').toLowerCase().trim();
        const seedAlbumLower = (seed.album || '').toLowerCase().trim();
        const seedGenreLower = (seed.genre || '').toLowerCase().trim();

        const scored = (candidates as any[]).map(candidate => {
            let score = 0;
            const candArtist = (candidate.artist || '').toLowerCase().trim();
            const candAlbum = (candidate.album || '').toLowerCase().trim();
            const candGenre = (candidate.genre || '').toLowerCase().trim();

            if (candArtist === seedArtistLower && seedArtistLower !== '') {
                score += 15;
            } else if (seedArtistLower.includes(candArtist) || candArtist.includes(seedArtistLower)) {
                score += 8;
            }

            if (seedGenreLower && candGenre && seedGenreLower === candGenre) {
                score += 12;
            }

            if (candAlbum === seedAlbumLower && seedAlbumLower !== '') {
                score += 6;
            }

            score += Math.random() * 4;
            return { track: candidate, score };
        });

        scored.sort((a, b) => b.score - a.score);
        const top = scored.slice(0, limit).map(s => s.track);

        const baseUrl = getRequestBaseUrl(req);
        const enriched = top.map((item: any) => ({
            ...item,
            duration: item.duration !== null && item.duration !== undefined ? Number(item.duration) : null,
            genre: item.genre || null,
            track_number: item.track_number !== null && item.track_number !== undefined ? Number(item.track_number) : null,
            audio_url: item.file_path ? `${baseUrl}${item.file_path}` : null,
            cover_url: item.cover_path ? `${baseUrl}${item.cover_path}` : null,
            stream_url: `${baseUrl}/api/tracks/${item.id}/stream`
        }));

        res.json(enriched);
    } catch (e) {
        console.error("Error in GET /api/tracks/:id/similar:", e);
        res.status(500).json({ error: "Error loading similar tracks" });
    }
});

// POST & GET /api/tracks/:id/story-bg-video (genera vídeo 9:16 vertical H.264 con vídeo animado de fondo + tarjeta estilo Tidal + logo AURA encima)
const storyVideoJobsInFlight = new Map<string, Promise<string | null>>();

app.post('/api/tracks/:id/story-video', async (req: Request, res: Response) => {
    try {
        const trackId = String(req.params.id || '').trim();
        const stickerBase64 = typeof req.body?.stickerBase64 === 'string' ? req.body.stickerBase64 : '';

        const [rows]: any = await pool.execute(
            'SELECT id, animated_cover_path FROM tracks WHERE id = ? LIMIT 1',
            [trackId]
        );
        if (!rows || !rows[0] || !rows[0].animated_cover_path) {
            return res.status(404).json({ error: 'NO_ANIMATED_COVER' });
        }

        const rawAnimPath = String(rows[0].animated_cover_path);
        const filename = path.basename(decodeURIComponent(rawAnimPath.split('?')[0]));
        const baseName = path.parse(filename).name;
        const cachedStoryVideo = path.join(transcodedDir, `story_card_v3_${trackId}_${baseName}.mp4`);

        if (fs.existsSync(cachedStoryVideo) && fs.statSync(cachedStoryVideo).size > 1024) {
            const baseUrl = getRequestBaseUrl(req);
            return res.json({ url: `${baseUrl}/api/tracks/${encodeURIComponent(trackId)}/story-bg-video` });
        }

        let srcPath = resolveDiskPath(rawAnimPath);
        if ((!srcPath || !fs.existsSync(srcPath)) && isB2Configured()) {
            const tempDl = path.join(uploadDir, filename);
            const ok = await downloadB2FileToDisk(filename, tempDl);
            if (ok && fs.existsSync(tempDl)) srcPath = tempDl;
        }
        if (!srcPath || !fs.existsSync(srcPath)) {
            return res.status(404).json({ error: 'SOURCE_NOT_FOUND' });
        }

        const tempStickerPath = path.join(transcodedDir, `sticker_tmp_${trackId}_${Date.now()}.png`);
        const tempOut = `${cachedStoryVideo}.tmp.${Date.now()}.mp4`;

        try {
            if (stickerBase64) {
                fs.writeFileSync(tempStickerPath, Buffer.from(stickerBase64, 'base64'));
            }

            await new Promise<void>((resolve, reject) => {
                const args = fs.existsSync(tempStickerPath)
                    ? [
                        '-y',
                        '-stream_loop', '3',
                        '-i', srcPath!,
                        '-i', tempStickerPath,
                        '-t', '8',
                        '-filter_complex',
                        '[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,eq=brightness=-0.14:saturation=1.12,setsar=1[bg];[1:v]scale=590:-1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2:format=auto,format=yuv420p[out]',
                        '-map', '[out]',
                        '-c:v', 'libx264',
                        '-preset', 'veryfast',
                        '-crf', '22',
                        '-pix_fmt', 'yuv420p',
                        '-an',
                        '-movflags', '+faststart',
                        tempOut
                    ]
                    : [
                        '-y',
                        '-stream_loop', '3',
                        '-i', srcPath!,
                        '-t', '8',
                        '-vf', 'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1',
                        '-c:v', 'libx264',
                        '-preset', 'veryfast',
                        '-crf', '23',
                        '-pix_fmt', 'yuv420p',
                        '-an',
                        '-movflags', '+faststart',
                        tempOut
                    ];

                const ff = spawn('ffmpeg', args, { stdio: 'ignore' });
                ff.on('error', reject);
                ff.on('close', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)));
            });

            if (fs.existsSync(tempOut) && fs.statSync(tempOut).size > 1024) {
                fs.renameSync(tempOut, cachedStoryVideo);
                const baseUrl = getRequestBaseUrl(req);
                return res.json({ url: `${baseUrl}/api/tracks/${encodeURIComponent(trackId)}/story-bg-video` });
            }
        } finally {
            try { if (fs.existsSync(tempStickerPath)) fs.unlinkSync(tempStickerPath); } catch {}
            try { if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut); } catch {}
        }

        return res.status(500).json({ error: 'TRANSCODE_FAILED' });
    } catch (e: any) {
        console.warn('[StoryVideo] Error generando vídeo compuesto:', e?.message || e);
        return res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

app.get('/api/tracks/:id/story-bg-video', async (req: Request, res: Response) => {
    try {
        const trackId = String(req.params.id || '').trim();
        const [rows]: any = await pool.execute(
            'SELECT id, animated_cover_path FROM tracks WHERE id = ? LIMIT 1',
            [trackId]
        );
        if (!rows || !rows[0] || !rows[0].animated_cover_path) {
            return res.status(404).send('No animated cover for this track');
        }

        const rawAnimPath = String(rows[0].animated_cover_path);
        const filename = path.basename(decodeURIComponent(rawAnimPath.split('?')[0]));
        const baseName = path.parse(filename).name;
        const cachedStoryVideo = path.join(transcodedDir, `story_card_v3_${trackId}_${baseName}.mp4`);

        if (fs.existsSync(cachedStoryVideo) && fs.statSync(cachedStoryVideo).size > 1024) {
            return serveAudioFileWithRange(req, res, cachedStoryVideo, 'video/mp4');
        }

        const fallback = resolveDiskPath(rawAnimPath);
        if (fallback && fs.existsSync(fallback)) {
            return serveAudioFileWithRange(req, res, fallback, 'video/mp4');
        }
        return res.status(404).send('Story video not found');
    } catch (e) {
        return res.status(500).send('Error serving story video');
    }
});

// GET /api/tracks/:id/stream (soporte completo de streaming con Range HTTP y sin bloqueos de socket)
app.get('/api/tracks/:id/stream', async (req: Request, res: Response) => {
    try {
        const [rows]: any = await pool.execute(
            'SELECT file_path, format, duration FROM tracks WHERE id = ? LIMIT 1',
            [req.params.id]
        );
        if (!rows || rows.length === 0 || !rows[0].file_path) {
            return res.status(404).send('Track not found');
        }

        const track = rows[0];
        const requestedFile = path.basename(decodeURIComponent(track.file_path.split('?')[0]));
        const ext = path.extname(requestedFile).toLowerCase();
        const contentType = ext === '.flac' ? 'audio/flac' : 'audio/mpeg';
        const rawQuality = String(req.query.quality || '').toLowerCase();

        if ((rawQuality === 'high' || rawQuality === 'low') && !(rawQuality === 'high' && ext === '.mp3')) {
            const transcodedPath = await getOrTranscodeAudio(requestedFile, rawQuality as 'high' | 'low');
            if (transcodedPath && fs.existsSync(transcodedPath)) {
                return serveAudioFileWithRange(req, res, transcodedPath, 'audio/mpeg');
            }
        }

        const diskPath = resolveDiskPath(track.file_path);
        if (diskPath && fs.existsSync(diskPath)) {
            const stat = fs.statSync(diskPath);
            const totalSize = stat.size;

            let start = 0;
            let end = totalSize - 1;
            let isPartial = false;

            const rangeHeader = req.headers.range;
            if (rangeHeader) {
                const parts = rangeHeader.replace(/bytes=/, "").split("-");
                start = parseInt(parts[0], 10);
                end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;
                isPartial = true;
            }

            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Type', contentType);
            res.setHeader('Cache-Control', 'public, max-age=86400');

            if (isPartial) {
                res.status(206);
                res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
                res.setHeader('Content-Length', (end - start) + 1);
            } else {
                res.status(200);
                res.setHeader('Content-Length', totalSize);
            }

            const stream = fs.createReadStream(diskPath, { start, end });
            res.on('close', () => { stream.destroy(); });
            return stream.pipe(res);
        }

        if (isB2Configured()) {
            const b2Obj = await getB2ObjectStream(requestedFile, req.headers.range);
            if (b2Obj) {
                res.status(b2Obj.statusCode);
                res.setHeader('Content-Type', b2Obj.contentType || contentType);
                res.setHeader('Accept-Ranges', b2Obj.acceptRanges || 'bytes');
                if (b2Obj.contentLength !== undefined) res.setHeader('Content-Length', b2Obj.contentLength);
                if (b2Obj.contentRange) res.setHeader('Content-Range', b2Obj.contentRange);
                res.setHeader('Cache-Control', 'public, max-age=86400');

                res.on('close', () => {
                    if (!res.writableEnded) {
                        try { b2Obj.stream.destroy(); } catch {}
                    }
                });

                b2Obj.stream.on('error', (streamErr: any) => {
                    if (streamErr?.name !== 'AbortError' && streamErr?.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
                        console.error(`Error streaming B2 track ${requestedFile}:`, streamErr);
                    }
                    if (!res.headersSent) res.status(500).end();
                    else { try { res.end(); } catch {} }
                });

                return b2Obj.stream.pipe(res);
            }
        }

        res.status(404).send('Audio file not found on disk or storage');
    } catch (e: any) {
        console.error("Error in /api/tracks/:id/stream:", e);
        if (!res.headersSent) res.status(500).send("Streaming error");
    }
});

// GET /api/albums (lista de álbumes agrupados con id estable)
app.get('/api/albums', async (req: Request, res: Response) => {
    try {
        const [rows]: any = await pool.execute(`
            SELECT id, title, artist, album, cover_path, track_number
            FROM tracks
            WHERE status = 'approved' AND album IS NOT NULL AND TRIM(album) != ''
            ORDER BY album ASC, track_number ASC, title ASC
        `);

        const albumMap = new Map<string, {
            id: string;
            title: string;
            artist: string;
            cover_path: string | null;
            track_count: number;
        }>();

        for (const row of (rows as any[])) {
            const alb = String(row.album).trim();
            if (!alb) continue;
            const stableId = crypto.createHash('md5').update(alb.toLowerCase()).digest('hex').substring(0, 16);

            if (!albumMap.has(alb)) {
                albumMap.set(alb, {
                    id: stableId,
                    title: alb,
                    artist: row.artist || 'Artista Desconocido',
                    cover_path: row.cover_path || null,
                    track_count: 1
                });
            } else {
                const item = albumMap.get(alb)!;
                item.track_count++;
                if ((!item.cover_path || item.cover_path.includes('default')) && row.cover_path) {
                    item.cover_path = row.cover_path;
                }
            }
        }

        const baseUrl = getRequestBaseUrl(req);
        const albums = Array.from(albumMap.values()).map(alb => ({
            id: alb.id,
            title: alb.title,
            artist: alb.artist,
            cover_url: alb.cover_path ? `${baseUrl}${alb.cover_path}` : null,
            track_count: alb.track_count
        }));

        res.json(albums);
    } catch (e: any) {
        console.error("Error in GET /api/albums:", e);
        res.status(500).json({ error: "Error loading albums", details: e?.message });
    }
});

// GET /api/albums/:id (obtiene un álbum y sus pistas por id estable o por título)
app.get('/api/albums/:id', async (req: Request, res: Response) => {
    try {
        const paramId = String(req.params.id).trim();

        const [rows]: any = await pool.execute(`
            SELECT t.* FROM tracks t 
            WHERE t.status = 'approved' AND t.album IS NOT NULL AND TRIM(t.album) != ''
            ORDER BY t.album ASC, t.track_number ASC, t.title ASC
        `);

        const matchingTracks = (rows as any[]).filter(t => {
            const alb = String(t.album).trim();
            const md5 = crypto.createHash('md5').update(alb.toLowerCase()).digest('hex').substring(0, 16);
            return md5 === paramId || alb.toLowerCase() === paramId.toLowerCase();
        });

        if (matchingTracks.length === 0) {
            return res.status(404).json({ error: 'Album not found' });
        }

        const albumTitle = matchingTracks[0].album;
        const mainArtist = matchingTracks[0].artist;
        const albumCover = matchingTracks.find(t => t.cover_path)?.cover_path || matchingTracks[0].cover_path;
        const stableId = crypto.createHash('md5').update(albumTitle.toLowerCase()).digest('hex').substring(0, 16);
        const baseUrl = getRequestBaseUrl(req);

        const tracks = matchingTracks.map(item => ({
            ...item,
            duration: item.duration !== null && item.duration !== undefined ? Number(item.duration) : null,
            genre: item.genre || null,
            track_number: item.track_number !== null && item.track_number !== undefined ? Number(item.track_number) : null,
            audio_url: item.file_path ? `${baseUrl}${item.file_path}` : null,
            cover_url: item.cover_path ? `${baseUrl}${item.cover_path}` : null,
            stream_url: `${baseUrl}/api/tracks/${item.id}/stream`
        }));

        res.json({
            id: stableId,
            title: albumTitle,
            artist: mainArtist,
            cover_url: albumCover ? `${baseUrl}${albumCover}` : null,
            track_count: tracks.length,
            genre: matchingTracks.find(t => t.genre)?.genre || null,
            tracks: tracks
        });
    } catch (e) {
        console.error("Error in GET /api/albums/:id:", e);
        res.status(500).json({ error: "Error loading album" });
    }
});


// Descarga directa de una canción al disco duro del usuario con nombre limpio "Artista - Título.ext"
app.get('/api/tracks/:id/download', async (req: Request, res: Response) => {
    try {
        const [rows]: any = await pool.execute(
            'SELECT title, artist, file_path, format FROM tracks WHERE id = ? LIMIT 1',
            [req.params.id]
        );
        if (!rows?.[0]?.file_path) {
            return res.status(404).json({ error: 'Track not found' });
        }

        const track = rows[0];
        const rawFile = path.basename(decodeURIComponent(String(track.file_path).split('?')[0]));
        const ext = (path.extname(rawFile) || (track.format ? `.${track.format}` : '.mp3')).toLowerCase();
        const safeArtist = String(track.artist || 'Aura').replace(/[<>:"/\\|?*\x00-\x1F]/g, '').trim();
        const safeTitle = String(track.title || 'Track').replace(/[<>:"/\\|?*\x00-\x1F]/g, '').trim();
        const downloadName = `${safeArtist} - ${safeTitle}${ext}`;
        const asciiFallback = downloadName.replace(/[^\x20-\x7E]/g, '_') || `track${ext}`;

        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
        );

        const localPath = resolveDiskPath(track.file_path);
        if (localPath && fs.existsSync(localPath)) {
            return res.sendFile(localPath);
        }

        if (isB2Configured() && rawFile) {
            const b2Obj = await getB2ObjectStream(rawFile);
            if (b2Obj) {
                res.setHeader('Content-Type', b2Obj.contentType || 'application/octet-stream');
                if (b2Obj.contentLength !== undefined) {
                    res.setHeader('Content-Length', b2Obj.contentLength);
                }
                b2Obj.stream.on('error', (err) => {
                    console.error(`Error downloading B2 asset ${rawFile}:`, err);
                    if (!res.headersSent) res.status(500).end();
                });
                return b2Obj.stream.pipe(res);
            }
        }

        return res.status(404).json({ error: 'Audio file not found' });
    } catch (e: any) {
        console.error('Error in /api/tracks/:id/download:', e);
        return res.status(500).json({ error: 'Failed to download track' });
    }
});

// Endpoint administrativo para forzar la sincronización del caché del Top 100
app.post('/api/admin/cache-top-tracks', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: "Forbidden" });
    }
    try {
        const stats = await cacheTop100Tracks(pool, uploadDir);
        res.json({ success: true, stats });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Endpoint para forzar el escaneo y rellenado de metadatos (duration, genre) de todas las canciones
app.post('/api/admin/backfill-metadata', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: "Forbidden" });
    }
    backfillTrackMetadata().catch(() => {});
    res.json({ success: true, message: 'Escaneo de metadatos (duration y genre) iniciado en segundo plano.' });
});

// Endpoint administrativo para verificar el estado de Backblaze B2
app.get('/api/admin/b2-status', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: "Forbidden" });
    }
    const missing = getMissingB2EnvVars();
    res.json({
        configured: isB2Configured(),
        missingVars: missing,
        bucket: process.env.B2_BUCKET_NAME || null,
        endpoint: process.env.B2_ENDPOINT || null,
        region: process.env.B2_REGION || 'us-east-005',
        keyIdConfigured: Boolean(process.env.B2_KEY_ID),
        applicationKeyConfigured: Boolean(process.env.B2_APPLICATION_KEY)
    });
});

// Endpoint administrativo para subir a B2 archivos locales que no estén todavía en el bucket
app.post('/api/admin/sync-local-to-b2', authenticateToken, async (req: any, res: Response) => {
    if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        return res.status(403).json({ error: "Forbidden" });
    }
    if (!isB2Configured()) {
        return res.status(400).json({
            error: "Backblaze B2 no está configurado en .env del servidor.",
            missingVars: getMissingB2EnvVars()
        });
    }
    try {
        if (!fs.existsSync(uploadDir)) {
            return res.json({ success: true, synced: 0, message: "El directorio uploadDir no existe." });
        }
        const localFiles = fs.readdirSync(uploadDir);
        const b2List = await listB2Files();
        const b2FilesSet = new Set(b2List);
        let synced = 0;
        let skipped = 0;
        const errors: string[] = [];

        for (const file of localFiles) {
            const fullPath = path.join(uploadDir, file);
            try {
                if (!fs.statSync(fullPath).isFile()) continue;
                if (b2FilesSet.has(file)) {
                    skipped++;
                    continue;
                }
                await uploadToB2(file, fs.createReadStream(fullPath));
                synced++;
            } catch (err: any) {
                errors.push(`${file}: ${err.message}`);
            }
        }
        res.json({
            success: true,
            synced,
            skipped,
            totalLocalFiles: localFiles.length,
            errors: errors.slice(0, 10)
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ==========================================
// AURA DJ - GENERADOR DE PLAYLISTS CON GEMINI
// ==========================================
app.post('/api/ai/dj', async (req: any, res: Response) => {
    const { prompt, apiKey, candidateTrackIds, playlistName } = req.body;
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
        return res.status(400).json({ error: "PROMPT_REQUIRED", message: "Escribe qué tipo de música o ambiente deseas." });
    }

    let geminiKey = (apiKey && typeof apiKey === 'string' && apiKey.trim()) 
        ? apiKey.trim() 
        : null;

    if (!geminiKey && req.headers['authorization']) {
        try {
            const token = req.headers['authorization'].split(' ')[1];
            const decoded: any = jwt.verify(token, JWT_SECRET);
            if (decoded?.userId) {
                const [uRows]: any = await pool.execute('SELECT gemini_api_key FROM users WHERE id = ?', [decoded.userId]);
                if (uRows[0]?.gemini_api_key) {
                    geminiKey = decryptApiKey(uRows[0].gemini_api_key);
                }
            }
        } catch {}
    }

    if (!geminiKey) {
        geminiKey = process.env.GEMINI_API_KEY || null;
    }

    if (!geminiKey) {
        return res.status(400).json({ 
            error: "MISSING_API_KEY", 
            message: "Se requiere una API Key de Gemini. Puedes configurarla en el servidor o introducirla en los ajustes de Aura DJ." 
        });
    }

    try {
        const [rows]: any = await pool.execute(
            'SELECT id, title, artist, album, file_path, cover_path, animated_cover_path, format, tabs_url, video_url, track_number, duration, genre FROM tracks WHERE status = "approved"'
        );

        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: "NO_TRACKS", message: "No hay canciones aprobadas en la biblioteca." });
        }

        const isPlaylistMode = !!(playlistName && typeof playlistName === 'string' && playlistName.trim() && Array.isArray(candidateTrackIds));
        const currentIdsSet = new Set((candidateTrackIds || []).map((id: any) => String(id)));

        const currentPlaylistTracks = isPlaylistMode ? rows.filter((r: any) => currentIdsSet.has(String(r.id))) : [];
        const otherLibraryTracks = isPlaylistMode ? rows.filter((r: any) => !currentIdsSet.has(String(r.id))) : rows;

        let systemPrompt = '';
        if (isPlaylistMode) {
            const playlistCatalog = currentPlaylistTracks.map((r: any) => `${r.id}|${r.title}|${r.artist}|${r.album || ''}`).join('\n');
            const otherCatalog = otherLibraryTracks.map((r: any) => `${r.id}|${r.title}|${r.artist}|${r.album || ''}`).join('\n');

            systemPrompt = `Eres "Aura DJ", un DJ musical y selector de élite de la app Aura Music.
Tu misión es trabajar sobre la playlist existente "${playlistName}".
PETICIÓN DEL USUARIO: "${prompt.trim()}"

CANCIONES ACTUALES EN LA PLAYLIST "${playlistName}" (${currentPlaylistTracks.length} canciones):
${playlistCatalog || '(La playlist está vacía)'}

OTRAS CANCIONES DISPONIBLES EN LA BIBLIOTECA (${otherLibraryTracks.length} canciones):
${otherCatalog}

INSTRUCCIONES SEGÚN LO QUE PIDA EL USUARIO:
1. EXPANDIR / AÑADIR MÁS / COMPLETAR / HACERLA MÁS LARGA:
   Si el usuario pide expandir o añadir más temas (ej: "expande esta playlist de Green Day", "añade temas similares", "completa con más canciones"):
   - Conserva las canciones actuales de la playlist que encajen con la petición.
   - AÑADE nuevas canciones compatibles del catálogo de "OTRAS CANCIONES DISPONIBLES EN LA BIBLIOTECA" (por ejemplo, más canciones del mismo artista o estilo compatible).
   - Genera una lista final ampliada y coherente (típicamente entre 15 y 45 canciones).
2. REORDENAR / MEZCLAR / MEJORAR EL FLUJO:
   Si el usuario pide reordenar o mejorar el flujo:
   - Mantén las canciones de la playlist actual y ordénalas con una progresión armónica y de energía atractiva.
3. FILTRAR:
   Si el usuario pide descartar o filtrar (ej: "solo las acústicas", "quédate con las 5 más enérgicas"):
   - Incluye únicamente las canciones de la playlist que cumplan con el filtro pedido.

Devuelve ÚNICAMENTE un objeto JSON válido con este formato:
{
  "title": "${playlistName} (Aura DJ)",
  "description": "Una o dos frases explicando el flujo, expansión u orden aplicado a la playlist",
  "vibeTags": ["Rock", "Mix", "Aura DJ"],
  "songIds": [12, 45, 89]
}
No inventes IDs numéricas. Usa estrictamente las IDs del catálogo provisto.`;
        } else {
            const catalogList = rows.map((r: any) => `${r.id}|${r.title}|${r.artist}|${r.album || ''}`).join('\n');
            systemPrompt = `Eres "Aura DJ", un DJ musical y selector de élite.
Tu misión es seleccionar las mejores canciones de la biblioteca del usuario para satisfacer su petición.
PETICIÓN DEL USUARIO: "${prompt.trim()}"

CATÁLOGO DISPONIBLE (Formato: ID|Título|Artista|Álbum):
${catalogList}

INSTRUCCIONES CRÍTICAS:
1. Elige entre 8 y 25 canciones que mejor encajen con la vibra, estilo, género o energía solicitada.
2. Si la petición es muy concreta y hay pocas canciones exactas, amplía con temas compatibles de artistas similares o misma energía.
3. Ordena las canciones con progresión musical atractiva (un inicio que enganche, desarrollo, subida de energía/clímax, y un buen cierre).
4. Devuelve ÚNICAMENTE un objeto JSON válido con este formato:
{
  "title": "Nombre creativo y atractivo para la mezcla",
  "description": "Una o dos frases explicando por qué estas canciones crean la atmósfera perfecta",
  "vibeTags": ["Rock", "Noche", "Energía"],
  "songIds": [12, 45, 89]
}
No inventes IDs numéricas. Usa estrictamente las IDs del catálogo provisto.`;
        }

        let candidateModels = [
            'gemini-3.5-flash-lite',
            'gemini-3-flash-preview',
            'gemini-3.5-flash',
            'gemini-flash-latest',
            'gemini-2.0-flash',
            'gemini-1.5-flash-latest',
            'gemini-1.5-flash',
            'gemini-1.5-pro'
        ];

        try {
            const listRes = await axios.get(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiKey}`, { timeout: 5000 });
            if (Array.isArray(listRes.data?.models)) {
                const supported = listRes.data.models
                    .filter((m: any) => 
                        Array.isArray(m.supportedGenerationMethods) &&
                        m.supportedGenerationMethods.includes('generateContent') &&
                        !m.name.includes('-tts') &&
                        !m.name.includes('-image') &&
                        !m.name.includes('-transcribe') &&
                        !m.name.includes('embedding')
                    )
                    .map((m: any) => m.name.replace(/^models\//, ''));
                
                const prioritized = [
                    'gemini-3.5-flash-lite',
                    'gemini-3-flash-preview',
                    'gemini-3.5-flash',
                    'gemini-flash-latest',
                    'gemini-2.0-flash',
                    'gemini-1.5-flash'
                ];
                const sorted = [
                    ...prioritized.filter(p => supported.includes(p)),
                    ...supported.filter(s => !prioritized.includes(s) && s.includes('flash')),
                    ...supported.filter(s => !prioritized.includes(s) && !s.includes('flash'))
                ];
                if (sorted.length > 0) candidateModels = Array.from(new Set(sorted));
            }
        } catch {}
        
        let response: any;
        let lastAxiosError: any = null;

        for (const model of candidateModels) {
            try {
                const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
                response = await axios.post(
                    geminiUrl,
                    {
                        contents: [{ role: 'user', parts: [{ text: systemPrompt }] }],
                        generationConfig: {
                            responseMimeType: "application/json",
                            temperature: 0.7
                        }
                    },
                    {
                        headers: { 'Content-Type': 'application/json' },
                        timeout: 20000
                    }
                );
                if (response?.data?.candidates?.[0]?.content?.parts?.[0]?.text) {
                    break;
                }
            } catch (err: any) {
                lastAxiosError = err;
                const msg = err.response?.data?.error?.message || err.message;
                if (err.response?.status === 400 && msg?.includes('API key')) {
                    throw err; // Clave inválida, no seguir probando modelos
                }
                // Si el modelo da 404 o no existe, probar el siguiente
                continue;
            }
        }

        if (!response && lastAxiosError) {
            throw lastAxiosError;
        }

        const rawText = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) {
            return res.status(502).json({ error: "AI_EMPTY_RESPONSE", message: "Gemini no devolvió respuesta para esta consulta." });
        }

        let parsed: any;
        try {
            parsed = JSON.parse(rawText);
        } catch {
            return res.status(502).json({ error: "AI_PARSE_ERROR", message: "Error al procesar la respuesta del DJ." });
        }

        const songIdMap = new Map<string, any>();
        rows.forEach((r: any) => songIdMap.set(String(r.id), r));

        const orderedTracks: any[] = [];
        const seenIds = new Set<string>();

        const returnedIds = Array.isArray(parsed.songIds) 
            ? parsed.songIds 
            : (Array.isArray(parsed.trackIds) ? parsed.trackIds : []);

        if (returnedIds.length > 0) {
            returnedIds.forEach((sid: any) => {
                const key = String(sid);
                if (songIdMap.has(key) && !seenIds.has(key)) {
                    orderedTracks.push(songIdMap.get(key));
                    seenIds.add(key);
                }
            });
        }

        if (orderedTracks.length === 0) {
            return res.status(404).json({ error: "NO_MATCHING_TRACKS", message: "No se encontraron canciones en tu biblioteca que coincidan con esa vibra." });
        }

        const formattedTracks = orderedTracks.map((r: any) => ({
            ...r,
            id: r.id.toString(),
            coverUrl: r.cover_path ? (r.cover_path.startsWith('http') ? r.cover_path : `https://aura.basildo.me${r.cover_path}`) : null,
            audioUrl: r.file_path ? (r.file_path.startsWith('http') ? r.file_path : `https://aura.basildo.me${r.file_path}`) : null,
            tabs_url: r.tabs_url,
            track_number: r.track_number,
            format: r.format,
            video_url: r.video_url
        }));

        res.json({
            title: parsed.title || "Aura DJ Mix",
            description: parsed.description || "Selección personalizada generada por Aura DJ.",
            vibeTags: Array.isArray(parsed.vibeTags) ? parsed.vibeTags : ["Aura DJ", "Mix"],
            tracks: formattedTracks
        });

    } catch (e: any) {
        console.error("Aura DJ error:", e.response?.data || e.message);
        const errMsg = e.response?.data?.error?.message || e.message || "Error al conectar con Gemini";
        const isAuthError = e.response?.status === 400 && errMsg.includes('API key');
        res.status(500).json({ 
            error: isAuthError ? "INVALID_API_KEY" : "AI_ERROR", 
            message: isAuthError ? "La API Key de Gemini no es válida o ha caducado." : errMsg 
        });
    }
});

const escapeHtmlAttr = (str: string) =>
    String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

app.get('/', async (req: Request, res: Response, next: NextFunction) => {
    const trackId = req.query.track ? String(req.query.track).trim() : '';
    if (!trackId || !/^[0-9]+$/.test(trackId)) return next();

    try {
        const indexPath = path.join(DIST_DIR, 'index.html');
        if (!fs.existsSync(indexPath)) return next();

        const [rows]: any = await pool.execute(
            'SELECT id, title, artist, album, cover_path FROM tracks WHERE id = ? LIMIT 1',
            [trackId]
        );
        if (!rows || !rows[0]) return next();

        const t = rows[0];
        const baseUrl = getRequestBaseUrl(req);
        const title = `🎵 ${t.title || 'Canción'} — ${t.artist || 'Artista'}`;
        const desc = t.album
            ? `Escucha "${t.title}" de ${t.artist} (${t.album}) en AURA Music`
            : `Escucha "${t.title}" de ${t.artist} en AURA Music`;
        const rawCover = t.cover_path
            ? (String(t.cover_path).startsWith('http') ? String(t.cover_path) : `${baseUrl}${t.cover_path}`)
            : `${baseUrl}/uploads/default-cover.jpg`;
        const shareUrl = `${baseUrl}/?track=${encodeURIComponent(String(t.id))}`;

        const ogTags = [
            `<meta property="og:type" content="music.song" />`,
            `<meta property="og:site_name" content="AURA Music" />`,
            `<meta property="og:title" content="${escapeHtmlAttr(title)}" />`,
            `<meta property="og:description" content="${escapeHtmlAttr(desc)}" />`,
            `<meta property="og:image" content="${escapeHtmlAttr(rawCover)}" />`,
            `<meta property="og:url" content="${escapeHtmlAttr(shareUrl)}" />`,
            `<meta name="twitter:card" content="summary_large_image" />`,
            `<meta name="twitter:title" content="${escapeHtmlAttr(title)}" />`,
            `<meta name="twitter:description" content="${escapeHtmlAttr(desc)}" />`,
            `<meta name="twitter:image" content="${escapeHtmlAttr(rawCover)}" />`
        ].join('\n    ');

        let html = fs.readFileSync(indexPath, 'utf8');
        html = html.replace('</head>', `    ${ogTags}\n  </head>`);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.send(html);
    } catch (e) {
        return next();
    }
});

app.use(express.static(DIST_DIR));
app.get('*', (req, res) => {
    if (req.path.startsWith('/uploads') || /\.(jpg|jpeg|png|webp|gif|mp3|flac|wav|ogg|m4a)$/i.test(req.path)) {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.status(404).send('Asset not found');
    }
    res.sendFile(path.join(DIST_DIR, 'index.html'));
});

httpServer.listen(PORT, () => {
    console.log(`🎵 Aura running on ${PORT} (uploads: ${uploadDir})`);
    if (isB2Configured()) {
        console.log(`☁️ Backblaze B2: ACTIVADO (Bucket: ${process.env.B2_BUCKET_NAME}, Endpoint: ${process.env.B2_ENDPOINT})`);
    } else {
        const missing = getMissingB2EnvVars();
        console.warn(`⚠️ Backblaze B2: DESACTIVADO en .env (Variables faltantes: ${missing.join(', ')}). Los archivos subidos se almacenan únicamente en el disco local.`);
    }
    healMissingCoversOnStartup();
    startDailyCacheScheduler(pool, uploadDir);
});




