/**
 * Build a trackerless magnet URI from a torrent infohash and optional display title.
 */
export function buildMagnetUri(hash: string, title?: string): string {
  const cleanHash = (hash || '').trim().toUpperCase();
  const dn = title ? `&dn=${encodeURIComponent(title)}` : '';
  return `magnet:?xt=urn:btih:${cleanHash}${dn}`;
}
