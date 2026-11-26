import { ApiError } from './api-error';

export interface ApiClientConfig {
  baseUrl: string;
  getToken: () => string | null;
  getRefreshToken: () => string | null;
  onTokenRefreshed: (accessToken: string, refreshToken: string) => void;
  onUnauthorized?: () => void;
  /** Appelé quand un geste IA est refusé pour quota épuisé (429 GESTURE_QUOTA_EXCEEDED). */
  onQuotaExceeded?: (
    message: string,
    details?: { quotaLimit?: number; quotaUsed?: number }
  ) => void;
  timeout?: number;
}

export class RelinkiaApiClient {
  private baseUrl: string;
  private getToken: () => string | null;
  private getRefreshToken: () => string | null;
  private onTokenRefreshed: (accessToken: string, refreshToken: string) => void;
  private onUnauthorized?: () => void;
  private onQuotaExceeded?: (
    message: string,
    details?: { quotaLimit?: number; quotaUsed?: number }
  ) => void;
  private timeout: number;
  private refreshPromise: Promise<boolean> | null = null;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.getToken = config.getToken;
    this.getRefreshToken = config.getRefreshToken;
    this.onTokenRefreshed = config.onTokenRefreshed;
    this.onUnauthorized = config.onUnauthorized;
    this.onQuotaExceeded = config.onQuotaExceeded;
    this.timeout = config.timeout ?? 30000;
  }

  async get<T>(
    path: string,
    params?: Record<string, string | number | boolean | undefined>
  ): Promise<T> {
    const url = this.buildUrl(path, params);
    return this.request<T>(url, { method: 'GET' });
  }

  async post<T>(path: string, data?: unknown): Promise<T> {
    return this.request<T>(this.buildUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
  }

  async patch<T>(path: string, data?: unknown): Promise<T> {
    return this.request<T>(this.buildUrl(path), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
  }

  async put<T>(path: string, data?: unknown): Promise<T> {
    return this.request<T>(this.buildUrl(path), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
  }

  async delete(path: string): Promise<void> {
    await this.request<void>(this.buildUrl(path), { method: 'DELETE' });
  }

  async healthCheck(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async refreshAccessToken(): Promise<boolean> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) {
      this.onUnauthorized?.();
      return false;
    }
    return this.tryRefresh(refreshToken);
  }

  private buildUrl(
    path: string,
    params?: Record<string, string | number | boolean | undefined>
  ): string {
    const url = new URL(`${this.baseUrl}/${path.replace(/^\//, '')}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  private async request<T>(url: string, init: RequestInit): Promise<T> {
    const response = await this.doFetch(url, init);

    if (response.status === 429) {
      const err = await this.createApiError(response);
      if (err.isGestureQuotaExceeded) {
        this.onQuotaExceeded?.(err.message, err.quotaDetails);
        throw err;
      }
      return this.retryWithBackoff<T>(url, init);
    }

    if (response.status === 401) {
      return this.handleUnauthorized<T>(url, init);
    }

    if (!response.ok) {
      throw await this.createApiError(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return response.json() as Promise<T>;
  }

  private async requestWithoutRefresh<T>(url: string, init: RequestInit): Promise<T> {
    const response = await this.doFetch(url, init);

    if (!response.ok) {
      if (response.status === 401) {
        this.onUnauthorized?.();
      }
      throw await this.createApiError(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return response.json() as Promise<T>;
  }

  private async doFetch(url: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    const token = this.getToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return fetch(url, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(this.timeout),
    });
  }

  private async handleUnauthorized<T>(url: string, init: RequestInit): Promise<T> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) {
      this.onUnauthorized?.();
      throw new ApiError('Session expired', 401, 'Unauthorized');
    }

    const refreshed = await this.tryRefresh(refreshToken);
    if (!refreshed) {
      this.onUnauthorized?.();
      throw new ApiError('Session expired', 401, 'Unauthorized');
    }

    return this.requestWithoutRefresh<T>(url, init);
  }

  private async tryRefresh(refreshToken: string): Promise<boolean> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.executeRefresh(refreshToken);
    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async executeRefresh(refreshToken: string): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) return false;

      const data = (await response.json()) as { accessToken: string; refreshToken: string };
      this.onTokenRefreshed(data.accessToken, data.refreshToken);
      return true;
    } catch {
      return false;
    }
  }

  private async retryWithBackoff<T>(url: string, init: RequestInit, attempt = 0): Promise<T> {
    const maxRetries = 3;
    if (attempt >= maxRetries) {
      throw new ApiError('Rate limited after max retries', 429, 'Too Many Requests');
    }

    const delay = Math.min(1000 * Math.pow(2, attempt), 8000);
    await new Promise((resolve) => setTimeout(resolve, delay));

    const response = await this.doFetch(url, init);

    if (response.status === 429) {
      return this.retryWithBackoff<T>(url, init, attempt + 1);
    }

    if (response.status === 401) {
      return this.handleUnauthorized<T>(url, init);
    }

    if (!response.ok) {
      throw await this.createApiError(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return response.json() as Promise<T>;
  }

  private async createApiError(response: Response): Promise<ApiError> {
    let data: unknown;
    try {
      data = await response.clone().json();
    } catch {
      // No JSON body
    }
    const message =
      typeof data === 'object' && data !== null && 'message' in data
        ? String((data as { message: string }).message)
        : `HTTP ${response.status}: ${response.statusText}`;
    return new ApiError(message, response.status, response.statusText, data);
  }
}
