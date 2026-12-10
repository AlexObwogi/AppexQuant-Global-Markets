let inMemoryAccessToken: string | null = null;
let inMemoryCsrfToken: string | null = null;

export function setAuthTokens(accessToken: string | null, csrfToken?: string | null): void {
  inMemoryAccessToken = accessToken;
  if (csrfToken !== undefined) {
    inMemoryCsrfToken = csrfToken;
  }
}

export function setCsrfToken(csrfToken: string | null): void {
  inMemoryCsrfToken = csrfToken;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export class ApiError extends Error {
  public status: number;
  public code?: string;
  public detail?: string;
  public correlationId?: string;
  public hint?: string;
  constructor(
    message: string,
    status: number,
    code?: string,
    detail?: string,
    correlationId?: string,
    hint?: string
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.correlationId = correlationId;
    this.hint = hint;
  }
}

function summarizeNonJsonError(raw: string, status: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return `Request failed (${status})`;
  // Strip HTML tags if a reverse proxy / serverless gateway returned an HTML error page
  const withoutTags = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!withoutTags) return `Server error (${status})`;
  return withoutTags.length > 260 ? `${withoutTags.slice(0, 260)}...` : withoutTags;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }
  if (inMemoryCsrfToken) {
    headers.set('X-CSRF-Token', inMemoryCsrfToken);
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch (err: unknown) {
    throw new ApiError(
      err instanceof Error ? `Network error: ${err.message}` : 'Network request failed. Please check your connection.',
      0,
      'NETWORK_ERROR'
    );
  }

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = { error: summarizeNonJsonError(text, res.status) };
    }
  }

  if (!res.ok) {
    const baseError = typeof json.error === 'string' && json.error.trim()
      ? json.error.trim()
      : typeof json.message === 'string' && json.message.trim()
        ? json.message.trim()
        : `Request failed (${res.status})`;
    const detail = typeof json.detail === 'string' && json.detail.trim() ? json.detail.trim() : undefined;
    const code = typeof json.code === 'string' && json.code.trim() ? json.code.trim() : undefined;
    const correlationId =
      typeof json.correlationId === 'string' && json.correlationId.trim()
        ? json.correlationId.trim()
        : undefined;
    const hint = typeof json.hint === 'string' && json.hint.trim() ? json.hint.trim() : undefined;

    let displayMessage = baseError;
    if (detail && detail !== baseError) {
      displayMessage = `${baseError}: ${detail}`;
    }
    if (correlationId) {
      displayMessage = `${displayMessage} (Ref: ${correlationId})`;
    }

    throw new ApiError(displayMessage, res.status, code, detail, correlationId, hint);
  }

  return json as T;
}
