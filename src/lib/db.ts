/**
 * IndexedDB storage for LumiTorrent
 * Stores torrent info by hash for speed: HASH -> { hash, id?: number, fileID?: number, ... }
 * - id: Torbox torrent_id / torrentID received when added/downloaded
 * - fileID: ID of largest file retrieved during cache check
 */

export interface StoredTorrentRecord {
  hash: string; // Lowercase 40-char infohash (primary key)
  id?: number; // Torbox torrentID
  fileID?: number; // ID of largest media file
  name?: string;
  fileName?: string;
  fileSize?: number;
  downloadedAt?: number;
}

const DB_NAME = 'LumiTorrentDB';
const DB_VERSION = 2;
const STORE_NAME = 'torrents';

let dbPromise: Promise<IDBDatabase> | null = null;

function openLumiTorrentDB(): Promise<IDBDatabase> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.reject(new Error('IndexedDB is not available in this environment'));
  }

  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const req = event.target as IDBOpenDBRequest;
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'hash' });
      } else if (req.transaction) {
        const store = req.transaction.objectStore(STORE_NAME);
        if (store.indexNames.contains('hash')) {
          store.deleteIndex('hash');
        }
        if (store.indexNames.contains('id')) {
          store.deleteIndex('id');
        }
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Failed to open LumiTorrentDB'));
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('Opening LumiTorrentDB was blocked by another connection'));
    };
  });

  return dbPromise;
}

/**
 * Retrieve a torrent record by hash
 */
export async function getTorrentRecord(hash: string): Promise<StoredTorrentRecord | undefined> {
  const cleanHash = (hash || '').trim().toLowerCase();
  if (!cleanHash) return undefined;

  try {
    const db = await openLumiTorrentDB();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const req = store.get(cleanHash);

      req.onsuccess = () => resolve(req.result || undefined);
      req.onerror = () => reject(req.error);
      transaction.onabort = () => reject(transaction.error || new Error('IndexedDB read aborted'));
    });
  } catch (err) {
    console.warn('Error reading from IndexedDB:', err);
    return undefined;
  }
}

/**
 * Retrieve multiple torrent records by an array of hashes
 */
export async function getTorrentRecords(
  hashes: string[]
): Promise<Record<string, StoredTorrentRecord>> {
  const result: Record<string, StoredTorrentRecord> = {};
  if (!hashes || hashes.length === 0) return result;

  const cleanHashes = Array.from(
    new Set(hashes.map((h) => (h || '').trim().toLowerCase()).filter(Boolean))
  );
  if (cleanHashes.length === 0) return result;

  try {
    const db = await openLumiTorrentDB();
    return await new Promise((resolve) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);

      for (const h of cleanHashes) {
        const req = store.get(h);
        req.onsuccess = () => {
          if (req.result) {
            result[h] = req.result;
          }
        };
        req.onerror = (event) => {
          // Keep remaining reads in the batch alive if a single key fails
          event.preventDefault();
        };
      }

      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => resolve(result);
      transaction.onabort = () => resolve(result);
    });
  } catch (err) {
    console.warn('Error batch reading from IndexedDB:', err);
    return result;
  }
}

/**
 * Merge incoming torrent fields onto an existing record and detect whether anything changed.
 */
function mergeTorrentRecord(
  existing: StoredTorrentRecord | undefined,
  incoming: StoredTorrentRecord,
  cleanHash: string
): { merged: StoredTorrentRecord; changed: boolean } {
  const merged: StoredTorrentRecord = existing ? { ...existing, hash: cleanHash } : { hash: cleanHash };

  if (incoming.id !== undefined) merged.id = incoming.id;
  if (incoming.fileID !== undefined) merged.fileID = incoming.fileID;
  if (incoming.name !== undefined) merged.name = incoming.name;
  if (incoming.fileName !== undefined) merged.fileName = incoming.fileName;
  if (incoming.fileSize !== undefined) merged.fileSize = incoming.fileSize;
  if (incoming.downloadedAt !== undefined) merged.downloadedAt = incoming.downloadedAt;

  const changed =
    !existing ||
    existing.id !== merged.id ||
    existing.fileID !== merged.fileID ||
    existing.name !== merged.name ||
    existing.fileName !== merged.fileName ||
    existing.fileSize !== merged.fileSize ||
    existing.downloadedAt !== merged.downloadedAt;

  return { merged, changed };
}

/**
 * Save or update multiple torrent records in a single IndexedDB transaction,
 * skipping writes for records whose persisted fields did not change.
 */
export async function saveTorrentRecordsBatch(
  records: StoredTorrentRecord[]
): Promise<Record<string, StoredTorrentRecord>> {
  const deduped = new Map<string, StoredTorrentRecord>();
  for (const record of records) {
    const cleanHash = (record.hash || '').trim().toLowerCase();
    if (!cleanHash) continue;
    const prev = deduped.get(cleanHash);
    deduped.set(cleanHash, mergeTorrentRecord(prev, record, cleanHash).merged);
  }

  if (deduped.size === 0) return {};

  const saved: Record<string, StoredTorrentRecord> = {};

  try {
    const db = await openLumiTorrentDB();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);

      for (const [cleanHash, incoming] of deduped) {
        const getReq = store.get(cleanHash);
        getReq.onsuccess = () => {
          const { merged, changed } = mergeTorrentRecord(getReq.result, incoming, cleanHash);
          saved[cleanHash] = merged;
          if (changed) {
            store.put(merged);
          }
        };
        getReq.onerror = (event) => {
          event.preventDefault();
          const { merged } = mergeTorrentRecord(undefined, incoming, cleanHash);
          saved[cleanHash] = merged;
          store.put(merged);
        };
      }

      transaction.oncomplete = () => resolve(saved);
      transaction.onerror = () => reject(transaction.error || new Error('IndexedDB write failed'));
      transaction.onabort = () => reject(transaction.error || new Error('IndexedDB write aborted'));
    });
  } catch (err) {
    console.warn('Error writing to IndexedDB:', err);
    return saved;
  }
}

/**
 * Save or update a torrent record in IndexedDB
 */
export async function saveTorrentRecord(record: StoredTorrentRecord): Promise<void> {
  await saveTorrentRecordsBatch([record]);
}

/**
 * Store the torrentID when a torrent is downloaded / created in Torbox
 */
export async function saveDownloadedTorrent(
  hash: string,
  torrentID: number,
  name?: string
): Promise<void> {
  await saveTorrentRecord({
    hash,
    id: torrentID,
    downloadedAt: Date.now(),
    ...(name ? { name } : {}),
  });
}

/**
 * Build the direct download / stream link for Torbox
 * URL: https://api.torbox.app/v1/api/torrents/requestdl?token=APIKEY&torrent_id=NUMBER&file_id=NUMBER&redirect=true
 */
export function buildTorboxRequestDlUrl(
  apiKey: string,
  torrentId: number,
  fileId?: number
): string {
  const params = new URLSearchParams({
    token: apiKey.trim(),
    torrent_id: String(torrentId),
    redirect: 'true',
  });

  if (typeof fileId === 'number' && !isNaN(fileId)) {
    params.set('file_id', String(fileId));
  }

  return `https://api.torbox.app/v1/api/torrents/requestdl?${params.toString()}`;
}

/**
 * Trigger opening the Torbox direct download link in a new tab
 */
export function openTorboxDownloadLink(
  apiKey: string,
  torrentId: number,
  fileId?: number
): void {
  const url = buildTorboxRequestDlUrl(apiKey, torrentId, fileId);
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
