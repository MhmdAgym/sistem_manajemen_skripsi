'use client';

import React, { useMemo } from 'react';
import { encodeQrMatrix } from '@/lib/bchat/device/bchat-qr-encoder';

interface BchatQrCodeSvgProps {
  value: string;
  sizePx?: number;
  className?: string;
}

export function BchatQrCodeSvg({ value, sizePx = 164, className = '' }: BchatQrCodeSvgProps) {
  const encoded = useMemo(() => {
    try {
      return encodeQrMatrix(value);
    } catch {
      return null;
    }
  }, [value]);

  if (!encoded) {
    return null;
  }

  const quiet = 2;
  const total = encoded.size + quiet * 2;
  const pathParts: string[] = [];

  for (let r = 0; r < encoded.size; r++) {
    for (let c = 0; c < encoded.size; c++) {
      if (encoded.modules[r][c]) {
        pathParts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }

  return (
    <svg
      width={sizePx}
      height={sizePx}
      viewBox={`0 0 ${total} ${total}`}
      role="img"
      aria-label="QR Code Pairing Perangkat B-CHAT"
      className={`bg-white rounded-xl p-1.5 border border-slate-200 shadow-2xs ${className}`}
      shapeRendering="crispEdges"
    >
      <rect x={0} y={0} width={total} height={total} fill="#ffffff" />
      <path d={pathParts.join('')} fill="#0f172a" />
    </svg>
  );
}

