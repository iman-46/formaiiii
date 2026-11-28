import type {
  ActionTask,
  AiActivityLog,
  ChatMessage,
  DeadlineEvent,
  DocumentChunk,
  DocumentComparison,
  RequirementItem,
  UserPreferences,
  WorkspaceDocument,
} from '../types';

const DB_NAME = 'formwise-local-workspace-v1';
const DB_VERSION = 1;

const STORES = {
  DOCUMENTS: 'documents',
  CHUNKS: 'chunks',
  SUBCOLLECTIONS: 'subcollections',
  LOGS: 'logs',
  COMPARISONS: 'comparisons',
  KV: 'kv',
} as const;

type SubcollectionName = 'tasks' | 'requirements' | 'deadlines' | 'chats';

export interface OfflineModelManifest {
  modelId: string;
  dtype: string;
  backend: 'webgpu' | 'wasm' | 'none';
  verified: boolean;
  downloadedAt: string;
  totalBytes: number;
  cachedFilesCount: number;
  requiredUrls: string[];
}

export interface HydratedWorkspaceData {
  documents: WorkspaceDocument[];
  allTasksByDoc: Record<string, ActionTask[]>;
  allRequirementsByDoc: Record<string, RequirementItem[]>;
  allDeadlinesByDoc: Record<string, DeadlineEvent[]>;
  chatsByDoc: Record<string, ChatMessage[]>;
  aiLogs: AiActivityLog[];
  comparisons: DocumentComparison[];
  preferences?: UserPreferences;
}

const memoryFallback = new Map<string, unknown>();

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORES.DOCUMENTS)) {
          const docStore = db.createObjectStore(STORES.DOCUMENTS, { keyPath: 'storageKey' });
          docStore.createIndex('ownerKey', 'ownerKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.CHUNKS)) {
          db.createObjectStore(STORES.CHUNKS, { keyPath: 'docId' });
        }
        if (!db.objectStoreNames.contains(STORES.SUBCOLLECTIONS)) {
          const subStore = db.createObjectStore(STORES.SUBCOLLECTIONS, { keyPath: 'storageKey' });
          subStore.createIndex('ownerKey', 'ownerKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.LOGS)) {
          db.createObjectStore(STORES.LOGS, { keyPath: 'ownerKey' });
        }
        if (!db.objectStoreNames.contains(STORES.COMPARISONS)) {
          db.createObjectStore(STORES.COMPARISONS, { keyPath: 'ownerKey' });
        }
        if (!db.objectStoreNames.contains(STORES.KV)) {
          db.createObjectStore(STORES.KV, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  const db = await openDatabase();
  if (!db) {
    memoryFallback.set(`${storeName}:${JSON.stringify(value).slice(0, 80)}`, value);
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      resolve();
    };
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDatabase();
  if (!db) {
    return memoryFallback.get(`${storeName}:${key}`) as T | undefined;
  }
  return new Promise<T | undefined>((resolve) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => {
      db.close();
      resolve(req.result as T | undefined);
    };
    req.onerror = () => {
      db.close();
      resolve(undefined);
    };
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDatabase();
  if (!db) {
    memoryFallback.delete(`${storeName}:${key}`);
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      resolve();
    };
  });
}

async function idbGetByOwner<T>(storeName: string, ownerKey: string): Promise<T[]> {
  const db = await openDatabase();
  if (!db) return [];
  return new Promise<T[]>((resolve) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const index = store.index('ownerKey');
    const req = index.getAll(ownerKey);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as T[]) || []);
    };
    req.onerror = () => {
      db.close();
      resolve([]);
    };
  });
}

