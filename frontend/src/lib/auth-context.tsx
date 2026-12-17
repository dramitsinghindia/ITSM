'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  ReactNode,
} from 'react';
import type { User, AuthTokens } from './types';
import { authApi, clearTokens, getAccessToken, getRefreshToken, setTokens } from './api';

interface AuthContextType {
  user: User | null;
  tokens: AuthTokens | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<void>;
  oidcLogin: (idToken: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [tokens, setTokensState] = useState<AuthTokens | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const at = getAccessToken();
    const rt = getRefreshToken();
    if (at && rt) {
      setTokensState({ accessToken: at, refreshToken: rt, expiresIn: 0 });
    }
  }, []);

  useEffect(() => {
    if (tokens?.accessToken) {
      void authApi.me()
        .then(setUser)
        .catch(() => {
          clearTokens();
          setTokensState(null);
          setUser(null);
        })
        .finally(() => setIsLoading(false));
    } else {
      setIsLoading(false);
    }
  }, [tokens]);

  const login = useCallback(async (email: string, password: string) => {
    const data = await authApi.login({ email, password });
    setTokensState(data as AuthTokens);
    setTokens(data.accessToken, data.refreshToken);
    const me = await authApi.me();
    setUser(me as User);
  }, []);

  const oidcLogin = useCallback(async (idToken: string) => {
    const data = await authApi.oidcLogin({ idToken });
    setTokensState(data as AuthTokens);
    setTokens(data.accessToken, data.refreshToken);
    const me = await authApi.me();
    setUser(me as User);
  }, []);

  const refresh = useCallback(async () => {
    if (!tokens?.refreshToken) throw new Error('No refresh token');
    const data = await authApi.refresh();
    setTokensState(data as AuthTokens);
    setTokens(data.accessToken, data.refreshToken);
  }, [tokens]);

  const logout = useCallback(() => {
    clearTokens();
    setTokensState(null);
    setUser(null);
    window.location.href = '/auth/login';
  }, []);

  const value: AuthContextType = {
    user,
    tokens,
    isLoading,
    isAuthenticated: !!tokens?.accessToken,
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
  if (!isAuthenticated) return { user, isLoading: false, isAuthenticated: false };
  return { user, isLoading: false, isAuthenticated: true };
}