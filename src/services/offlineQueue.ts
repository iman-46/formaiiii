import { platformStorage } from '../platform/storage';
import type {
  ActionTask,
  DeadlineEvent,
  RequirementItem,
  UserPreferences,
} from '../types';

export type OfflineMutationType =
  | 'toggle_task'
  | 'save_task'
  | 'delete_task'
  | 'save_requirement'
  | 'mark_deadline_added'
  | 'save_preferences';

export type OfflineMutationStatus = 'pending' | 'failed';

export type OfflineMutationPayload =
  | {
      type: 'toggle_task';
      docId: string;
      taskId: string;
      completed: boolean;
    }
  | {
      type: 'save_task';
      task: ActionTask;
    }
  | {
      type: 'delete_task';
      docId: string;
      taskId: string;
    }
  | {
      type: 'save_requirement';
      item: RequirementItem;
    }
  | {
      type: 'mark_deadline_added';
      item: DeadlineEvent;
    }
  | {
      type: 'save_preferences';
      preferences: Omit<UserPreferences, 'updatedAt'>;
    };

export interface QueuedMutation {
  id: string;
  userId: string;
  label: string;
  payload: OfflineMutationPayload;
  status: OfflineMutationStatus;
  attempts: number;
  createdAt: string;
  lastError?: string;
}

const QUEUE_KEY_PREFIX = 'formwise_offline_queue_v1_';
const MAX_ATTEMPTS = 3;

function getQueueKey(userId: string): string {
  return `${QUEUE_KEY_PREFIX}${userId}`;
}

export function loadOfflineQueue(userId: string): QueuedMutation[] {
  if (!userId || userId === 'guest') return [];
  const raw = platformStorage.getItem(getQueueKey(userId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedMutation[]) : [];
  } catch {
    return [];
  }
}

export function persistOfflineQueue(userId: string, items: QueuedMutation[]): void {
  if (!userId || userId === 'guest') return;
  if (items.length === 0) {
    platformStorage.removeItem(getQueueKey(userId));
    return;
  }
  platformStorage.setItem(getQueueKey(userId), JSON.stringify(items));
}

function getDedupeKey(payload: OfflineMutationPayload): string {
  switch (payload.type) {
    case 'toggle_task':
      return `task_toggle:${payload.docId}:${payload.taskId}`;
    case 'save_task':
      return `task_save:${payload.task.docId}:${payload.task.id}`;
    case 'delete_task':
      return `task_delete:${payload.docId}:${payload.taskId}`;
    case 'save_requirement':
      return `req_save:${payload.item.docId}:${payload.item.id}`;
    case 'mark_deadline_added':
      return `deadline_save:${payload.item.docId}:${payload.item.id}`;
    case 'save_preferences':
      return `prefs_save:${payload.preferences.userId}`;
  }
}

export function enqueueOfflineMutation(
  userId: string,
  label: string,
  payload: OfflineMutationPayload
): QueuedMutation[] {
  const existing = loadOfflineQueue(userId);
  const incomingKey = getDedupeKey(payload);
  const filtered = existing.filter((item) => getDedupeKey(item.payload) !== incomingKey);

  const nextItem: QueuedMutation = {
    id: `oq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    userId,
    label,
    payload,
    status: 'pending',
    attempts: 0,
    createdAt: new Date().toISOString(),
  };

  const nextQueue = [...filtered, nextItem];
  persistOfflineQueue(userId, nextQueue);
  return nextQueue;
}

export function removeOfflineMutation(userId: string, mutationId: string): QueuedMutation[] {
  const next = loadOfflineQueue(userId).filter((item) => item.id !== mutationId);
  persistOfflineQueue(userId, next);
  return next;
}

export function markFailedAsPending(userId: string): QueuedMutation[] {
  const next = loadOfflineQueue(userId).map((item) =>
    item.status === 'failed'
      ? { ...item, status: 'pending' as const, attempts: 0, lastError: undefined }
      : item
  );
  persistOfflineQueue(userId, next);
  return next;
}

export async function flushOfflineQueue(
  userId: string,
  executor: (payload: OfflineMutationPayload) => Promise<void>
): Promise<QueuedMutation[]> {
  const current = loadOfflineQueue(userId);
  if (current.length === 0) return [];

  const remaining: QueuedMutation[] = [];

  for (const item of current) {
    if (item.status === 'failed') {
      remaining.push(item);
      continue;
    }

    try {
      await executor(item.payload);
    } catch (err) {
      const nextAttempts = item.attempts + 1;
      const errorMsg = err instanceof Error ? err.message : 'Sync failed';
      remaining.push({
        ...item,
        attempts: nextAttempts,
        status: nextAttempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
        lastError: errorMsg,
      });
    }
  }

  persistOfflineQueue(userId, remaining);
  return remaining;
}

export function isLikelyOfflineOrNetworkError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes('offline') ||
    message.includes('network') ||
    message.includes('unavailable') ||
    message.includes('failed to fetch') ||
    message.includes('timeout')
  );
}
