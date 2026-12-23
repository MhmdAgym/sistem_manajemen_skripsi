/**
 * Generator PDF Riwayat Chat B-CHAT Sisi Klien (B-CHAT-01 §18, B-CHAT-05A Konflik 3).
 *
 * Invarian Keamanan:
 * - Seluruh rendering PDF berjalan 100% di peramban menggunakan pesan yang sudah didekripsi.
 * - Zero upload plaintext ke server.
 * - Menyertakan header institusi UNUHA, metadata bimbingan, watermark diagonal "DOKUMEN PRIVAT",
 *   penanda [Diedit], [Pesan ini telah dihapus], nama+ukuran lampiran saja (tanpa isi berkas),
 *   serta footer "Halaman X dari Y" dan dukungan AbortSignal pembatalan.
 */

import type { RenderedTimelineMessage } from '../message/bchat-message-payload';
import { parseAttachmentManifest } from '../attachment/bchat-attachment-manifest';

export interface ExportChatPdfParams {
  tahap: string;
  pembimbingKe?: number | null;
  dosenName: string;
  mahasiswaName: string;
  judulSkripsi: string;
  messages: RenderedTimelineMessage[];
  exportedAt?: Date;
  onProgress?: (percent: number, stageLabel: string) => void;
  signal?: AbortSignal;
}

export function buildExportPdfFilename(
  tahap: string,
  partnerName: string,
  exportedAt = new Date()
): string {
  const cleanTahap = tahap.trim().toLowerCase() === 'skripsi' ? 'Skripsi' : 'Proposal';
  const safePartner = partnerName
    .trim()
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 40) || 'Mitra';
  const y = exportedAt.getFullYear();
  const m = String(exportedAt.getMonth() + 1).padStart(2, '0');
  const d = String(exportedAt.getDate()).padStart(2, '0');
  return `Riwayat_Chat_${cleanTahap}_${safePartner}_${y}${m}${d}.pdf`;
}

function toPdfAsciiSafe(text: string): string {
  // Helvetica Type1 standar pada PDF menggunakan WinAnsi/ASCII aman
  return text
    .replace(/[\r\t]+/g, ' ')
    .replace(/[^\x20-\x7e]/g, (ch) => {
      const map: Record<string, string> = {
        '—': '-',
        '–': '-',
        '•': '*',
        '“': '"',
        '”': '"',
        '‘': "'",
        '’': "'",
        '→': '->',
        '↓': 'v',
      };
      return map[ch] ?? '?';
    });
}

function escapePdfLiteral(str: string): string {
  return toPdfAsciiSafe(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars: number): string[] {
  const safe = toPdfAsciiSafe(text);
  const paragraphs = safe.split('\n');
  const out: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      out.push('');
      continue;
    }
    const words = para.split(' ');
    let current = '';
    for (const word of words) {
      if (word.length > maxChars) {
        if (current) {
          out.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += maxChars) {
          out.push(word.slice(i, i + maxChars));
        }
        continue;
      }
      const next = current ? `${current} ${word}` : word;
      if (next.length > maxChars) {
        out.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) out.push(current);
  }
  return out;
}

interface PdfLine {
  text: string;
  bold?: boolean;
  muted?: boolean;
}

