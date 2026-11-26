import type { RealtimeEventMap } from '../types/realtime';

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export type ConnectionStateListener = (state: ConnectionState) => void;

export interface WebSocketConfig {
  serverUrl: string;
  getToken: () => string | null;
  /**
   * Triggered when the server rejects the connection with a "44 invalid token"
   * packet. Implementations should refresh the access token and resolve `true`
   * on success so that the WebSocket can retry with the fresh token. Resolving
   * `false` aborts further reconnection attempts.
   */
  onAuthError?: () => Promise<boolean>;
}

/** Handshake Engine.IO « 0{...} » (seuls les champs utilisés sont typés). */
interface EngineIoHandshake {
  pingInterval?: number | null;
  pingTimeout?: number | null;
}

/** Garde du handshake : un objet dont pingInterval/pingTimeout sont absents ou numériques. */
function isEngineIoHandshake(value: unknown): value is EngineIoHandshake {
  if (typeof value !== 'object' || value === null) return false;
  const interval = 'pingInterval' in value ? value.pingInterval : undefined;
  const timeout = 'pingTimeout' in value ? value.pingTimeout : undefined;
  return (
    (interval === undefined || interval === null || typeof interval === 'number') &&
    (timeout === undefined || timeout === null || typeof timeout === 'number')
  );
}

/** Paquet d'évènement Socket.IO « 42[eventName, payload] ». */
type SocketIoEventPacket = [eventName: string, payload?: unknown];

function isSocketIoEventPacket(value: unknown): value is SocketIoEventPacket {
  return Array.isArray(value) && typeof value[0] === 'string';
}

const MAX_RECONNECT_DELAY_MS = 30_000;
const BASE_RECONNECT_DELAY_MS = 1_000;
const MAX_AUTH_REFRESH_ATTEMPTS = 2;

/**
 * Client WebSocket natif qui implémente le protocole Engine.IO v4 / Socket.io v4.
 *
 * Remplace socket.io-client pour éliminer ~280 KB du bundle.
 * Le WebSocket est disponible nativement dans Electron (runtime Obsidian).
 *
 * Protocole Engine.IO v4 :
 *   "0{...}"   → open (handshake serveur, contient pingInterval/pingTimeout)
 *   "2"        → ping (serveur → client)
 *   "3"        → pong (client → serveur, en réponse au ping)
 *   "40{...}"  → socket.io connect (client → serveur, avec auth)
 *   "40"       → socket.io connect ack (serveur → client)
 *   "42[...]"  → socket.io event (bidirectionnel)
 *   "44{...}"  → socket.io connect error
 */
export class WebSocketService {
  private ws: WebSocket | null = null;
  private state: ConnectionState = 'disconnected';
  private stateListeners = new Set<ConnectionStateListener>();
  private handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private pingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private serverPingInterval = 25_000;
  private serverPingTimeout = 20_000;
  private intentionalClose = false;
  private authRefreshAttempts = 0;
  private authRefreshInFlight: Promise<boolean> | null = null;

  constructor(private config: WebSocketConfig) {}

  get connectionState(): ConnectionState {
    return this.state;
  }

  get isConnected(): boolean {
    return this.state === 'connected';
  }

  connect(): void {
    if (this.ws) return;

    const token = this.config.getToken();
    if (!token) return;

    this.intentionalClose = false;
    this.reconnectAttempts = 0;
    this.doConnect(token);
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.clearReconnectTimer();
    this.clearPingTimeout();
    this.ws?.close();
    this.ws = null;
    this.authRefreshAttempts = 0;
    this.setState('disconnected');
  }

  on<K extends keyof RealtimeEventMap>(
    event: K,
    listener: (data: RealtimeEventMap[K]) => void
  ): void {
    if (!this.handlers.has(event)) {
      this.handlers.set(event, new Set());
    }
    this.handlers.get(event)?.add(listener as (...args: unknown[]) => void);
  }

  off<K extends keyof RealtimeEventMap>(
    event: K,
    listener: (data: RealtimeEventMap[K]) => void
  ): void {
    this.handlers.get(event)?.delete(listener as (...args: unknown[]) => void);
  }

  onStateChange(listener: ConnectionStateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  // --- Private ---

  private doConnect(token: string): void {
    const isReconnect = this.reconnectAttempts > 0;
    this.setState(isReconnect ? 'reconnecting' : 'connecting');

    // Convert HTTP(S) URL to WS(S) and target Engine.IO v4 endpoint
    let origin: string;
    try {
      origin = new URL(this.config.serverUrl).origin;
    } catch {
      origin = this.config.serverUrl;
    }
    const wsUrl = origin.replace(/^http/, 'ws');
    const url = `${wsUrl}/socket.io/?EIO=4&transport=websocket`;

    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      // Send socket.io connect packet with JWT auth.
      // In Socket.IO v4 the JSON payload of the "40" packet is assigned
      // directly to `socket.handshake.auth` server-side, so we must NOT
      // wrap it in an extra `{ auth: ... }` object.
      this.ws?.send(`40${JSON.stringify({ token })}`);
    };

    this.ws.onmessage = (event: MessageEvent) => {
      this.handlePacket(event.data as string);
    };

    this.ws.onclose = () => {
      this.clearPingTimeout();
      if (!this.intentionalClose) {
        this.scheduleReconnect();
      }
    };

    this.ws.onerror = () => {
      // onclose will fire right after — reconnect is handled there
    };
  }

