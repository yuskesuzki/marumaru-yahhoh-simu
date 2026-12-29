import { useEffect, useRef, useState } from 'react';
import { MapPin, Search, X } from 'lucide-react';
import type { MunicipalityMaster } from '../../shared/types';
import { api } from '../api/client';

interface Props {
  selected: MunicipalityMaster | null;
  onSelect: (item: MunicipalityMaster | null) => void;
  disabled?: boolean;
}

export function MunicipalityAutocomplete({ selected, onSelect, disabled }: Props) {
  const [inputValue, setInputValue] = useState(selected?.fullName ?? '');
  const [items, setItems] = useState<MunicipalityMaster[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setInputValue(selected?.fullName ?? '');
  }, [selected]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.searchMunicipalities(inputValue.trim(), 50);
        if (active) {
          setItems(res);
          setHighlightIndex(res.length > 0 ? 0 : -1);
        }
      } catch {
        if (active) setItems([]);
      } finally {
        if (active) setLoading(false);
      }
    }, 150);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [inputValue, open]);

  const handleSelect = (item: MunicipalityMaster) => {
    setInputValue(item.fullName);
    onSelect(item);
    setOpen(false);
    setHighlightIndex(-1);
  };

  const handleClear = () => {
    setInputValue('');
    onSelect(null);
    setItems([]);
    inputRef.current?.focus();
    setOpen(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      setOpen(true);
      return;
    }
    if (!open) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((prev) => Math.min(prev + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && highlightIndex >= 0 && items[highlightIndex]) {
      e.preventDefault();
      handleSelect(items[highlightIndex]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} className="relative flex-1">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          ref={inputRef}
          type="text"
          value={inputValue}
          disabled={disabled}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            const val = e.target.value;
            setInputValue(val);
            if (selected && val !== selected.fullName) {
              onSelect(null);
            }
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder="都道府県・市区町村名を入力（例: 千葉県柏市、札幌市中央区）"
          aria-label="都道府県・市区町村名"
          aria-autocomplete="list"
          aria-expanded={open}
          autoComplete="off"
          className="h-12 w-full rounded-xl border border-slate-300 bg-white pl-10 pr-10 text-base text-slate-900 shadow-sm outline-none transition focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 disabled:opacity-60"
        />
        {inputValue && (
          <button
            type="button"
            onClick={handleClear}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="入力をクリア"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl"
        >
          {loading ? (
            <div className="px-4 py-3 text-sm text-slate-500">検索中...</div>
          ) : items.length === 0 ? (
            <div className="px-4 py-3 text-sm text-slate-500">該当する市区町村が見つかりません</div>
          ) : (
            items.map((item, idx) => {
              const isActive = idx === highlightIndex;
              const isSelected = selected?.loaUri === item.loaUri;
              return (
                <button
                  key={item.loaUri}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setHighlightIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(item);
                  }}
                  className={`flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm transition ${
                    isActive
                      ? 'bg-orange-50 text-orange-900'
                      : isSelected
                        ? 'bg-slate-50 text-slate-900'
                        : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <MapPin
                    className={`h-4 w-4 shrink-0 ${
                      isActive || isSelected ? 'text-orange-500' : 'text-slate-400'
                    }`}
                  />
                  <span className="truncate font-medium">{item.fullName}</span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
