import { requestUrl } from 'obsidian';
import type { RequestUrlParam } from 'obsidian';
import type RelinkiaPlugin from '../main';
import type { LoginResponse, UserMeResponse } from '../types/settings';
import type { ByokProvider, ByokStatusResponse } from '../types/byok';
import { ApiError, SessionExpiredError } from './api-error';

/**
 * Réponse de GET /api/import/my-latest
 * Utilisé par le settings tab pour afficher le statut du dernier import (IMP-011).
 */
export interface LatestImportResponse {
  jobId: string;
  startedAt: string;
  finalizedAt?: string;
  status: 'pending' | 'indexing' | 'done' | 'partial' | 'failed';
  notesCreated: number;
  notesIndexed: number;
  notesFailed: number;
  connectionsFound: number;
  conceptsExtracted: number;
  durationSec: number | null;
  errorMessage?: string;
}

/**
 * Service HTTP du settings tab.
 * Utilise `requestUrl` d'Obsidian pour contourner les restrictions CORS
 * du WebView (desktop et mobile via Capacitor.js — SPIKE-053, SPIKE-054).
 *
 * @see EPIC-OBS-008 S-SETTINGS-002
 * @see SPIKE-052 Endpoints BYOK
 */
export class SettingsApiService {
  constructor(private readonly plugin: RelinkiaPlugin) {}

  private get baseUrl(): string {
    return this.plugin.settings.serverUrl.replace(/\/$/, '');
  }

  /**
   * Authentifie l'utilisateur et stocke les tokens dans plugin.settings.
   * Le mot de passe n'est jamais stocké dans plugin.settings ni logué.
   */
  async login(email: string, password: string): Promise<LoginResponse> {
    const res = await requestUrl({
      url: `${this.baseUrl}/auth/login`,
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ email, password }),
      throw: false,
    });

    if (res.status >= 400) {
      throw new Error(`Login failed: ${res.status}`);
    }

    const data = res.json as LoginResponse;
    this.plugin.settings.accessToken = data.accessToken;
    this.plugin.settings.refreshToken = data.refreshToken;
    this.plugin.settings.userEmail = data.user.email;
    this.plugin.settings.userName = data.user.profile.name;
    if (data.user.featureLevel != null) this.plugin.settings.featureLevel = data.user.featureLevel;
    // BUG-176: lire le contrat réel (subscription.plan), retirer les champs fantômes (plan/credits/creditsMax/resetDate)
    if (data.user.subscription?.plan != null)
      this.plugin.settings.plan = data.user.subscription.plan;
    // credits/creditsMax ne sont pas dans le contrat login — alimentés par onQuotaExceeded (details du 429)
    await this.plugin.saveSettings();
    return data;
  }

  /**
   * Effectue une requête authentifiée (header Authorization: Bearer).
   * Sur 401 : refresh automatique du token puis relance de la requête.
   * Si le refresh échoue → SessionExpiredError (tokens invalidés).
   */
  async authenticatedRequest<T>(path: string, method: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.plugin.settings.accessToken ?? ''}`,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const params: RequestUrlParam = {
      url: `${this.baseUrl}${path}`,
      method,
      headers,
      throw: false,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    };

    const res = await requestUrl(params);

    if (res.status === 401) {
      if (path === '/auth/refresh') {
        this.clearTokens();
        throw new SessionExpiredError();
      }
      await this.refreshAccessToken();
      return this.authenticatedRequest<T>(path, method, body);
    }

    if (res.status >= 400) {
      // BUG-176: porter le message serveur (body.message) dans l'ApiError, ne pas créer une Error générique
      const data = res.json as { message?: string; error?: string } | undefined;
      const message =
        (data as { message?: string } | undefined)?.message ?? `HTTP ${res.status}: ${path}`;
      throw new ApiError(message, res.status, '', data);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return res.json as T;
  }

  async refreshAccessToken(): Promise<void> {
    const refreshToken = this.plugin.settings.refreshToken;
    if (!refreshToken) {
      this.clearTokens();
      throw new SessionExpiredError();
    }

    const res = await requestUrl({
      url: `${this.baseUrl}/auth/refresh`,
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ refreshToken }),
      throw: false,
    });

    if (res.status >= 400) {
      this.clearTokens();
      throw new SessionExpiredError();
    }

    const data = res.json as { accessToken: string; refreshToken: string };
    this.plugin.settings.accessToken = data.accessToken;
    this.plugin.settings.refreshToken = data.refreshToken;
    await this.plugin.saveSettings();
    this.plugin.ensureRealtimeConnections();
  }

  private clearTokens(): void {
    this.plugin.settings.accessToken = null;
    this.plugin.settings.refreshToken = null;
  }

  async getProfile(): Promise<UserMeResponse> {
    return this.authenticatedRequest<UserMeResponse>('/users/me', 'GET');
  }

  async saveByokKey(provider: ByokProvider, apiKey: string): Promise<void> {
    await this.authenticatedRequest<void>(`/byok/keys/${provider}`, 'PUT', { apiKey });
  }

  async deleteByokKey(provider: ByokProvider): Promise<void> {
    await this.authenticatedRequest<void>(`/byok/keys/${provider}`, 'DELETE');
  }

  async getByokStatus(): Promise<ByokStatusResponse> {
    return this.authenticatedRequest<ByokStatusResponse>('/byok/status', 'GET');
  }

  /**
   * Retourne le dernier import de l'utilisateur courant depuis le serveur.
   * Utilisé par le settings tab pour afficher des données fraîches (IMP-011).
   * Retourne null si aucun import.
   */
  async getLatestImport(): Promise<LatestImportResponse | null> {
    return this.authenticatedRequest<LatestImportResponse | null>('/import/my-latest', 'GET');
  }
}
