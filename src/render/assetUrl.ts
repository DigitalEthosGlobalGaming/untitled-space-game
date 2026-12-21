/** Resolve a path relative to the assets root (public/assets) against Vite's base URL. */
export function assetUrl(path: string): string {
  return `${import.meta.env.BASE_URL}assets/${path.replace(/^\/+/, '')}`;
}
