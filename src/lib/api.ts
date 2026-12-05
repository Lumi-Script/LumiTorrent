import { YTSListResponse, Movie, CacheMap } from '../types/movie';
import { StoredTorrentRecord, saveTorrentRecordsBatch, saveDownloadedTorrent } from './db';
import { buildMagnetUri } from './utils';

export const YTS_SITE_URL = 'https://yts.gg'; // Considered the "offical" yts url
const YTS_BASE_URL = 'https://movies-api.accel.li/api/v2';

/**
 * Fetch movies list directly from the frontend (accel.li supports CORS with Access-Control-Allow-Origin: *)
 */
export async function fetchMoviesFromFrontend(
  params: {
    page: number;
    limit?: number;
    queryTerm?: string;
    genre?: string;
    year?: string;
    sortBy?: string;
    orderBy?: string;
    minimumRating?: string;
    quality?: string;
  },
  signal?: AbortSignal
): Promise<YTSListResponse> {
  const queryParams = new URLSearchParams({
    page: String(params.page || 1),
    limit: String(params.limit || 20),
    sort_by: params.sortBy || 'date_added',
    order_by: params.orderBy || 'desc',
  });

  let effectiveQuery = (params.queryTerm || '').trim();
  if (params.year && params.year !== 'All Years') {
    effectiveQuery = effectiveQuery ? `${effectiveQuery} ${params.year}` : params.year;
  }

  if (effectiveQuery) {
    queryParams.set('query_term', effectiveQuery);
  }
  if (params.genre && params.genre !== 'All Genres') {
    queryParams.set('genre', params.genre);
  }
  if (params.minimumRating && params.minimumRating !== '0') {
    queryParams.set('minimum_rating', params.minimumRating);
  }
  if (params.quality && params.quality !== 'All') {
    queryParams.set('quality', params.quality);
  }

  const directUrl = `${YTS_BASE_URL}/list_movies.json?${queryParams.toString()}`;

  const res = await fetch(directUrl, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    throw new Error(`YTS request failed with status ${res.status}`);
  }

  return await res.json();
}

/**
 * Fetch movie details directly from the frontend
 */
export async function fetchMovieDetailsFromFrontend(
  movieId: number,
  signal?: AbortSignal
): Promise<Movie | null> {
  const directUrl = `${YTS_BASE_URL}/movie_details.json?movie_id=${movieId}&with_images=true&with_cast=true`;

  try {
    const res = await fetch(directUrl, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json' },
    });

    if (res.ok) {
      const json = await res.json();
      return json.data?.movie || null;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    console.warn('Direct frontend YTS details call failed:', err);
  }

  return null;
}

interface TorboxCacheFile {
  id?: number;
  file_id?: number;
  name?: string;
  size?: number;
  size_bytes?: number;
}

interface TorboxCacheEntry {
  hash?: string;
  torrent_hash?: string;
  name?: string;
  files?: TorboxCacheFile[];
}

function buildLargestFileRecord(hash: string, entry: unknown): StoredTorrentRecord | null {
  if (!entry || typeof entry !== 'object') return null;

  const { files, name } = entry as TorboxCacheEntry;
  if (!Array.isArray(files) || files.length === 0) return null;

  let largest = files[0];
  for (const f of files) {
    const fSize = f.size ?? f.size_bytes ?? 0;
    const lSize = largest.size ?? largest.size_bytes ?? 0;
    if (fSize > lSize) {
      largest = f;
    }
  }

  const fileID = largest.id ?? largest.file_id;
  if (typeof fileID !== 'number' || isNaN(fileID)) return null;

  const fileSize = largest.size ?? largest.size_bytes;
  return {
    hash,
    fileID,
    ...(largest.name ? { fileName: largest.name } : {}),
    ...(fileSize !== undefined ? { fileSize } : {}),
    ...(name ? { name } : {}),
  };
}

/**
 * Check Torbox cache status
 * Calls /api/torbox/checkcached which Vite dev server reroutes to https://api.torbox.app/v1/api/torrents/checkcached
 * (and Cloudflare entrypoint reroutes when deployed).
 */
