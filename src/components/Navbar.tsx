'use client';

import React from 'react';
import { Settings, Film, Zap, Key } from 'lucide-react';
import { useIsMobile } from '../hooks/use-mobile';

interface NavbarProps {
  onOpenSettings: () => void;
  hasApiKey: boolean;
  totalCachedOnPage: number;
  totalTorrentsOnPage: number;
  onSelectCategory?: (category: string) => void;
  activeCategory?: string;
}

const NAV_CATEGORIES = [
  { id: 'all', label: 'All Movies', icon: false },
  { id: '2160p', label: '4K UHD', icon: false },
  { id: 'cached_only', label: 'Cached Stream', icon: true },
  { id: 'trending', label: 'Popular & Seeds', icon: false },
] as const;

export function Navbar({
  onOpenSettings,
  hasApiKey,
  totalCachedOnPage,
  totalTorrentsOnPage,
  onSelectCategory,
  activeCategory = 'all',
}: NavbarProps) {
  const isMobile = useIsMobile();

  return (
    <header className="sticky top-0 z-40 w-full bg-neutral-950/90 backdrop-blur-md border-b border-neutral-800">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-4">
        {/* Zone 1: Brand title */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
            <Film className="w-4 h-4" />
          </div>
          <a
            href="/"
            className="text-base sm:text-lg font-bold tracking-tight text-white hover:text-emerald-400 transition-colors"
          >
            LumiTorrent
          </a>
        </div>

        {/* Zone 2: Desktop navigation links */}
        {!isMobile && (
          <nav className="flex items-center gap-6 text-sm font-medium text-neutral-400">
            {NAV_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                onClick={() => onSelectCategory?.(cat.id)}
                className={`transition-colors text-left hover:text-white flex items-center gap-1.5 ${
                  activeCategory === cat.id ? 'text-emerald-400 font-semibold' : ''
                }`}
              >
                {cat.icon && <Zap className="w-3.5 h-3.5 text-emerald-400" />}
                {cat.label}
              </button>
            ))}
          </nav>
        )}

        {/* Zone 3: Actions - Torbox Status & Settings Button */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          {hasApiKey ? (
            <div
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-neutral-900 border border-neutral-800 text-xs text-neutral-300"
              title="Cached torrents detected on the current page ready for instantaneous cloud debrid streaming"
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span className="font-mono tabular-nums text-emerald-400 font-medium">
                {totalCachedOnPage}/{totalTorrentsOnPage}
              </span>
              {!isMobile && <span className="text-neutral-400 text-[11px]">Torbox Cached</span>}
            </div>
          ) : (
            <button
              onClick={onOpenSettings}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300 hover:bg-amber-500/20 transition-colors"
            >
              <Key className="w-3 h-3" />
              <span>{isMobile ? 'Add Key' : 'Set Torbox Key'}</span>
            </button>
          )}

          <button
            onClick={onOpenSettings}
            className="flex items-center gap-2 p-2 sm:px-3 sm:py-1.5 bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 text-xs font-medium rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            aria-label="Torbox Settings"
          >
            <Settings className="w-4 h-4 text-neutral-400" />
            {!isMobile && <span>Torbox Settings</span>}
          </button>
        </div>
      </div>

      {/* Mobile scrollable category pills */}
      {isMobile && (
        <nav
          aria-label="Movie categories"
          className="px-4 pb-2.5 flex items-center gap-1.5 overflow-x-auto border-t border-neutral-900/80 pt-2"
        >
          {NAV_CATEGORIES.map((cat) => {
            const isActive = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                onClick={() => onSelectCategory?.(cat.id)}
                className={`shrink-0 flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium transition-colors border ${
                  isActive
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-neutral-900/90 border-neutral-800 text-neutral-400 active:bg-neutral-800'
                }`}
              >
                {cat.icon && <Zap className="w-3 h-3 text-emerald-400" />}
                <span>{cat.label}</span>
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
}
