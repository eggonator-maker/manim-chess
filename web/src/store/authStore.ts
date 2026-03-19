/**
 * Auth store — who you are, and how to prove it to the server.
 *
 * Dev mode (the default): we send X-User-Id: <username> on every
 * request; the backend auto-creates the user.  No password, no token.
 *
 * Token mode: login returns a bearer, we store it, Authorization
 * header goes out on every call.  Token is persisted to localStorage
 * so refresh doesn't log you out.
 *
 * The store doesn't know which mode the server is in — it tries both
 * header forms.  Dev-mode backend ignores the bearer; token-mode
 * backend ignores X-User-Id.  Slightly wasteful on the wire, zero
 * config on the client.
 */

import { create } from "zustand";
import * as api from "../api/client";

interface AuthState {
  userId: string | null;
  username: string | null;
  /** Bearer token — null in dev mode, populated in token mode. */
  token: string | null;
  /** True while a login/me request is in flight.  Lets the router
   *  hold off on rendering protected pages until we know who you are. */
  loading: boolean;

  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string) => Promise<void>;
  logout: () => void;
  /** Restore from localStorage + hit /auth/me to verify.  Call once
   *  on app mount. */
  bootstrap: () => Promise<void>;
}

const LS_KEY = "geometry-chess:auth";

interface Persisted {
  username: string;
  token: string | null;
}

function readPersisted(): Persisted | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Persisted>;
    if (typeof p.username !== "string") return null;
    return { username: p.username, token: p.token ?? null };
  } catch {
    return null;
  }
}

function writePersisted(p: Persisted | null): void {
  try {
    if (p === null) localStorage.removeItem(LS_KEY);
    else localStorage.setItem(LS_KEY, JSON.stringify(p));
  } catch {
    /* quota / private mode — session only */
  }
}

export const useAuthStore = create<AuthState>((set, get) => {
  // Wire the API client's auth-header producer to read from THIS
  // store.  Every fetch calls this closure → live token/username,
  // no stale captures.
  api.setAuthHeaderSource(() => {
    const { username, token } = get();
    const h: Record<string, string> = {};
    if (username) h["X-User-Id"] = username;     // dev mode
    if (token)    h["Authorization"] = `Bearer ${token}`; // token mode
    return h;
  });

  return {
    userId: null,
    username: null,
    token: null,
    loading: true,

    login: async (username, password) => {
      const resp = await api.login(username, password);
      set({ userId: resp.id, username: resp.username, token: resp.token });
      writePersisted({ username: resp.username, token: resp.token });
    },

    register: async (username, password) => {
      const resp = await api.register(username, password);
      set({ userId: resp.id, username: resp.username, token: resp.token });
      writePersisted({ username: resp.username, token: resp.token });
    },

    logout: () => {
      set({ userId: null, username: null, token: null });
      writePersisted(null);
    },

    bootstrap: async () => {
      // Hydrate from localStorage, THEN verify against the server.
      // We set the persisted creds BEFORE calling /me so the auth
      // header producer has something to send.
      const saved = readPersisted();
      if (saved) {
        set({ username: saved.username, token: saved.token });
      }
      try {
        const who = await api.me();
        set({ userId: who.id, username: who.username, loading: false });
      } catch {
        // Server rejected the saved creds (token revoked, or
        // localStorage was stale).  Clear and let the login page
        // handle it.
        set({ userId: null, username: null, token: null, loading: false });
        writePersisted(null);
      }
    },
  };
});
