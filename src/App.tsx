import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { Film, Zap, AlertCircle, RefreshCw, Layers } from 'lucide-react';
import { Navbar } from './components/Navbar';
import { FilterBar, FilterOptions } from './components/FilterBar';
import { MovieCard } from './components/MovieCard';
import { Pagination } from './components/Pagination';
import { FooterSeo } from './components/FooterSeo';
import { ToastProvider, useToast } from './components/Toast';
import { Movie, Torrent, CacheMap, YTSListResponse } from './types/movie';
import {
  fetchMoviesFromFrontend,
  checkTorboxCacheApi,
  addTorrentToTorboxApi,
} from './lib/api';
import {
  StoredTorrentRecord,
  getTorrentRecords,
  getTorrentRecord,
  openTorboxDownloadLink,
} from './lib/db';

const SettingsModal = lazy(() => import('./components/SettingsModal'));
const MovieDetailsModal = lazy(() => import('./components/MovieDetailsModal'));

const DEFAULT_FILTERS: FilterOptions = {
  queryTerm: '',
  genre: '',
  year: '',
  quality: '',
  sortBy: 'date_added',
  orderBy: 'desc',
  minimumRating: '0',
  cachedOnly: false,
};

const CATEGORY_FILTER_OVERRIDES: Record<string, Partial<FilterOptions>> = {
  all: {},
  '2160p': { quality: '2160p' },
  trending: { sortBy: 'download_count' },
  popular: { sortBy: 'download_count' },
  top_rated: { sortBy: 'rating', minimumRating: '7' },
};

