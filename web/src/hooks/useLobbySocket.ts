/**
 * Lobby WebSocket — live matchmaking events.
 *
 * Connects to /ws/lobby with auth as a query param (browser WS can't
 * set custom headers).  On any `match.*` event it calls `onEvent` so
 * the lobby can refetch the list / navigate to an accepted game.
 *
 * Reconnect policy: exponential backoff capped at 10s.  Keeps trying
 * until unmount.  The lobby page also refetches on reconnect so a
 * missed-while-disconnected event doesn't leave the list stale.
 *
 * Why a hook and not a store:  the WS is tied to the lobby page's
 * lifecycle.  A zustand store would keep the socket open forever, which
 * is fine operationally but wastes a connection when you're sitting in
 * a game.  Hook mounts with the lobby, unmounts with it.  Simple.
 */

import { useEffect, useRef } from "react";
import type { LobbyEvent } from "../api/client";
import { useAuthStore } from "../store/authStore";

interface Options {
  onEvent: (e: LobbyEvent) => void;
  /** Called on (re)connect — lobby should refetch the list so any
   *  events missed during downtime are caught. */
  onOpen?: () => void;
}

export function useLobbySocket({ onEvent, onOpen }: Options): void {
  const username = useAuthStore((s) => s.username);
  const token = useAuthStore((s) => s.token);

  // Keep callbacks in refs so the effect's deps don't include them.
  // Otherwise every lobby re-render (state change) would tear down
  // and rebuild the socket — death by reconnect storm.
  const onEventRef = useRef(onEvent);
  const onOpenRef  = useRef(onOpen);
  onEventRef.current = onEvent;
  onOpenRef.current  = onOpen;

  useEffect(() => {
    // Not logged in yet → nothing to connect with.  The effect re-runs
    // when username/token populate.
    if (!username && !token) return;

    // WS URL derived from the page origin.  Dev vite-proxy forwards
    // /ws/* to the backend with `ws: true`.  Prod nginx does the same.
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const qs = new URLSearchParams();
    if (username) qs.set("userId", username);   // dev mode
    if (token)    qs.set("token", token);       // token mode
    const url = `${proto}//${window.location.host}/ws/lobby?${qs}`;

    let ws: WebSocket | null = null;
    let stopped = false;
    let backoffMs = 500;
    let timer: number | undefined;

    const connect = () => {
      ws = new WebSocket(url);

      ws.onopen = () => {
        backoffMs = 500;  // reset on successful connect
        onOpenRef.current?.();
      };

      ws.onmessage = (ev) => {
        try {
          const payload = JSON.parse(ev.data) as LobbyEvent;
          onEventRef.current(payload);
        } catch {
          // Malformed frame — ignore.  We don't want one bad event to
          // tear down the whole connection.
        }
      };

      ws.onclose = (ev) => {
        ws = null;
        if (stopped) return;

        // Code 1008 = policy violation = auth rejected server-side.
        // No point retrying with the same creds — the auth store's
        // bootstrap() will have to sort it out and this effect will
        // re-run with fresh username/token when it does.
        if (ev.code === 1008) return;

        // Everything else (network blip, server restart) → backoff
        // and retry.  Capped so we don't hammer a dead server.
        timer = window.setTimeout(connect, backoffMs);
        backoffMs = Math.min(backoffMs * 2, 10_000);
      };

      ws.onerror = () => {
        // onerror always fires before onclose for connection failures.
        // We handle retry in onclose, so nothing to do here — but
        // having an empty handler stops the default "uncaught error"
        // console noise in some browsers.
      };
    };

    connect();

    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      // `ws?.close()` on a socket that's still in CONNECTING throws
      // in some browsers.  Check the state.
      if (ws && ws.readyState <= WebSocket.OPEN) {
        ws.close(1000, "component unmounted");
      }
    };
  }, [username, token]);
}
