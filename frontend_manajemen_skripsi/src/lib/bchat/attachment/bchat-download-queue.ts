/**
 * Antrean Pengunduhan Sekuensial Lampiran E2EE ("Unduh Semua") (B-CHAT-01 §8.6).
 */

export interface SequentialDownloadItem<T> {
  id: string;
  label: string;
  payload: T;
}

export interface SequentialDownloadReport {
  completedIds: string[];
  failedItems: Array<{ id: string; label: string; error: string }>;
  cancelled: boolean;
}

export async function runSequentialDownloadQueue<T>(
  items: SequentialDownloadItem<T>[],
  worker: (item: SequentialDownloadItem<T>, index: number, total: number) => Promise<void>,
  options?: {
    signal?: AbortSignal;
    onItemProgress?: (index: number, total: number, current: SequentialDownloadItem<T>) => void;
  }
): Promise<SequentialDownloadReport> {
  const completedIds: string[] = [];
  const failedItems: Array<{ id: string; label: string; error: string }> = [];

  for (let i = 0; i < items.length; i++) {
    if (options?.signal?.aborted) {
      return { completedIds, failedItems, cancelled: true };
    }
    const item = items[i];
    options?.onItemProgress?.(i, items.length, item);
    try {
      await worker(item, i, items.length);
      completedIds.push(item.id);
    } catch (err) {
      failedItems.push({
        id: item.id,
        label: item.label,
        error: err instanceof Error ? err.message : 'Gagal mengunduh berkas.',
      });
    }
  }

  return { completedIds, failedItems, cancelled: false };
}

