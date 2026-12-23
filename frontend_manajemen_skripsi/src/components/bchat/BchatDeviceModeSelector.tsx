'use client';

import React, { useEffect, useState } from 'react';
import {
  getDeviceUsageMode,
  setDeviceUsageMode,
  type BchatDeviceUsageMode,
} from '@/lib/bchat/device/bchat-device-mode';

const DEVICE_MODE_CHANGED_EVENT = 'bchat:device-mode-changed';

const MODE_OPTIONS: Array<{
  id: BchatDeviceUsageMode;
  label: string;
  activeClass: string;
}> = [
  {
    id: 'PRIVATE',
    label: 'Perangkat Pribadi',
    activeClass: 'bg-emerald-600 text-white border-emerald-600 shadow-xs',
  },
  {
    id: 'PUBLIC',
    label: 'Perangkat Publik',
    activeClass: 'bg-amber-600 text-white border-amber-600 shadow-xs',
  },
];

export interface BchatDeviceModeSelectorProps {
  /** Opsional untuk memaksa sinkronisasi ulang saat modal dibuka kembali */
  syncTrigger?: boolean;
  className?: string;
}

/**
 * Pemilih Mode Penggunaan Perangkat B-CHAT untuk sesi peramban saat ini
 * (Perangkat Pribadi vs Perangkat Publik).
 */
export function BchatDeviceModeSelector({
  syncTrigger,
  className = '',
}: BchatDeviceModeSelectorProps) {
  const [deviceMode, setDeviceMode] = useState<BchatDeviceUsageMode>('PRIVATE');

  useEffect(() => {
    setDeviceMode(getDeviceUsageMode());
  }, [syncTrigger]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleSync = (event: Event) => {
      const customEvent = event as CustomEvent<BchatDeviceUsageMode>;
      if (customEvent.detail === 'PRIVATE' || customEvent.detail === 'PUBLIC') {
        setDeviceMode(customEvent.detail);
      } else {
        setDeviceMode(getDeviceUsageMode());
      }
    };
    window.addEventListener(DEVICE_MODE_CHANGED_EVENT, handleSync);
    return () => {
      window.removeEventListener(DEVICE_MODE_CHANGED_EVENT, handleSync);
    };
  }, []);

  const handleSelectMode = (nextMode: BchatDeviceUsageMode) => {
    setDeviceUsageMode(nextMode);
    setDeviceMode(nextMode);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent<BchatDeviceUsageMode>(DEVICE_MODE_CHANGED_EVENT, {
          detail: nextMode,
        })
      );
    }
  };

  return (
    <div
      className={`p-3 rounded-xl bg-slate-50 border border-slate-200/90 space-y-2 ${className}`.trim()}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-700">
          Mode Perangkat B-CHAT
        </p>
        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
            deviceMode === 'PUBLIC'
              ? 'bg-amber-100 text-amber-800'
              : 'bg-emerald-100 text-emerald-800'
          }`}
        >
          {deviceMode === 'PUBLIC' ? 'Publik' : 'Pribadi'}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {MODE_OPTIONS.map((option) => {
          const isSelected = deviceMode === option.id;
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => handleSelectMode(option.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                isSelected
                  ? option.activeClass
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>

      <p className="text-[11px] text-slate-500 leading-snug">
        {deviceMode === 'PUBLIC'
          ? 'Mode Publik: seluruh riwayat & kunci lokal B-CHAT akan dibersihkan otomatis saat logout.'
          : 'Mode Pribadi: identitas perangkat & riwayat chat lokal tetap tersimpan di peramban ini.'}
      </p>
    </div>
  );
}

