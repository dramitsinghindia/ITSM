'use client';

import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from 'react';
import type { User, AuthTokens } from './types';
import { authApi, clearTokens, getAccessToken, getRefreshToken, setTokens } from './api';

interface AuthContextType {
  user: User | null;
  tokens: AuthTokens | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<void>;
  oidcLogin: (idToken: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [tokens, setTokensState] = useState<AuthTokens | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Restore a saved session once, then validate it against the server.
  useEffect(() => {
    const at = getAccessToken();
    const rt = getRefreshToken();
    if (!at || !rt) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    authApi
      .me()
      .then((me) => {
        if (cancelled) return;
        // me() may have refreshed the tokens; read the current ones.
        setTokensState({ accessToken: getAccessToken() ?? at, refreshToken: getRefreshToken() ?? rt, expiresIn: 0 });
        setUser(me);
      })
      .catch(() => {
        if (cancelled) return;
        clearTokens();
        setTokensState(null);
        setUser(null);
      })
      .finally(() => !cancelled && setIsLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const startSession = useCallback(async (data: AuthTokens) => {
    setTokens(data.accessToken, data.refreshToken);
    const me = await authApi.me();
    setTokensState(data);
    setUser(me);
  }, []);

  const login = useCallback(
    async (email: string, password: string) => startSession(await authApi.login({ email, password })),
    [startSession],
  );

  const oidcLogin = useCallback(
    async (idToken: string) => startSession(await authApi.oidcLogin({ idToken })),
    [startSession],
  );

  const refresh = useCallback(async () => {
    const data = await authApi.refresh();
    setTokens(data.accessToken, data.refreshToken);
    setTokensState(data);
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // The local session is cleared regardless.
    }
    clearTokens();
    setTokensState(null);
    setUser(null);
    window.location.href = '/auth/login';
  }, []);

  const value: AuthContextType = {
    user,
    tokens,
    isLoading,
    isAuthenticated: !!tokens?.accessToken && !!user,
    login,
    oidcLogin,
    logout,
    refresh,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

export function useRequireAuth() {
  const { user, isLoading, isAuthenticated } = useAuth();
  if (isLoading) return { user, isLoading: true, isAuthenticated: false };
  return { user, isLoading: false, isAuthenticated };
}
