// Shared browser/server limits. Uploads are cropped locally, never sent at original size.
export const AVATAR_SIZE = 160;
export const AVATAR_MAX_BYTES = 12 * 1024;
export const AVATAR_MAX_DATA_URL = 4 * Math.ceil(AVATAR_MAX_BYTES / 3) + 32;
export const AVATAR_SOURCE_MAX_BYTES = 25 * 1024 * 1024;
export const AVATAR_SOURCE_MAX_PIXELS = 45_000_000;
export function avatarCrop(width: number, height: number, zoom: number, x: number, y: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error("invalidAvatar");
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const size = Math.min(width, height) / clamp(zoom, 1, 4);
  return { size, left: (width - size) * clamp(x, 0, 1), top: (height - size) * clamp(y, 0, 1) };
}
export function avatarUrl(id: string, version?: string | null) {
  return version ? `/api/budget/avatar/${encodeURIComponent(id)}?v=${encodeURIComponent(version)}` : "";
}