export async function checkTorboxCacheApi(
  apiKey: string,
  hashes: string[]
): Promise<{
  success: boolean;
  cached: CacheMap;
  updatedRecords?: Record<string, StoredTorrentRecord>;
  error?: string;
  detail?: string;
}> {
  if (!apiKey.trim() || hashes.length === 0) {
    return { success: false, cached: {} };
  }

  const cleanHashes = Array.from(
    new Set(hashes.map((h) => h.trim().toLowerCase()).filter((h) => h.length >= 32))
  );
  const commaSeparated = cleanHashes.join(',');
  const proxyUrl = `/api/torbox/checkcached?hash=${encodeURIComponent(commaSeparated)}&format=object&list_files=true`;

  try {
    const res = await fetch(proxyUrl, {
      method: 'GET',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });

    // Check if redirected by preview host
    if (res.redirected || (res.headers.get('content-type')?.includes('text/html'))) {
      throw new Error('Host redirected request. Please ensure session cookies are enabled.');
    }

    const data = await res.json();

    if (res.ok) {
      const result: CacheMap = {};
      // Initialize all requested hashes to uncached by default
      for (const h of cleanHashes) {
        result[h] = { cached: false };
      }

      const pendingDbUpdates: StoredTorrentRecord[] = [];

      // Torbox returns data as an object of cached hashes or list of cached objects
      if (data?.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
        for (const [hashKey, val] of Object.entries(data.data)) {
          const lowerKey = hashKey.toLowerCase();
          const entry = val as TorboxCacheEntry | null;
          const isCached = Boolean(
            val === true ||
            (typeof val === 'object' && entry !== null && (entry.name || Array.isArray(entry.files)))
          );
          result[lowerKey] = { cached: isCached };

          const record = buildLargestFileRecord(lowerKey, val);
          if (record) pendingDbUpdates.push(record);
        }
      } else if (data?.data && Array.isArray(data.data)) {
        for (const item of data.data) {
          if (typeof item === 'string') {
            result[item.toLowerCase()] = { cached: true };
          } else if (item && typeof item === 'object') {
            const entry = item as TorboxCacheEntry;
            const h = (entry.hash || entry.torrent_hash || '').toLowerCase();
            if (h) {
              result[h] = { cached: true };
              const record = buildLargestFileRecord(h, item);
              if (record) pendingDbUpdates.push(record);
            }
          }
        }
      }

      const updatedRecords =
        pendingDbUpdates.length > 0
          ? await saveTorrentRecordsBatch(pendingDbUpdates)
          : undefined;

      return { success: true, cached: result, updatedRecords, detail: data?.detail };
    }

    if (data?.error === 'BAD_TOKEN') {
      return { success: false, cached: {}, error: 'BAD_TOKEN' };
    }

    return { success: false, cached: {}, error: data?.detail || 'Cache check failed' };
  } catch (err) {
    return {
      success: false,
      cached: {},
      error: err instanceof Error ? err.message : 'Failed to reach Torbox cache API',
    };
  }
}

/**
 * Add torrent to Torbox account
 * Calls /api/torbox/createtorrent which Vite dev server reroutes to https://api.torbox.app/v1/api/torrents/createtorrent
 * (and Cloudflare entrypoint reroutes when deployed).
 */
export async function addTorrentToTorboxApi(
  apiKey: string,
  hash: string,
  movieTitle: string
): Promise<{ success: boolean; detail?: string; error?: string; torrentID?: number }> {
  const cleanHash = hash.trim().toUpperCase();
  const magnet = buildMagnetUri(cleanHash, movieTitle);

  try {
    const formData = new FormData();
    formData.append('magnet', magnet);
    formData.append('name', movieTitle);

    const res = await fetch('/api/torbox/createtorrent', {
      method: 'POST',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    });

    if (res.redirected || (res.headers.get('content-type')?.includes('text/html'))) {
      throw new Error('Host redirected request. Please reload and ensure session cookies are accepted.');
    }

    const data = await res.json();
    if (res.ok && data.success) {
      // Extract torrent_id and store in IndexedDB
      const torrentId =
        data?.data?.torrent_id ??
        data?.data?.torrentId ??
        data?.torrent_id ??
        data?.torrentId ??
        data?.data?.id ??
        data?.id;

      const numId = typeof torrentId === 'number' ? torrentId : Number(torrentId);
      if (!isNaN(numId) && numId > 0) {
        await saveDownloadedTorrent(cleanHash.toLowerCase(), numId, movieTitle);
      }

      return {
        success: true,
        torrentID: !isNaN(numId) && numId > 0 ? numId : undefined,
        detail: data.detail || 'Torrent added to Torbox successfully!',
      };
    }

    return {
      success: false,
      detail: data.detail || 'Failed to add torrent to Torbox.',
    };
  } catch (err) {
    return {
      success: false,
      detail: err instanceof Error ? err.message : 'Failed to reach Torbox service.',
    };
  }
}

/**
 * Test Torbox API key
 * Calls /api/torbox/user which Vite dev server reroutes to https://api.torbox.app/v1/api/user/me
 * (and Cloudflare entrypoint reroutes when deployed).
 */
export async function testTorboxKeyApi(apiKey: string): Promise<{
  success: boolean;
  message: string;
  email?: string;
  plan?: string | number;
}> {
  try {
    const res = await fetch('/api/torbox/user', {
      method: 'GET',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });

    if (res.redirected || (res.headers.get('content-type')?.includes('text/html'))) {
      throw new Error('Host redirected request.');
    }

    const data = await res.json();
    if (res.ok && data.success) {
      return {
        success: true,
        message: 'Connection successful! Torbox authenticated.',
        email: data.data?.email,
        plan: data.data?.plan,
      };
    }

    return {
      success: false,
      message: data.detail || 'Invalid Torbox API key.',
    };
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : 'Network failure reaching Torbox.',
    };
  }
}