function MainApp() {
  const { toast } = useToast();

  // Storage and credentials state
  const [torboxKey, setTorboxKey] = useState<string>('');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Movie list and query state
  const [movies, setMovies] = useState<Movie[]>([]);
  const [totalResults, setTotalResults] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [isLoadingMovies, setIsLoadingMovies] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Selected movie for details modal
  const [selectedMovie, setSelectedMovie] = useState<Movie | null>(null);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);

  // Torbox Cache Map & Status & Downloaded DB Map
  const [cacheMap, setCacheMap] = useState<CacheMap>({});
  const cacheMapRef = useRef<CacheMap>({});
  cacheMapRef.current = cacheMap;
  const [downloadedMap, setDownloadedMap] = useState<Record<string, StoredTorrentRecord>>({});
  const [isCheckingCache, setIsCheckingCache] = useState<boolean>(false);

  const moviesAbortRef = useRef<AbortController | null>(null);
  const forceNextCacheCheckRef = useRef<boolean>(false);

  // Filter state
  const [filters, setFilters] = useState<FilterOptions>(DEFAULT_FILTERS);

  // Active top navigation category
  const [activeCategory, setActiveCategory] = useState<string>('all');

  const saveTorboxKey = useCallback((newKey: string) => {
    setTorboxKey(newKey);
    try {
      if (newKey) {
        localStorage.setItem('torbox_api_key', newKey);
      } else {
        localStorage.removeItem('torbox_api_key');
      }
    } catch {
      // Ignore
    }
  }, []);

  // Load Torbox API key from ?key= URL parameter or localStorage on mount
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.has('key')) {
        const keyFromUrl = (params.get('key') || '').trim();
        params.delete('key');
        const remaining = params.toString();
        const nextUrl = remaining
          ? `${window.location.pathname}?${remaining}${window.location.hash}`
          : `${window.location.pathname || '/'}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);

        if (keyFromUrl) {
          saveTorboxKey(keyFromUrl);
          toast({
            type: 'success',
            title: 'Torbox Settings Saved',
            description: 'API Key saved. Hashes will now automatically check Torbox cache status.',
          });
          return;
        }
      }

      const savedKey = localStorage.getItem('torbox_api_key');
      if (savedKey) {
        setTorboxKey(savedKey);
      }
    } catch {
      // Ignore localStorage / history errors in restricted environments
    }
  }, [saveTorboxKey, toast]);
 
  // Dynamic document title for search indexing and user navigation
  useEffect(() => {
    let title = 'LumiTorrent - YTS & Torbox Movie Hub';
    if (filters.queryTerm) {
      title = `${filters.queryTerm} - Movies on LumiTorrent`;
    } else if (filters.genre && filters.genre !== 'All Genres') {
      title = `${filters.genre} Movies - LumiTorrent`;
    } else if (filters.quality && filters.quality !== 'All') {
      title = `${filters.quality} Movies - LumiTorrent`;
    } else if (currentPage > 1) {
      title = `LumiTorrent - Page ${currentPage}`;
    }
    document.title = title;
  }, [filters.queryTerm, filters.genre, filters.quality, currentPage]);

  // Fetch movies directly from frontend (accel.li supports CORS)
  const fetchMovies = useCallback(async () => {
    moviesAbortRef.current?.abort();
    const controller = new AbortController();
    moviesAbortRef.current = controller;

    setIsLoadingMovies(true);
    setErrorMessage(null);

    try {
      const data: YTSListResponse = await fetchMoviesFromFrontend(
        {
          page: currentPage,
          limit: 20,
          sortBy: filters.sortBy,
          orderBy: filters.orderBy,
          queryTerm: filters.queryTerm,
          genre: filters.genre,
          year: filters.year,
          minimumRating: filters.minimumRating,
          quality: filters.quality,
        },
        controller.signal
      );

      if (controller.signal.aborted) return;

      if (data.status === 'ok') {
        const fetchedMovies = data.data?.movies || [];
        setMovies(fetchedMovies);
        setTotalResults(data.data?.movie_count || 0);
      } else {
        setMovies([]);
        setTotalResults(0);
        if (data.status_message && data.status_message !== 'No movies found') {
          setErrorMessage(data.status_message);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to fetch movies from YTS.'
      );
      setMovies([]);
    } finally {
      if (!controller.signal.aborted) {
        setIsLoadingMovies(false);
      }
    }
  }, [currentPage, filters.sortBy, filters.orderBy, filters.queryTerm, filters.year, filters.genre, filters.minimumRating, filters.quality]);

  // Trigger movie fetch on filter / page change
  useEffect(() => {
    fetchMovies();
    return () => {
      moviesAbortRef.current?.abort();
    };
  }, [fetchMovies]);

  // Gather unchecked hashes and check Torbox cache status (pass force=true to re-verify all hashes)
  const checkTorboxCache = useCallback(
    async (targetMovies: Movie[], force = false) => {
      if (!torboxKey.trim()) {
        return;
      }

      const seen = new Set<string>();
      const hashesToCheck: string[] = [];
      targetMovies.forEach((m) => {
        if (m.torrents && Array.isArray(m.torrents)) {
          m.torrents.forEach((t) => {
            const h = t.hash?.trim().toLowerCase();
            if (h && h.length >= 32 && !seen.has(h)) {
              seen.add(h);
              if (force || !(h in cacheMapRef.current)) {
                hashesToCheck.push(h);
              }
            }
          });
        }
      });

      if (hashesToCheck.length === 0) return;

      setIsCheckingCache(true);
      try {
        const result = await checkTorboxCacheApi(torboxKey, hashesToCheck);

        if (result.success && result.cached) {
          setCacheMap((prev) => ({
            ...prev,
            ...result.cached,
          }));
          if (result.updatedRecords) {
            setDownloadedMap((prev) => ({
              ...prev,
              ...result.updatedRecords,
            }));
          }
        } else if (result.error === 'BAD_TOKEN') {
          toast({
            type: 'error',
            title: 'Torbox API Key Error',
            description: 'Torbox token was rejected. Please verify your key in Settings.',
          });
        }
      } catch (err) {
        console.error('Failed to check Torbox cache:', err);
      } finally {
        setIsCheckingCache(false);
      }
    },
    [torboxKey, toast]
  );

  // Trigger cache check and load IndexedDB download records when movies update
  useEffect(() => {
    if (movies.length > 0) {
      const hashes: string[] = [];
      movies.forEach((m) => {
        if (m.torrents && Array.isArray(m.torrents)) {
          m.torrents.forEach((t) => {
            if (t.hash) hashes.push(t.hash);
          });
        }
      });
      getTorrentRecords(hashes).then((records) => {
        setDownloadedMap((prev) => ({ ...prev, ...records }));
      });

      const force = forceNextCacheCheckRef.current;
      forceNextCacheCheckRef.current = false;
      if (torboxKey.trim()) {
        checkTorboxCache(movies, force);
      }
    }
  }, [movies, torboxKey, checkTorboxCache]);

  // Handle adding torrent to Torbox (direct frontend call with proxy fallback if CORS locked)
  const handleAddToTorbox = useCallback(
    async (torrent: Torrent, movieTitle: string) => {
      if (!torboxKey.trim()) {
        setIsSettingsOpen(true);
        toast({
          type: 'info',
          title: 'Torbox Key Required',
          description: 'Please set your Torbox API key first in Settings.',
        });
        return;
      }

      try {
        const data = await addTorrentToTorboxApi(
          torboxKey,
          torrent.hash,
          `${movieTitle} [${torrent.quality}.${torrent.type}]`
        );

        if (data.success) {
          toast({
            type: 'success',
            title: 'Added to Torbox Cloud!',
            description: data.detail || `${movieTitle} was added to your Torbox account.`,
            duration: 5000,
          });

          // Mark as cached locally so user sees immediate feedback
          setCacheMap((prev) => ({
            ...prev,
            [torrent.hash.toLowerCase()]: { cached: true },
          }));

          // Fetch updated DB record (torrent_id)
          const updatedRecord = await getTorrentRecord(torrent.hash);
          if (updatedRecord) {
            setDownloadedMap((prev) => ({
              ...prev,
              [torrent.hash.toLowerCase()]: updatedRecord,
            }));
          }
        } else {
          toast({
            type: 'error',
            title: 'Torbox Request Failed',
            description: data.detail || 'Could not add torrent to Torbox.',
            duration: 5000,
          });
        }
      } catch (err) {
        toast({
          type: 'error',
          title: 'Network Error',
          description: err instanceof Error ? err.message : 'Failed to reach Torbox API.',
        });
      }
    },
    [torboxKey, toast]
  );

  // Handle opening download / stream link in new tab
  const handleOpenDownload = useCallback(
    (torrent: Torrent) => {
      if (!torboxKey.trim()) {
        setIsSettingsOpen(true);
        return;
      }
      const lowerHash = (torrent.hash || '').trim().toLowerCase();
      const record = downloadedMap[lowerHash];
      if (record && record.id) {
        openTorboxDownloadLink(torboxKey, record.id, record.fileID);
      } else {
        toast({
          type: 'info',
          title: 'Adding to Torbox...',
          description: 'Torrent ID not found yet. Adding to Torbox to enable direct download.',
        });
        handleAddToTorbox(torrent, selectedMovie?.title || 'Movie');
      }
    },
    [torboxKey, downloadedMap, selectedMovie, toast, handleAddToTorbox]
  );

  // Filter movies for "cached only" toggle
  const displayedMovies = useMemo(() => {
    if (!filters.cachedOnly) return movies;

    return movies.filter((m) => {
      if (!m.torrents || m.torrents.length === 0) return false;
      return m.torrents.some((t) => {
        const h = t.hash?.toLowerCase();
        return cacheMap[h]?.cached === true;
      });
    });
  }, [movies, filters.cachedOnly, cacheMap]);

  // Single-pass stats for Navbar
  const { totalTorrentsOnPage, totalCachedOnPage } = useMemo(() => {
    let total = 0;
    let cached = 0;
    for (const m of movies) {
      if (!m.torrents) continue;
      total += m.torrents.length;
      for (const t of m.torrents) {
        if (cacheMap[t.hash?.toLowerCase()]?.cached === true) {
          cached += 1;
        }
      }
    }
    return { totalTorrentsOnPage: total, totalCachedOnPage: cached };
  }, [movies, cacheMap]);

  // Handle navigation category click
  const handleSelectCategory = (cat: string) => {
    setActiveCategory(cat);
    setCurrentPage(1);

    if (cat === 'cached_only' || cat === 'cached') {
      if (!torboxKey) {
        setIsSettingsOpen(true);
        toast({
          type: 'info',
          title: 'Torbox API Key Needed',
          description: 'Add your Torbox API key to detect and filter instant cached streams.',
        });
      }
      setFilters((prev) => ({
        ...prev,
        cachedOnly: true,
      }));
      return;
    }

    const overrides = CATEGORY_FILTER_OVERRIDES[cat];
    if (overrides) {
      setFilters({ ...DEFAULT_FILTERS, ...overrides });
    }
  };

  const handleOpenDetails = (movie: Movie) => {
    setSelectedMovie(movie);
    setIsDetailsOpen(true);
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col font-sans">
      {/* Main Navbar */}
      <Navbar
        onOpenSettings={() => setIsSettingsOpen(true)}
        hasApiKey={Boolean(torboxKey.trim())}
        totalCachedOnPage={totalCachedOnPage}
        totalTorrentsOnPage={totalTorrentsOnPage}
        onSelectCategory={handleSelectCategory}
        activeCategory={activeCategory}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 w-full">
        {/* Hero Section */}
        <div className="mb-4 sm:mb-6 rounded-2xl bg-gradient-to-r from-neutral-900 via-neutral-900/90 to-neutral-950 border border-neutral-800 p-4 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-4 sm:gap-6 relative overflow-hidden shadow-xl">
          <div className="relative z-10 max-w-2xl space-y-1.5 sm:space-y-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
              <Zap className="w-3.5 h-3.5" />
              Direct Torbox Cloud Integration
            </div>
            <h1 className="text-xl sm:text-3xl font-extrabold tracking-tight text-white">
              YTS Cinema Catalog with Real-Time Debrid Cache
            </h1>
            <p className="text-xs sm:text-sm text-neutral-400 leading-relaxed">
              Explore 75,000+ movies in 720p, 1080p & 2160p (x265). Automatically checks which torrent hashes are instantly cached on Torbox cloud storage for zero-waiting downloads.
            </p>
          </div>

          <div className="relative z-10 flex items-center gap-2.5 sm:gap-3">
            <button
              onClick={() => {
                if (!torboxKey) {
                  setIsSettingsOpen(true);
                } else {
                  setFilters((prev) => ({ ...prev, cachedOnly: !prev.cachedOnly }));
                }
              }}
              className={`flex-1 sm:flex-none px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-all shadow-md ${
                filters.cachedOnly
                  ? 'bg-emerald-600 text-white hover:bg-emerald-500 ring-2 ring-emerald-400/30'
                  : 'bg-neutral-800 text-neutral-200 hover:bg-neutral-700 border border-neutral-700'
              }`}
            >
              <Zap className={`w-4 h-4 ${filters.cachedOnly ? 'fill-white text-white' : 'text-emerald-400'}`} />
              <span>{filters.cachedOnly ? 'Showing Cached Only' : 'Filter Cached Torrents'}</span>
            </button>

            <button
              onClick={() => {
                forceNextCacheCheckRef.current = true;
                fetchMovies();
              }}
              className="px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 flex items-center justify-center gap-1.5 transition-colors"
              title="Refresh catalog & cache status"
              aria-label="Refresh catalog and cache status"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingMovies || isCheckingCache ? 'animate-spin text-emerald-400' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <FilterBar
          filters={filters}
          onChange={(updated) => {
            setFilters((prev) => ({ ...prev, ...updated }));
            setCurrentPage(1);
          }}
          onReset={() => {
            setFilters(DEFAULT_FILTERS);
            setCurrentPage(1);
          }}
          totalResults={totalResults}
          hasApiKey={Boolean(torboxKey.trim())}
        />

        {/* Active Filter Indicators */}
        {filters.cachedOnly && (
          <div className="mb-4 flex items-center justify-between p-3 rounded-xl bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-300">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>
                Filtering by <strong>Torbox Instant Cached</strong> ({displayedMovies.length} movies on this page have cloud-cached copies)
              </span>
            </div>
            <button
              onClick={() => setFilters((prev) => ({ ...prev, cachedOnly: false }))}
              className="text-xs text-emerald-400 hover:text-emerald-200 underline font-medium"
            >
              Show all movies
            </button>
          </div>
        )}

        {/* Error Notification */}
        {errorMessage && (
          <div className="mb-6 p-4 rounded-xl bg-rose-950/40 border border-rose-500/30 flex items-center justify-between text-xs text-rose-300">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button
              onClick={fetchMovies}
              className="px-2.5 py-1 rounded bg-rose-900/60 hover:bg-rose-900 text-rose-200 transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {/* Movie Grid Section */}
        {isLoadingMovies ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {Array.from({ length: 10 }).map((_, i) => (
              <div
                key={i}
                className="rounded-xl border border-neutral-800 bg-neutral-900/40 overflow-hidden animate-pulse flex flex-col aspect-[2/3.8]"
              >
                <div className="w-full aspect-[2/3] bg-neutral-800/60" />
                <div className="p-3 space-y-2 flex-1">
                  <div className="h-4 bg-neutral-800 rounded w-3/4" />
                  <div className="h-3 bg-neutral-800 rounded w-1/2" />
                  <div className="h-6 bg-neutral-800 rounded w-full mt-4" />
                </div>
              </div>
            ))}
          </div>
        ) : displayedMovies.length === 0 ? (
          <div className="py-20 text-center rounded-2xl border border-neutral-800/80 bg-neutral-900/30 p-8 space-y-4">
            <Layers className="w-12 h-12 mx-auto text-neutral-600" />
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-neutral-300">No movies found</h3>
              <p className="text-xs text-neutral-500 max-w-sm mx-auto">
                {filters.cachedOnly
                  ? 'None of the movies on this page are currently cached in your Torbox cloud. Try turning off "Cached Only" or checking another page.'
                  : 'Try adjusting your search keywords, genre, or release year filters.'}
              </p>
            </div>
            {filters.cachedOnly && (
              <button
                onClick={() => setFilters((prev) => ({ ...prev, cachedOnly: false }))}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors"
              >
                Show All Releases
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {displayedMovies.map((movie) => (
              <MovieCard
                key={movie.id}
                movie={movie}
                cacheMap={cacheMap}
                downloadedMap={downloadedMap}
                isCheckingCache={isCheckingCache}
                hasApiKey={Boolean(torboxKey.trim())}
                onOpenDetails={handleOpenDetails}
                onAddToTorbox={handleAddToTorbox}
                onOpenDownload={handleOpenDownload}
                onOpenSettings={() => setIsSettingsOpen(true)}
              />
            ))}
          </div>
        )}

        {/* Pagination Section (20 per page) */}
        {!isLoadingMovies && displayedMovies.length > 0 && (
          <Pagination
            currentPage={currentPage}
            totalResults={totalResults}
            pageSize={20}
            onPageChange={(page) => {
              setCurrentPage(page);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            isLoading={isLoadingMovies}
          />
        )}
      </main>

      {/* Enhanced SEO Footer & FAQ Section */}
      <FooterSeo />

      {/* Settings Modal */}
      <Suspense fallback={null}>
        {isSettingsOpen && (
          <SettingsModal
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            apiKey={torboxKey}
            onSaveKey={saveTorboxKey}
            onRecheckCache={() => checkTorboxCache(movies, true)}
          />
        )}
      </Suspense>

      {/* Movie Details Modal */}
      <Suspense fallback={null}>
        {isDetailsOpen && (
          <MovieDetailsModal
            movie={selectedMovie}
            isOpen={isDetailsOpen}
            onClose={() => setIsDetailsOpen(false)}
            cacheMap={cacheMap}
            downloadedMap={downloadedMap}
            hasApiKey={Boolean(torboxKey.trim())}
            onAddToTorbox={handleAddToTorbox}
            onOpenDownload={handleOpenDownload}
            onOpenSettings={() => setIsSettingsOpen(true)}
          />
        )}
      </Suspense>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <MainApp />
    </ToastProvider>
  );
}