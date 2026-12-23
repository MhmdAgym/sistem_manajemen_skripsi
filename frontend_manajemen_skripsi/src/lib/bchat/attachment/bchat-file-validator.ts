/**
 * Validasi Format, Magic Bytes, dan Struktur Dasar Berkas Lampiran B-CHAT (B-CHAT-01 §8.8).
 *
 * Dijalankan fail-closed pada peramban:
 * 1. Sebelum enkripsi (pre-encrypt): memblokir berkas berpotensi makro (.docm/.dotm/vbaProject.bin)
 *    atau berkas korup/spoofing ekstensi sebelum diunggah.
 * 2. Setelah dekripsi (post-decrypt): memverifikasi integritas biner yang baru didekripsi
 *    sebelum ditawarkan untuk unduh atau pratinjau sandboxed PDF.
 */

export interface FileValidationResult {
  valid: boolean;
  detectedType: 'pdf' | 'docx' | 'unknown';
  sanitizedFileName: string;
  errorMessage?: string;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // PK\x03\x04
const BLOCKED_MACRO_EXTENSIONS = ['.docm', '.dotm', '.xlsm', '.xltm', '.pptm', '.potm', '.exe', '.js', '.bat', '.cmd', '.ps1', '.html', '.svg'];

export function sanitizeAttachmentFilename(rawName: string): string {
  const withoutPaths = rawName.split(/[\\/]/).pop() || 'lampiran';
  let sanitized = '';
  for (let i = 0; i < withoutPaths.length; i++) {
    const ch = withoutPaths[i];
    const code = withoutPaths.charCodeAt(i);
    if (code < 32 || code === 127 || '<>:"|?*'.includes(ch)) {
      sanitized += '_';
    } else {
      sanitized += ch;
    }
  }
  const cleaned = sanitized.trim().slice(0, 160);
  return cleaned || 'lampiran';
}

function startsWithMagic(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

function bytesContainAscii(bytes: Uint8Array, needle: string): boolean {
  const target = new TextEncoder().encode(needle);
  if (target.length === 0 || bytes.length < target.length) return false;
  outer: for (let i = 0; i <= bytes.length - target.length; i++) {
    for (let j = 0; j < target.length; j++) {
      if (bytes[i + j] !== target[j]) continue outer;
    }
    return true;
  }
  return false;
}

export function validateBchatAttachmentBinary(
  bytes: Uint8Array,
  fileName: string,
  mimeType?: string
): FileValidationResult {
  const safeName = sanitizeAttachmentFilename(fileName);
  const lowerName = safeName.toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase().trim();

  for (const blockedExt of BLOCKED_MACRO_EXTENSIONS) {
    if (lowerName.endsWith(blockedExt)) {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Format berkas dengan makro atau skrip aktif (.docm/.dotm/dll) dilarang.',
      };
    }
  }

  if (lowerMime.includes('macroenabled')) {
    return {
      valid: false,
      detectedType: 'unknown',
      sanitizedFileName: safeName,
      errorMessage: 'Tipe MIME dokumen ber-makro tidak diizinkan untuk keamanan.',
    };
  }

  if (bytes.length < 16) {
    return {
      valid: false,
      detectedType: 'unknown',
      sanitizedFileName: safeName,
      errorMessage: 'Berkas kosong atau terlalu kecil untuk struktur dokumen yang valid.',
    };
  }

  if (lowerName.endsWith('.pdf')) {
    if (lowerMime && lowerMime !== 'application/pdf') {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Ketidakcocokan ekstensi (.pdf) dan tipe MIME berkas.',
      };
    }

    if (!startsWithMagic(bytes, PDF_MAGIC)) {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Magic bytes PDF (%PDF-) tidak valid. Berkas mungkin rusak atau disamarkan.',
      };
    }

    // Cek penanda akhir/objek dasar PDF pada bagian isi/akhir berkas
    const tailSlice = bytes.subarray(Math.max(0, bytes.length - 4096));
    if (!bytesContainAscii(tailSlice, '%%EOF') && !bytesContainAscii(bytes, 'endobj')) {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Struktur dasar PDF tidak lengkap atau korup (%%EOF/obj tidak ditemukan).',
      };
    }

    return { valid: true, detectedType: 'pdf', sanitizedFileName: safeName };
  }

  if (lowerName.endsWith('.docx')) {
    const allowedDocxMimes = [
      '',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/octet-stream',
    ];
    if (lowerMime && !allowedDocxMimes.includes(lowerMime)) {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Ketidakcocokan ekstensi (.docx) dan tipe MIME berkas.',
      };
    }

    if (!startsWithMagic(bytes, ZIP_MAGIC)) {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Magic bytes container OOXML (.docx) tidak valid.',
      };
    }

    if (bytesContainAscii(bytes, 'word/vbaProject.bin') || bytesContainAscii(bytes, 'vbaData.xml')) {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Dokumen terdeteksi mengandung makro VBA tersembunyi dan ditolak.',
      };
    }

    if (!bytesContainAscii(bytes, 'word/document.xml') || !bytesContainAscii(bytes, '[Content_Types].xml')) {
      return {
        valid: false,
        detectedType: 'unknown',
        sanitizedFileName: safeName,
        errorMessage: 'Struktur internal DOCX tidak lengkap (word/document.xml tidak ditemukan).',
      };
    }

    return { valid: true, detectedType: 'docx', sanitizedFileName: safeName };
  }

  return {
    valid: false,
    detectedType: 'unknown',
    sanitizedFileName: safeName,
    errorMessage: 'Hanya dokumen .pdf dan .docx yang didukung.',
  };
}
