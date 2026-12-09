export const CLIENT_BUILD_ID: string =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_BUILD_ID || 'dev-local';

export const SW_CACHE_NAME = 'quantis-shell-v3';
export const SW_META_CACHE_NAME = 'quantis-meta-v3';
