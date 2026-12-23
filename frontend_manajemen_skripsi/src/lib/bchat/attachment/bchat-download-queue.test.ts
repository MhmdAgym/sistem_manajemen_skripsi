import test from 'node:test';
import assert from 'node:assert/strict';
import { runSequentialDownloadQueue } from './bchat-download-queue';

test('runSequentialDownloadQueue downloads files strictly sequentially and collects failures safely', async () => {
  const order: string[] = [];
  const report = await runSequentialDownloadQueue(
    [
      { id: '1', label: 'A.pdf', payload: 1 },
      { id: '2', label: 'B.pdf', payload: 2 },
      { id: '3', label: 'C.docx', payload: 3 },
    ],
    async (item) => {
      order.push(`start:${item.id}`);
      await new Promise((r) => setTimeout(r, 5));
      if (item.id === '2') throw new Error('Integritas gagal');
      order.push(`done:${item.id}`);
    }
  );

  assert.deepEqual(order, ['start:1', 'done:1', 'start:2', 'start:3', 'done:3']);
  assert.deepEqual(report.completedIds, ['1', '3']);
  assert.equal(report.failedItems.length, 1);
  assert.equal(report.failedItems[0].id, '2');
  assert.equal(report.cancelled, false);
});

