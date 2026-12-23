import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeAttachmentFilename,
  validateBchatAttachmentBinary,
} from './bchat-file-validator';

test('validateBchatAttachmentBinary accepts structurally valid PDF and DOCX', () => {
  const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF');
  const pdfRes = validateBchatAttachmentBinary(pdfBytes, 'Bab_1_Revisi.pdf', 'application/pdf');
  assert.equal(pdfRes.valid, true);
  assert.equal(pdfRes.detectedType, 'pdf');

  const docxBytes = new Uint8Array([
    0x50, 0x4b, 0x03, 0x04,
    ...Array.from(new TextEncoder().encode('[Content_Types].xml word/document.xml PK')),
  ]);
  const docxRes = validateBchatAttachmentBinary(
    docxBytes,
    'naskah.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );
  assert.equal(docxRes.valid, true);
  assert.equal(docxRes.detectedType, 'docx');
});

test('validateBchatAttachmentBinary rejects macro documents, hidden VBA, and spoofed extensions', () => {
  const validZipLookalike = new Uint8Array([
    0x50, 0x4b, 0x03, 0x04,
    ...Array.from(new TextEncoder().encode('[Content_Types].xml word/document.xml')),
  ]);

  assert.equal(validateBchatAttachmentBinary(validZipLookalike, 'virus.docm').valid, false);
  assert.equal(validateBchatAttachmentBinary(validZipLookalike, 'fake.pdf', 'application/pdf').valid, false);

  const vbaDocx = new Uint8Array([
    0x50, 0x4b, 0x03, 0x04,
    ...Array.from(new TextEncoder().encode('[Content_Types].xml word/document.xml word/vbaProject.bin')),
  ]);
  assert.equal(validateBchatAttachmentBinary(vbaDocx, 'disguised.docx').valid, false);

  assert.equal(sanitizeAttachmentFilename('../../etc/passwd<script>.pdf'), 'passwd_script_.pdf');
});
