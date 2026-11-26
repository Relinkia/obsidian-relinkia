export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly statusText: string,
    public readonly data?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }

  /** true si le body porte le discriminant backend GESTURE_QUOTA_EXCEEDED (429). */
  get isGestureQuotaExceeded(): boolean {
    return (
      this.status === 429 &&
      typeof this.data === 'object' &&
      this.data !== null &&
      (this.data as { error?: unknown }).error === 'GESTURE_QUOTA_EXCEEDED'
    );
  }

  /** details du quota si présents ({ quotaLimit, quotaUsed, plan, dayBucket }), sinon undefined. */
  get quotaDetails():
    | { quotaLimit?: number; quotaUsed?: number; plan?: string; dayBucket?: string }
    | undefined {
    if (typeof this.data !== 'object' || this.data === null) return undefined;
    return (this.data as { details?: Record<string, unknown> }).details as
      | { quotaLimit?: number; quotaUsed?: number; plan?: string; dayBucket?: string }
      | undefined;
  }

  get isServerError(): boolean {
    return this.status >= 500;
  }
}

/** Lève quand le refresh token est expiré ou absent — déclenche un logout silencieux. */
export class SessionExpiredError extends Error {
  constructor() {
    super('Session expired');
    this.name = 'SessionExpiredError';
  }
}
