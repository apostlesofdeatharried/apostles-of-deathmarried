import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { UserProfile } from '../types/index.js';
import { fetchWithTimeout, safeJson } from '../utils/logic.js';

const TOKEN_KEY = 'apostle_auth_token';

export const getStoredToken = (): string => {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
};

export const setStoredToken = (token: string): void => {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {}
};

export const authFetch = async (
  url: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> => {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const defaultTimeout =
    typeof FormData !== 'undefined' && options.body instanceof FormData ? 60000 : 15000;
  return fetchWithTimeout(
    url,
    { credentials: 'include', cache: 'no-store', ...options, headers },
    defaultTimeout
  );
};

export interface RegisterPayload {
  username: string;
  display_name: string;
  email: string;
  password: string;
  confirm_password: string;
  captcha_token?: string;
  captcha_answer?: string;
  email_verification_token?: string;
  email_code?: string;
  website?: string;
  client_fp?: string;
}

interface AuthContextType {
  user: UserProfile | null;
  loading: boolean;
  token: string | null;
  login: (loginInput: string, password: string) => Promise<{ success: boolean; error?: string }>;
  register: (payload: RegisterPayload) => Promise<{ success: boolean; error?: string }>;
  bindAdmin: () => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  patchUser: (updater: Partial<UserProfile> | ((prev: UserProfile | null) => UserProfile | null)) => void;
  authModalOpen: boolean;
  authMode: 'login' | 'register';
  openAuth: (mode?: 'login' | 'register') => void;
  closeAuth: () => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  token: null,
  login: async () => ({ success: false }),
  register: async () => ({ success: false }),
  bindAdmin: async () => ({ success: false }),
  logout: async () => {},
  refresh: async () => {},
  patchUser: () => {},
  authModalOpen: false,
  authMode: 'login',
  openAuth: () => {},
  closeAuth: () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');

  const refresh = useCallback(async () => {
    try {
      const res = await authFetch('/api/auth/me');
      if (res.ok) {
        const data = await safeJson<{ user: UserProfile | null; token?: string }>(res, { user: null });
        setUser(data.user);
        if (data.user && data.token) {
          setToken(data.token);
          setStoredToken(data.token);
        }
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const handleAchievementUnlock = () => {
      refresh().catch(() => {});
    };
    window.addEventListener('aod:achievement-unlocked', handleAchievementUnlock);
    return () => window.removeEventListener('aod:achievement-unlocked', handleAchievementUnlock);
  }, [refresh]);

  const saveSession = useCallback((authToken?: string, userData?: UserProfile) => {
    if (authToken) {
      setToken(authToken);
      setStoredToken(authToken);
    }
    if (userData) {
      setUser(userData);
    }
  }, []);

  const patchUser = useCallback(
    (updater: Partial<UserProfile> | ((prev: UserProfile | null) => UserProfile | null)) => {
      setUser((prev) => {
        if (typeof updater === 'function') {
          return updater(prev);
        }
        return prev ? { ...prev, ...updater } : prev;
      });
    },
    []
  );

  const login = useCallback(async (loginInput: string, password: string) => {
    try {
      const res = await fetchWithTimeout('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: loginInput, nickname: loginInput, password }),
      });
      const data = await safeJson(res, { error: 'Ошибка ответа сервера.' });
      if (!res.ok) {
        return { success: false, error: data.error || 'Неверный логин или пароль.' };
      }
      saveSession(data.token, data.user);
      setAuthModalOpen(false);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || 'Ошибка соединения.' };
    }
  }, [saveSession]);

  const register = useCallback(async (payload: RegisterPayload) => {
    try {
      const res = await fetchWithTimeout('/api/auth/register', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await safeJson(res, { error: 'Ошибка ответа сервера.' });
      if (!res.ok) {
        return { success: false, error: data.error || 'Не удалось создать аккаунт.' };
      }
      saveSession(data.token, data.user);
      setAuthModalOpen(false);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || 'Ошибка соединения.' };
    }
  }, [saveSession]);

  const bindAdmin = useCallback(async () => {
    try {
      const res = await authFetch('/api/auth/bind-admin', { method: 'POST' });
      const data = await safeJson(res, { error: 'Invalid response from server' });
      if (!res.ok) {
        return { success: false, error: data.error || 'Failed to bind administrator role' };
      }
      setUser(data.user);
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || 'Connection error' };
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await authFetch('/api/auth/logout', { method: 'POST' });
    } catch {}
    setStoredToken('');
    setToken(null);
    setUser(null);
  }, []);

  const openAuth = useCallback((mode: 'login' | 'register' = 'login') => {
    setAuthMode(mode);
    setAuthModalOpen(true);
  }, []);

  const closeAuth = useCallback(() => setAuthModalOpen(false), []);

  const contextValue = useMemo(
    () => ({
      user,
      loading,
      token,
      login,
      register,
      bindAdmin,
      logout,
      refresh,
      patchUser,
      authModalOpen,
      authMode,
      openAuth,
      closeAuth,
    }),
    [user, loading, token, login, register, bindAdmin, logout, refresh, patchUser, authModalOpen, authMode, openAuth, closeAuth]
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
