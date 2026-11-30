import { API_BASE } from './api';

export interface DecodedJwtPayload {
  userId?: number;
  username?: string;
  role?: string;
  iat?: number;
  exp?: number;
}

const AUTH_STORAGE_KEYS = ['aura_token', 'aura_user'] as const;
const SESSION_EXPIRED_EVENT = 'aura:session-expired';
const TOKEN_REFRESHED_EVENT = 'aura:token-refreshed';

// Renovar silenciosamente si el token tiene > 7 días desde emisión o < 30 días restantes
const REFRESH_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_BEFORE_EXP_MS = 30 * 24 * 60 * 60 * 1000;

let interceptorInstalled = false;
let logoutInFlight = false;
let refreshPromise: Promise<string | null> | null = null;

export function decodeJwtPayload(token: string | null | undefined): DecodedJwtPayload | null {
  if (!token || typeof token !== 'string') return null;
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const jsonPayload = decodeURIComponent(
      atob(padded)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch {
    return null;
  }
}

export function isTokenExpired(token: string | null | undefined, skewMs = 10_000): boolean {
  if (!token) return false;
  const payload = decodeJwtPayload(token);
  if (!payload || typeof payload.exp !== 'number') return false;
  return payload.exp * 1000 <= Date.now() + skewMs;
}

export function shouldRefreshToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const payload = decodeJwtPayload(token);
  if (!payload || typeof payload.exp !== 'number') return false;
  const now = Date.now();
  const expMs = payload.exp * 1000;
  if (expMs <= now) return false;
  if (expMs - now <= REFRESH_BEFORE_EXP_MS) return true;
  if (typeof payload.iat === 'number' && now - payload.iat * 1000 >= REFRESH_MIN_AGE_MS) {
    return true;
  }
  return false;
}

export function clearAuthStorage(): void {
  try {
    for (const key of AUTH_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
    sessionStorage.removeItem('aura_active_session');
  } catch {}
}

export function resetLogoutGuard(): void {
  logoutInFlight = false;
}

export function triggerAutoLogout(reason = 'Tu sesión ha caducado. Inicia sesión de nuevo.'): void {
  if (logoutInFlight) return;
  logoutInFlight = true;
  clearAuthStorage();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { reason } }));
  }
}

export function onSessionExpired(handler: (reason: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (e: Event) => {
    const detail = (e as CustomEvent<{ reason?: string }>).detail;
    handler(detail?.reason || 'Tu sesión ha caducado. Inicia sesión de nuevo.');
  };
  window.addEventListener(SESSION_EXPIRED_EVENT, listener);
  return () => window.removeEventListener(SESSION_EXPIRED_EVENT, listener);
}

export function onTokenRefreshed(handler: (token: string, user?: any) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (e: Event) => {
    const detail = (e as CustomEvent<{ token: string; user?: any }>).detail;
    if (detail?.token) handler(detail.token, detail.user);
  };
  window.addEventListener(TOKEN_REFRESHED_EVENT, listener);
  return () => window.removeEventListener(TOKEN_REFRESHED_EVENT, listener);
}

export async function refreshSessionIfNeeded(currentToken: string | null | undefined): Promise<string | null> {
  if (!currentToken) return null;
  if (isTokenExpired(currentToken)) {
    triggerAutoLogout('Tu sesión ha caducado. Inicia sesión de nuevo.');
    return null;
  }
  if (!shouldRefreshToken(currentToken)) return currentToken;
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentToken}` },
      });
      if (res.status === 401) {
        triggerAutoLogout('Tu sesión ha caducado. Inicia sesión de nuevo.');
        return null;
      }
      if (!res.ok) return currentToken;
      const data = await res.json();
      if (data?.token && typeof data.token === 'string') {
        localStorage.setItem('aura_token', data.token);
        const updatedUser = data.userId
          ? {
              username: data.username,
              userId: data.userId,
              role: data.role,
              profile_pic_path: data.profile_pic_path,
              custom_bg_path: data.custom_bg_path,
            }
          : undefined;
        if (updatedUser) {
          try {
            const existingRaw = localStorage.getItem('aura_user');
            const existing = existingRaw ? JSON.parse(existingRaw) : {};
            localStorage.setItem('aura_user', JSON.stringify({ ...existing, ...updatedUser }));
          } catch {}
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent(TOKEN_REFRESHED_EVENT, { detail: { token: data.token, user: updatedUser } })
          );
        }
        return data.token;
      }
      return currentToken;
    } catch {
      return currentToken;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

function extractAuthHeader(input: RequestInfo | URL, init?: RequestInit): string | null {
  const headers = init?.headers ?? (input instanceof Request ? input.headers : undefined);
  if (!headers) return null;
  if (headers instanceof Headers) {
    return headers.get('Authorization') || headers.get('authorization');
  }
  if (Array.isArray(headers)) {
    const entry = headers.find(([k]) => k.toLowerCase() === 'authorization');
    return entry ? entry[1] : null;
  }
  const record = headers as Record<string, string>;
  return record.Authorization || record.authorization || null;
}

export function installAuthFetchInterceptor(): void {
  if (interceptorInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  interceptorInstalled = true;
  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await originalFetch(input, init);

    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const isApiRequest = url.startsWith(API_BASE) || url.startsWith('/api/');
      const isAuthEndpoint = url.includes('/api/auth/login') || url.includes('/api/auth/register');

      if (isApiRequest && !isAuthEndpoint) {
        const authHeader = extractAuthHeader(input, init);
        const hasStoredToken = Boolean(localStorage.getItem('aura_token'));
        if (authHeader && hasStoredToken) {
          if (response.status === 401) {
            triggerAutoLogout('Tu sesión ha caducado. Inicia sesión de nuevo.');
          } else if (response.status === 403) {
            // Compatibilidad con servidores previos que devolvían 403 "Invalid session."
            const cloned = response.clone();
            cloned
              .json()
              .then((body) => {
                if (body?.error === 'Invalid session.' || body?.code === 'TOKEN_EXPIRED' || body?.code === 'TOKEN_INVALID') {
                  triggerAutoLogout('Tu sesión ha caducado. Inicia sesión de nuevo.');
                }
              })
              .catch(() => {});
          }
        }
      }
    } catch {}

    return response;
  };
}