  private handlePacket(raw: string): void {
    // Engine.IO open — server sends "0{...}" with pingInterval/pingTimeout
    if (raw.startsWith('0')) {
      try {
        const data: unknown = JSON.parse(raw.slice(1));
        if (isEngineIoHandshake(data)) {
          this.serverPingInterval = data.pingInterval ?? 25_000;
          this.serverPingTimeout = data.pingTimeout ?? 20_000;
        }
      } catch {
        /* ignore */
      }
      this.resetPingTimeout();
      return;
    }

    // Engine.IO ping from server — respond with pong
    if (raw === '2') {
      this.ws?.send('3');
      this.resetPingTimeout();
      return;
    }

    // Engine.IO pong (response to client ping — shouldn't happen in our case)
    if (raw === '3') {
      this.resetPingTimeout();
      return;
    }

    // Socket.io connect ack — "40" (possibly with JSON sid)
    if (raw.startsWith('40')) {
      this.reconnectAttempts = 0;
      this.authRefreshAttempts = 0;
      this.setState('connected');
      return;
    }

    // Socket.io event — "42" + JSON([eventName, payload])
    if (raw.startsWith('42')) {
      try {
        const packet: unknown = JSON.parse(raw.slice(2));
        if (isSocketIoEventPacket(packet)) {
          const [eventName, payload] = packet;
          this.emit(eventName, payload);
        }
      } catch {
        /* ignore malformed packets */
      }
      return;
    }

    // Socket.io connect error — "44" + JSON error
    if (raw.startsWith('44')) {
      let errorMessage = '';
      try {
        const error: unknown = JSON.parse(raw.slice(2));
        errorMessage =
          typeof error === 'object' &&
          error !== null &&
          'message' in error &&
          typeof error.message === 'string'
            ? error.message
            : JSON.stringify(error);
        console.error('[Relinkia:WS] Connection refused:', error);
      } catch {
        /* ignore */
      }

      const looksLikeAuthError = /token|auth|unauthor/i.test(errorMessage);
      if (looksLikeAuthError && this.config.onAuthError) {
        this.handleAuthError();
        return;
      }

      if (this.state === 'connecting' || this.state === 'reconnecting') {
        this.setState('disconnected');
      }
    }
  }

  /**
   * Refresh the access token after the server rejected the connection with an
   * auth error. Reconnects with the fresh token on success, gives up after
   * MAX_AUTH_REFRESH_ATTEMPTS to avoid infinite loops.
   */
  private handleAuthError(): void {
    if (this.authRefreshAttempts >= MAX_AUTH_REFRESH_ATTEMPTS) {
      console.error('[Relinkia:WS] Auth refresh exhausted — giving up');
      this.setState('disconnected');
      return;
    }
    this.authRefreshAttempts++;

    this.ws?.close();
    this.ws = null;
    this.clearPingTimeout();

    if (!this.authRefreshInFlight) {
      this.authRefreshInFlight = this.config
        .onAuthError?.()
        .catch(() => false)
        .finally(() => {
          this.authRefreshInFlight = null;
        }) as Promise<boolean>;
    }

    void this.authRefreshInFlight.then((ok) => {
      if (this.intentionalClose) return;
      if (!ok) {
        this.setState('disconnected');
        return;
      }
      const freshToken = this.config.getToken();
      if (!freshToken) {
        this.setState('disconnected');
        return;
      }
      this.reconnectAttempts = 0;
      this.doConnect(freshToken);
    });
  }

  private emit(eventName: string, data: unknown): void {
    const listeners = this.handlers.get(eventName);
    if (!listeners) return;
    for (const listener of listeners) {
      listener(data);
    }
  }

  /**
   * Reset the ping timeout. If we don't receive a ping from the server
   * within (pingInterval + pingTimeout), the connection is considered dead.
   */
  private resetPingTimeout(): void {
    this.clearPingTimeout();
    const deadline = this.serverPingInterval + this.serverPingTimeout;
    this.pingTimeoutTimer = setTimeout(() => {
      this.pingTimeoutTimer = null;
      // Connection is dead — force close to trigger reconnect
      this.ws?.close();
    }, deadline);
  }

  private clearPingTimeout(): void {
    if (this.pingTimeoutTimer) {
      clearTimeout(this.pingTimeoutTimer);
      this.pingTimeoutTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.setState('reconnecting');

    const delay = Math.min(
      BASE_RECONNECT_DELAY_MS * Math.pow(1.5, this.reconnectAttempts),
      MAX_RECONNECT_DELAY_MS
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAttempts++;

      // Re-read the token in case it was refreshed
      const token = this.config.getToken();
      if (!token) {
        this.setState('disconnected');
        return;
      }

      this.ws = null;
      this.doConnect(token);
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setState(newState: ConnectionState): void {
    if (this.state === newState) return;
    this.state = newState;
    for (const listener of this.stateListeners) {
      listener(newState);
    }
  }
}
