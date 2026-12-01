import type { AttributionParams } from '../shared/types.ts';

const STORAGE_KEY = 'quantis_first_touch_attribution_v1';

const TRACKED_KEYS = [
  'affiliate_token',
  't',
  'sidi',
  'ca',
  'utm_source',
  'utm_medium',
  'utm_campaign',
] as const;

export function captureFirstTouchAttribution(search: string, pathname: string): AttributionParams | null {
  if (typeof window === 'undefined') return null;

  try {
    const existingRaw = window.localStorage.getItem(STORAGE_KEY);
    if (existingRaw) {
      return JSON.parse(existingRaw) as AttributionParams;
    }

    const params = new URLSearchParams(search || window.location.search);
    const extracted: AttributionParams = {};
    let foundAny = false;

    for (const key of TRACKED_KEYS) {
      const val = params.get(key)?.trim();
      if (val) {
        extracted[key] = val.slice(0, 120);
        foundAny = true;
      }
    }

    if (!foundAny) return null;

    extracted.landingPath = (pathname || window.location.pathname).slice(0, 300);
    extracted.capturedAt = new Date().toISOString();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(extracted));
    return extracted;
  } catch {
    return null;
  }
}

export function getFirstTouchAttribution(): AttributionParams | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as AttributionParams) : null;
  } catch {
    return null;
  }
}

export function sanitizeNextPath(raw: string | null | undefined, fallback = '/app'): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.includes('://') &&
    !trimmed.startsWith('/login') &&
    !trimmed.startsWith('/register')
  ) {
    return trimmed;
  }
  return fallback;
}