export async function generateChatHistoryPdfBytes(
  params: ExportChatPdfParams
): Promise<Uint8Array> {
  const exportedAt = params.exportedAt || new Date();
  const checkAbort = () => {
    if (params.signal?.aborted) {
      throw new DOMException('Ekspor PDF dibatalkan oleh pengguna.', 'AbortError');
    }
  };

  checkAbort();
  params.onProgress?.(10, 'Menyiapkan metadata bimbingan...');

  const cleanTahap = params.tahap.trim().toLowerCase() === 'skripsi' ? 'Skripsi' : 'Proposal';
  const exportedDateStr = exportedAt.toLocaleString('id-ID', {
    dateStyle: 'long',
    timeStyle: 'short',
  });

  const allLines: PdfLine[] = [
    { text: 'UNIVERSITAS NURUL HUDA (UNUHA)', bold: true },
    { text: `TRANSKRIP LOKAL RIWAYAT BIMBINGAN ${cleanTahap.toUpperCase()} B-CHAT E2EE`, bold: true },
    { text: `Judul Skripsi : ${params.judulSkripsi || '-'}`, muted: false },
    {
      text: `Dosen Pembimbing : ${params.dosenName}${params.pembimbingKe ? ` (Pembimbing ${params.pembimbingKe})` : ''}`,
    },
    { text: `Mahasiswa : ${params.mahasiswaName}` },
    { text: `Waktu Ekspor Lokal : ${exportedDateStr} | Jumlah Pesan : ${params.messages.length}`, muted: true },
    { text: '----------------------------------------------------------------------------------------', muted: true },
  ];

  let lastDateLabel = '';
  const totalMsgs = params.messages.length;

  for (let idx = 0; idx < totalMsgs; idx++) {
    if (idx % 100 === 0) {
      checkAbort();
      const pct = Math.min(75, 15 + Math.round((idx / Math.max(1, totalMsgs)) * 60));
      params.onProgress?.(pct, `Memformat pesan ${idx + 1} dari ${totalMsgs}...`);
      // Yield singkat agar UI tidak membeku saat ekspor ribuan pesan
      await Promise.resolve();
    }

    const msg = params.messages[idx];
    const tsIso = msg.created_at || msg.client_sent_at;
    const d = tsIso ? new Date(tsIso) : null;
    const dateLabel =
      d && !Number.isNaN(d.getTime())
        ? d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
        : 'Tanggal Tidak Diketahui';
    const timeLabel =
      d && !Number.isNaN(d.getTime())
        ? `${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`
        : '--.--';

    if (dateLabel !== lastDateLabel) {
      lastDateLabel = dateLabel;
      allLines.push({ text: '' });
      allLines.push({ text: `=== ${dateLabel} ===`, bold: true, muted: true });
    }

    const senderLabel = msg.is_self ? 'Anda' : msg.sender_id ? 'Mitra Bimbingan' : 'Pengguna';
    const editedSuffix = msg.isEdited ? ' [Diedit]' : '';

    if (msg.isDeleted) {
      allLines.push({ text: `[${timeLabel}] ${senderLabel}: [Pesan ini telah dihapus]`, muted: true });
      continue;
    }

    let bodyText = msg.displayPlaintext || '';
    const attachmentLines: string[] = [];
    if (msg.content_type === 2) {
      const manifest = parseAttachmentManifest(msg.displayPlaintext);
      if (manifest) {
        bodyText = manifest.text || '';
        for (const att of manifest.attachments) {
          const kb = Math.max(1, Math.round(att.fileSizeBytes / 1024));
          attachmentLines.push(`[Lampiran: ${att.fileName} (${kb} KB, ${att.mimeType})]`);
        }
      }
    }

    if (msg.replyTo) {
      allLines.push({ text: `[${timeLabel}] (Membalas: "${msg.replyTo.excerpt.slice(0, 70)}")`, muted: true });
    }

    const headerPrefix = `[${timeLabel}] ${senderLabel}${editedSuffix}: `;
    const wrapped = wrapLine(`${headerPrefix}${bodyText || (attachmentLines.length > 0 ? '(Lampiran Dokumen)' : '')}`, 86);
    for (let w = 0; w < wrapped.length; w++) {
      allLines.push({ text: wrapped[w], bold: w === 0 });
    }
    for (const attLine of attachmentLines) {
      for (const wrappedAtt of wrapLine(`  ${attLine}`, 84)) {
        allLines.push({ text: wrappedAtt, muted: true });
      }
    }
  }

  checkAbort();
  params.onProgress?.(85, 'Menyusun halaman PDF & watermark privasi...');

  const linesPerPage = 44;
  const pages: PdfLine[][] = [];
  for (let i = 0; i < allLines.length; i += linesPerPage) {
    pages.push(allLines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) {
    pages.push([{ text: 'Tidak ada riwayat pesan pada ruang ini.', muted: true }]);
  }

  // Bangun dokumen PDF 1.4 valid lengkap dengan XRef & Trailer
  const objects: string[] = [];
  const addObject = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogObjId = addObject(''); // 1 (placeholder)
  const pagesObjId = addObject(''); // 2 (placeholder)
  const fontRegularId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds: number[] = [];
  const totalPages = pages.length;

  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    checkAbort();
    const pageLines = pages[pIdx];
    const commands: string[] = [];

    // Diagonal light watermark "DOKUMEN PRIVAT - B-CHAT E2EE UNUHA"
    commands.push('q');
    commands.push('0.90 0.90 0.90 rg');
    commands.push('BT');
    commands.push(`/F2 30 Tf`);
    commands.push('0.7071 0.7071 -0.7071 0.7071 140 280 Tm');
    commands.push('(DOKUMEN PRIVAT - B-CHAT UNUHA) Tj');
    commands.push('ET');
    commands.push('Q');

    // Text lines
    let y = 785;
    for (const line of pageLines) {
      commands.push('BT');
      commands.push(line.muted ? '0.38 0.42 0.48 rg' : '0.08 0.11 0.16 rg');
      commands.push(`/${line.bold ? 'F2' : 'F1'} 9.5 Tf`);
      commands.push(`1 0 0 1 42 ${y} Tm`);
      commands.push(`(${escapePdfLiteral(line.text)}) Tj`);
      commands.push('ET');
      y -= 15.5;
    }

    // Footer "Diekspor lokal dari perangkat pengguna — Halaman X dari Y"
    commands.push('BT');
    commands.push('0.45 0.48 0.55 rg');
    commands.push('/F1 8.5 Tf');
    commands.push('1 0 0 1 42 28 Tm');
    commands.push(
      `(${escapePdfLiteral(`Diekspor lokal dari perangkat pengguna - Halaman ${pIdx + 1} dari ${totalPages}`)}) Tj`
    );
    commands.push('ET');

    const streamStr = commands.join('\n');
    const contentId = addObject(`<< /Length ${streamStr.length} >>\nstream\n${streamStr}\nendstream`);
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesObjId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogObjId - 1] = `<< /Type /Catalog /Pages ${pagesObjId} 0 R >>`;
  objects[pagesObjId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogObjId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  params.onProgress?.(100, 'PDF siap diunduh.');
  return new TextEncoder().encode(pdf);
}