export const localDocumentStore = {
  async saveDocument(ownerKey: string, doc: WorkspaceDocument): Promise<void> {
    await idbPut(STORES.DOCUMENTS, {
      storageKey: `${ownerKey}::${doc.id}`,
      ownerKey,
      docId: doc.id,
      updatedAtMs: Date.now(),
      doc,
    });
  },

  async deleteDocument(ownerKey: string, docId: string): Promise<void> {
    await idbDelete(STORES.DOCUMENTS, `${ownerKey}::${docId}`);
    await idbDelete(STORES.CHUNKS, docId);
    for (const sub of ['tasks', 'requirements', 'deadlines', 'chats'] as const) {
      await idbDelete(STORES.SUBCOLLECTIONS, `${ownerKey}::${docId}::${sub}`);
    }
  },

  async saveChunks(docId: string, chunks: DocumentChunk[]): Promise<void> {
    await idbPut(STORES.CHUNKS, { docId, chunks, updatedAtMs: Date.now() });
  },

  async getChunks(docId: string): Promise<DocumentChunk[]> {
    const record = await idbGet<{ docId: string; chunks: DocumentChunk[] }>(STORES.CHUNKS, docId);
    return record?.chunks ?? [];
  },

  async saveSubcollection<T>(
    ownerKey: string,
    docId: string,
    subcollection: SubcollectionName,
    items: T[]
  ): Promise<void> {
    await idbPut(STORES.SUBCOLLECTIONS, {
      storageKey: `${ownerKey}::${docId}::${subcollection}`,
      ownerKey,
      docId,
      subcollection,
      items,
    });
  },

  async saveLogs(ownerKey: string, logs: AiActivityLog[]): Promise<void> {
    await idbPut(STORES.LOGS, {
      ownerKey,
      items: logs.slice(0, 120),
    });
  },

  async saveComparisons(ownerKey: string, items: DocumentComparison[]): Promise<void> {
    await idbPut(STORES.COMPARISONS, {
      ownerKey,
      items: items.slice(0, 40),
    });
  },

  async savePreferences(ownerKey: string, prefs: UserPreferences): Promise<void> {
    await idbPut(STORES.KV, { key: `prefs::${ownerKey}`, value: prefs });
  },

  async getPreferences(ownerKey: string): Promise<UserPreferences | undefined> {
    const rec = await idbGet<{ key: string; value: UserPreferences }>(
      STORES.KV,
      `prefs::${ownerKey}`
    );
    return rec?.value;
  },

  async saveOfflineModelManifest(manifest: OfflineModelManifest | null): Promise<void> {
    if (!manifest) {
      await idbDelete(STORES.KV, 'offline_model_manifest');
      return;
    }
    await idbPut(STORES.KV, { key: 'offline_model_manifest', value: manifest });
  },

  async getOfflineModelManifest(): Promise<OfflineModelManifest | null> {
    const rec = await idbGet<{ key: string; value: OfflineModelManifest }>(
      STORES.KV,
      'offline_model_manifest'
    );
    return rec?.value ?? null;
  },

  async hydrateOwner(ownerKey: string): Promise<HydratedWorkspaceData> {
    const docRecords = await idbGetByOwner<{
      doc: WorkspaceDocument;
      updatedAtMs?: number;
    }>(STORES.DOCUMENTS, ownerKey);

    docRecords.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
    const documents = docRecords.map((r) => r.doc);

    const subRecords = await idbGetByOwner<{
      docId: string;
      subcollection: SubcollectionName;
      items: unknown[];
    }>(STORES.SUBCOLLECTIONS, ownerKey);

    const allTasksByDoc: Record<string, ActionTask[]> = {};
    const allRequirementsByDoc: Record<string, RequirementItem[]> = {};
    const allDeadlinesByDoc: Record<string, DeadlineEvent[]> = {};
    const chatsByDoc: Record<string, ChatMessage[]> = {};

    for (const rec of subRecords) {
      if (rec.subcollection === 'tasks') {
        allTasksByDoc[rec.docId] = rec.items as ActionTask[];
      } else if (rec.subcollection === 'requirements') {
        allRequirementsByDoc[rec.docId] = rec.items as RequirementItem[];
      } else if (rec.subcollection === 'deadlines') {
        allDeadlinesByDoc[rec.docId] = rec.items as DeadlineEvent[];
      } else if (rec.subcollection === 'chats') {
        chatsByDoc[rec.docId] = rec.items as ChatMessage[];
      }
    }

    const logRec = await idbGet<{ ownerKey: string; items: AiActivityLog[] }>(STORES.LOGS, ownerKey);
    const cmpRec = await idbGet<{ ownerKey: string; items: DocumentComparison[] }>(
      STORES.COMPARISONS,
      ownerKey
    );
    const preferences = await this.getPreferences(ownerKey);

    return {
      documents,
      allTasksByDoc,
      allRequirementsByDoc,
      allDeadlinesByDoc,
      chatsByDoc,
      aiLogs: logRec?.items ?? [],
      comparisons: cmpRec?.items ?? [],
      preferences,
    };
  },
};
