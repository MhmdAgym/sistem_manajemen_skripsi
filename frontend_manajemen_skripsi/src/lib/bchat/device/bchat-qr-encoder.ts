/**
 * Pure TypeScript QR Code (ISO/IEC 18004) Matrix Encoder untuk B-CHAT Pairing Payload.
 * Mendukung Byte mode, Versi 1-10 dengan Reed-Solomon ECC level L, tanpa dependensi eksternal.
 */

const QR_CAPACITY_BYTE_L = [0, 17, 32, 53, 78, 106, 134, 154, 192, 230, 271];
const QR_TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const QR_ECC_CODEWORDS_L = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const QR_NUM_BLOCKS_L = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];

const ALIGNMENT_POSITIONS: number[][] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// GF(256) log/exp tables dengan primitif 0x11d (QR standard)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let gen = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(gen.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], factor);
    }
    gen = next;
  }
  return gen;
}

function computeRsEcc(data: Uint8Array, eccLen: number): Uint8Array {
  const gen = buildRsGenerator(eccLen);
  const res = new Uint8Array(eccLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    for (let j = 0; j < eccLen - 1; j++) {
      res[j] = res[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    res[eccLen - 1] = gfMul(gen[eccLen], factor);
  }
  return res;
}

export interface QrMatrixResult {
  version: number;
  size: number;
  modules: boolean[][];
}

function encodeDataBits(bytes: Uint8Array, version: number): Uint8Array {
  const totalDataCodewords =
    QR_TOTAL_CODEWORDS[version] - QR_ECC_CODEWORDS_L[version] * QR_NUM_BLOCKS_L[version];
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  // Mode indicator 0100 (Byte), count length 8 bits (V1..V9) or 16 bits (V10)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }

  const maxBits = totalDataCodewords * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(totalDataCodewords);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i + b];
    }
    codewords[i >> 3] = byte;
  }

  let padIdx = 0;
  for (let idx = bits.length >> 3; idx < totalDataCodewords; idx++) {
    codewords[idx] = padIdx % 2 === 0 ? 0xec : 0x11;
    padIdx++;
  }
  return codewords;
}

function interleaveBlocks(data: Uint8Array, version: number): Uint8Array {
  const numBlocks = QR_NUM_BLOCKS_L[version];
  const eccPerBlock = QR_ECC_CODEWORDS_L[version];
  const shortLen = Math.floor(data.length / numBlocks);
  const longBlocks = data.length % numBlocks;
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];

  let offset = 0;
  for (let b = 0; b < numBlocks; b++) {
    const len = shortLen + (b >= numBlocks - longBlocks ? 1 : 0);
    const slice = data.subarray(offset, offset + len);
    dataBlocks.push(slice);
    eccBlocks.push(computeRsEcc(slice, eccPerBlock));
    offset += len;
  }

  const out: number[] = [];
  const maxDataLen = shortLen + (longBlocks > 0 ? 1 : 0);
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < eccPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      out.push(eccBlocks[b][i]);
    }
  }
  return new Uint8Array(out);
}

function computeFormatBits(mask: number): number {
  // ECC level L = 01 (bits: 01xxx)
  const data = (0b01 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function placeFinder(grid: (boolean | null)[][], r0: number, c0: number): void {
  const size = grid.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isDark =
        inOuter &&
        (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      grid[r][c] = isDark;
    }
  }
}

function placeAlignment(grid: (boolean | null)[][], centerR: number, centerC: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      if (grid[centerR + dr][centerC + dc] !== null) return;
    }
  }
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      grid[centerR + dr][centerC + dc] =
        Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
    }
  }
}

export function encodeQrMatrix(text: string): QrMatrixResult {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 10 && bytes.length > QR_CAPACITY_BYTE_L[version]) {
    version++;
  }
  if (version > 10) {
    throw new Error(`Payload QR terlalu panjang (${bytes.length} bytes > maks 271 bytes).`);
  }

  const size = 17 + version * 4;
  const functionGrid: (boolean | null)[][] = Array.from({ length: size }, () =>
    Array<boolean | null>(size).fill(null)
  );

  // Finder patterns
  placeFinder(functionGrid, 0, 0);
  placeFinder(functionGrid, 0, size - 7);
  placeFinder(functionGrid, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    if (functionGrid[6][i] === null) functionGrid[6][i] = dark;
    if (functionGrid[i][6] === null) functionGrid[i][6] = dark;
  }

  // Alignment patterns
  const alignCoords = ALIGNMENT_POSITIONS[version];
  for (const r of alignCoords) {
    for (const c of alignCoords) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) {
        continue;
      }
      placeAlignment(functionGrid, r, c);
    }
  }

  // Dark module & reserve format info areas
  functionGrid[size - 8][8] = true;
  for (let i = 0; i < 9; i++) {
    if (functionGrid[8][i] === null) functionGrid[8][i] = false;
    if (functionGrid[i][8] === null) functionGrid[i][8] = false;
  }
  for (let i = size - 8; i < size; i++) {
    if (functionGrid[8][i] === null) functionGrid[8][i] = false;
    if (functionGrid[i][8] === null) functionGrid[i][8] = false;
  }

  // Reserve version info if version >= 7
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        functionGrid[i][size - 11 + j] = false;
        functionGrid[size - 11 + j][i] = false;
      }
    }
  }

  const dataCodewords = encodeDataBits(bytes, version);
  const allCodewords = interleaveBlocks(dataCodewords, version);

  // Use mask 0 ((r + c) % 2 === 0) for fast deterministic matrix
  const mask = 0;
  const matrix: boolean[][] = functionGrid.map((row) => row.map((cell) => cell === true));

  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  let upward = true;

  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (functionGrid[r][c] !== null) continue;
        let bit = false;
        if (bitIdx < totalBits) {
          bit = ((allCodewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        const invert = (r + c) % 2 === 0;
        matrix[r][c] = invert ? !bit : bit;
      }
    }
    upward = !upward;
  }

  // Write Format Information (ECC L, mask 0)
  const format = computeFormatBits(mask);
  for (let i = 0; i <= 5; i++) matrix[8][i] = ((format >> i) & 1) === 1;
  matrix[8][7] = ((format >> 6) & 1) === 1;
  matrix[8][8] = ((format >> 7) & 1) === 1;
  matrix[7][8] = ((format >> 8) & 1) === 1;
  for (let i = 9; i < 15; i++) matrix[14 - i][8] = ((format >> i) & 1) === 1;

  for (let i = 0; i < 8; i++) matrix[size - 1 - i][8] = ((format >> i) & 1) === 1;
  for (let i = 8; i < 15; i++) matrix[8][size - 15 + i] = ((format >> i) & 1) === 1;

  // Write Version Information if version >= 7
  if (version >= 7) {
    let rem = version << 12;
    for (let i = 17; i >= 12; i--) {
      if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    const verBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((verBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      matrix[a][b] = bit;
      matrix[b][a] = bit;
    }
  }

  return { version, size, modules: matrix };
}

