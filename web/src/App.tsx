/**
 * Root router.
 *
 * Everything under `/game`, `/rulesets`, and the lobby is auth-gated —
 * `RequireAuth` redirects to `/login` if the authStore has no user.
 * `/local` is deliberately NOT gated: local play never touches the
 * server, so you can use it without logging in.
 *
 * Auth bootstrap (`authStore.bootstrap()`) runs once on mount.  While
 * it's in flight the router shows a blank shell — it's a single
 * `/auth/me` round trip, so the flash is sub-100ms on localhost.
 */

import { useEffect } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { useAuthStore } from "./store/authStore";
import { GamePage } from "./pages/GamePage";
import { LobbyPage } from "./pages/LobbyPage";
import { LocalPlayPage } from "./pages/LocalPlayPage";
import { LoginPage } from "./pages/LoginPage";
import { RulesetEditorPage } from "./pages/RulesetEditorPage";
import { RulesetListPage } from "./pages/RulesetListPage";

export function App() {
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const loading = useAuthStore((s) => s.loading);

  // Restore session from localStorage + verify with the server.
  // Runs once — bootstrap is a stable closure from zustand.
  useEffect(() => { void bootstrap(); }, [bootstrap]);

  if (loading) {
    return <div className="page-center"><div>…</div></div>;
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/local" element={<LocalPlayPage />} />
        <Route path="/" element={<RequireAuth><LobbyPage /></RequireAuth>} />
        <Route path="/game/:gameId" element={<RequireAuth><GamePage /></RequireAuth>} />
        <Route path="/rulesets" element={<RequireAuth><RulesetListPage /></RequireAuth>} />
        <Route path="/rulesets/:rulesetId" element={<RequireAuth><RulesetEditorPage /></RequireAuth>} />
        {/* Catch-all → lobby.  `replace` so a typo'd URL doesn't pile
            up history entries. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

/** Redirect to /login if not authenticated.  Simple — we don't stash
 *  the original URL for post-login redirect because in practice you
 *  land on the lobby after login anyway and click through from there. */
function RequireAuth({ children }: { children: JSX.Element }) {
  const userId = useAuthStore((s) => s.userId);
  const location = useLocation();
  if (userId === null) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return children;
}
