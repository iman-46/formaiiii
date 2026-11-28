import type {
  ActionTask,
  DeadlineCategory,
  DeadlineEvent,
  DocumentChunk,
  OfflineModelBackend,
  OfflineModelState,
  RequirementItem,
  SimplifiedClause,
  SimplificationLevel,
  StorageEstimateInfo,
  SupportedLanguage,
} from '../types';
import { parseJsonFromModelText } from '../utils/jsonParser';
import { localDocumentStore } from './localDocumentStore';
import {
  chunkDocumentText,
  retrieveRelevantChunks,
  splitTextForSimplification,
} from './localRagService';

export const OFFLINE_MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct';
export const OFFLINE_MODEL_DTYPE = 'q4';
export const ESTIMATED_MODEL_SIZE_BYTES = 540 * 1024 * 1024; // ~540 MB weights + tokenizer + ORT WASM
export const RECOMMENDED_FREE_BYTES = 700 * 1024 * 1024; // 700 MB recommended free quota

const TRANSFORMERS_CACHE_NAME = 'transformers-cache';
const ORT_CACHE_NAME = 'formwise-ort-runtime';

type WorkerEventPayload =
  | {
      type: 'probe_result';
      requestId: string;
      webGpuAvailable: boolean;
      wasmSupported: boolean;
      loadedInMemory: boolean;
      backend: OfflineModelBackend;
      verified: boolean;
      cachedFilesCount: number;
      totalBytes: number;
      requiredUrls: string[];
    }
  | {
      type: 'download_progress';
      requestId: string;
      file?: string;
      downloadedBytes: number;
      totalBytes: number;
      progress: number;
    }
  | {
      type: 'status_note';
      requestId: string;
      note: string;
    }
  | {
      type: 'load_result';
      requestId: string;
      backend: 'webgpu' | 'wasm';
      loadedInMemory: boolean;
      verified: boolean;
      cachedFilesCount: number;
      totalBytes: number;
      requiredUrls: string[];
    }
  | {
      type: 'token';
      requestId: string;
      textDelta: string;
      accumulatedText: string;
    }
  | {
      type: 'generate_result';
      requestId: string;
      text: string;
      backend: 'webgpu' | 'wasm';
      latencyMs: number;
    }
  | { type: 'dispose_result'; requestId: string }
  | { type: 'error'; requestId: string; error: string };

const DEFAULT_STORAGE: StorageEstimateInfo = {
  supported: false,
  usageBytes: 0,
  quotaBytes: 0,
  availableBytes: 0,
  sufficientForModel: true,
  requiredBytes: RECOMMENDED_FREE_BYTES,
};

let currentState: OfflineModelState = {
  modelId: OFFLINE_MODEL_ID,
  dtype: OFFLINE_MODEL_DTYPE,
  status: 'not_downloaded',
  backend: 'none',
  webGpuAvailable: false,
  wasmSupported: typeof WebAssembly === 'object',
  loadedInMemory: false,
  verified: false,
  downloadProgress: 0,
  downloadedBytes: 0,
  totalBytes: ESTIMATED_MODEL_SIZE_BYTES,
  cachedFilesCount: 0,
  storage: DEFAULT_STORAGE,
};

const listeners = new Set<(state: OfflineModelState) => void>();

function emitState(patch: Partial<OfflineModelState>): OfflineModelState {
  currentState = { ...currentState, ...patch };
  for (const cb of listeners) {
    cb(currentState);
  }
  return currentState;
}

export function getOfflineModelState(): OfflineModelState {
  return currentState;
}

export function subscribeOfflineModelState(
  cb: (state: OfflineModelState) => void
): () => void {
  listeners.add(cb);
  cb(currentState);
  return () => listeners.delete(cb);
}

let workerInstance: Worker | null = null;
const pendingRequests = new Map<
  string,
  {
    resolve: (msg: WorkerEventPayload) => void;
    reject: (err: Error) => void;
    onToken?: (accumulated: string) => void;
  }
>();

function getWorker(): Worker {
  if (typeof Worker === 'undefined') {
    throw new Error('Web Workers are not supported in this browser.');
  }
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../workers/localAi.worker.ts', import.meta.url), {
      type: 'module',
    });

    workerInstance.addEventListener('message', (event: MessageEvent<WorkerEventPayload>) => {
      const msg = event.data;
      if (!msg || !('requestId' in msg)) return;

      if (msg.type === 'download_progress') {
        emitState({
          status: 'downloading',
          downloadProgress: msg.progress,
          downloadedBytes: msg.downloadedBytes,
          totalBytes: msg.totalBytes > 0 ? msg.totalBytes : ESTIMATED_MODEL_SIZE_BYTES,
          currentFile: msg.file,
        });
        return;
      }

      if (msg.type === 'status_note') {
        emitState({ generationProgressText: msg.note });
        return;
      }

      if (msg.type === 'token') {
        const pending = pendingRequests.get(msg.requestId);
        pending?.onToken?.(msg.accumulatedText);
        return;
      }

      const pending = pendingRequests.get(msg.requestId);
      if (!pending) return;
      pendingRequests.delete(msg.requestId);

      if (msg.type === 'error') {
        pending.reject(new Error(msg.error));
      } else {
        pending.resolve(msg);
      }
    });

    workerInstance.addEventListener('error', (err) => {
      const errorObj = new Error(err.message || 'Offline AI worker crashed.');
      for (const [, pending] of pendingRequests) {
        pending.reject(errorObj);
      }
      pendingRequests.clear();
    });
  }
  return workerInstance;
}

function sendWorkerRequest<T extends WorkerEventPayload>(
  payload: Record<string, unknown>,
  onToken?: (accumulated: string) => void
): Promise<T> {
  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const worker = getWorker();
  return new Promise<T>((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: resolve as (msg: WorkerEventPayload) => void,
      reject,
      onToken,
    });
    worker.postMessage({ ...payload, requestId });
  });
}

export async function estimateBrowserStorage(): Promise<StorageEstimateInfo> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return DEFAULT_STORAGE;
  }
  try {
    const est = await navigator.storage.estimate();
    const quota = est.quota ?? 0;
    const usage = est.usage ?? 0;
    const available = Math.max(0, quota - usage);
    return {
      supported: quota > 0,
      usageBytes: usage,
      quotaBytes: quota,
      availableBytes: available,
      sufficientForModel: quota === 0 ? true : available >= RECOMMENDED_FREE_BYTES,
      requiredBytes: RECOMMENDED_FREE_BYTES,
    };
  } catch {
    return DEFAULT_STORAGE;
  }
}

export async function refreshOfflineModelStatus(): Promise<OfflineModelState> {
  const storage = await estimateBrowserStorage();
  if (typeof Worker === 'undefined' || typeof caches === 'undefined') {
    return emitState({
      status: 'unsupported',
      wasmSupported: typeof WebAssembly === 'object',
      webGpuAvailable: false,
      verified: false,
      storage,
      errorMessage: 'Browser Cache Storage and Web Workers are required for offline AI.',
    });
  }

  try {
    const [probe, manifest] = await Promise.all([
      sendWorkerRequest<Extract<WorkerEventPayload, { type: 'probe_result' }>>({
        type: 'probe',
        modelId: OFFLINE_MODEL_ID,
      }),
      localDocumentStore.getOfflineModelManifest(),
    ]);

    const verified = Boolean(probe.verified && (!manifest || manifest.verified));
    const isDownloading = currentState.status === 'downloading';

    const resolvedBackend: OfflineModelBackend =
      probe.backend !== 'none'
        ? probe.backend
        : manifest?.backend && manifest.backend !== 'none'
          ? manifest.backend
          : probe.webGpuAvailable
            ? 'webgpu'
            : probe.wasmSupported
              ? 'wasm'
              : 'none';

    return emitState({
      status: isDownloading
        ? 'downloading'
        : verified
          ? 'ready'
          : !probe.wasmSupported && !probe.webGpuAvailable
            ? 'unsupported'
            : 'not_downloaded',
      webGpuAvailable: probe.webGpuAvailable,
      wasmSupported: probe.wasmSupported,
      loadedInMemory: probe.loadedInMemory,
      backend: resolvedBackend,
      verified,
      downloadProgress: verified ? 1 : isDownloading ? currentState.downloadProgress : 0,
      downloadedBytes: verified
        ? probe.totalBytes || manifest?.totalBytes || ESTIMATED_MODEL_SIZE_BYTES
        : isDownloading
          ? currentState.downloadedBytes
          : 0,
      totalBytes: verified
        ? probe.totalBytes || manifest?.totalBytes || ESTIMATED_MODEL_SIZE_BYTES
        : ESTIMATED_MODEL_SIZE_BYTES,
      cachedFilesCount: probe.cachedFilesCount,
      downloadedAt: verified ? manifest?.downloadedAt : undefined,
      storage,
      errorMessage: undefined,
    });
  } catch (err) {
    return emitState({
      status: 'error',
      storage,
      errorMessage: err instanceof Error ? err.message : 'Unable to inspect offline AI model status.',
    });
  }
}

export async function downloadAndVerifyOfflineModel(
  preferredBackend: 'auto' | 'webgpu' | 'wasm' = 'auto'
): Promise<OfflineModelState> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error(
      'You are offline. Connect to the internet to download the Offline AI model (Qwen2.5-0.5B).'
    );
  }

  const storage = await estimateBrowserStorage();
  if (storage.supported && !storage.sufficientForModel && !currentState.verified) {
    const availMb = Math.round(storage.availableBytes / (1024 * 1024));
    const reqMb = Math.round(RECOMMENDED_FREE_BYTES / (1024 * 1024));
    throw new Error(
      `Insufficient browser storage for offline AI: ~${availMb} MB available, ~${reqMb} MB recommended. Free up site storage and try again.`
    );
  }

  emitState({
    status: 'downloading',
    downloadProgress: 0.01,
    downloadedBytes: 0,
    totalBytes: ESTIMATED_MODEL_SIZE_BYTES,
    errorMessage: undefined,
    storage,
    generationProgressText: 'Starting download from Hugging Face...',
  });

  try {
    const loadRes = await sendWorkerRequest<Extract<WorkerEventPayload, { type: 'load_result' }>>({
      type: 'load_or_download',
      modelId: OFFLINE_MODEL_ID,
      dtype: OFFLINE_MODEL_DTYPE,
      offlineOnly: false,
      preferredBackend,
    });

    emitState({
      status: 'verifying',
      downloadProgress: 0.99,
      generationProgressText: 'Verifying cached weights and tokenizer...',
    });

    if (!loadRes.verified) {
      throw new Error(
        'Download completed, but cached model verification failed. Please retry while online.'
      );
    }

    const downloadedAt = new Date().toISOString();
    await localDocumentStore.saveOfflineModelManifest({
      modelId: OFFLINE_MODEL_ID,
      dtype: OFFLINE_MODEL_DTYPE,
      backend: loadRes.backend,
      verified: true,
      downloadedAt,
      totalBytes: loadRes.totalBytes || ESTIMATED_MODEL_SIZE_BYTES,
      cachedFilesCount: loadRes.cachedFilesCount,
      requiredUrls: loadRes.requiredUrls,
    });

    const refreshedStorage = await estimateBrowserStorage();
    return emitState({
      status: 'ready',
      backend: loadRes.backend,
      loadedInMemory: true,
      verified: true,
      downloadProgress: 1,
      downloadedBytes: loadRes.totalBytes || ESTIMATED_MODEL_SIZE_BYTES,
      totalBytes: loadRes.totalBytes || ESTIMATED_MODEL_SIZE_BYTES,
      cachedFilesCount: loadRes.cachedFilesCount,
      downloadedAt,
      currentFile: undefined,
      generationProgressText: undefined,
      storage: refreshedStorage,
      errorMessage: undefined,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to download offline AI model.';
    return emitState({
      status: 'error',
      verified: false,
      downloadProgress: 0,
      currentFile: undefined,
      generationProgressText: undefined,
      errorMessage: message,
    });
  }
}

export async function unloadOfflineModelMemory(): Promise<void> {
  if (workerInstance) {
    try {
      await sendWorkerRequest<Extract<WorkerEventPayload, { type: 'dispose_result' }>>({
        type: 'dispose',
      });
    } catch {
      workerInstance.terminate();
      workerInstance = null;
    }
  }
  emitState({
    loadedInMemory: false,
    generationProgressText: undefined,
  });
}

export async function deleteOfflineModel(): Promise<OfflineModelState> {
  await unloadOfflineModelMemory();

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
      const keys = await cache.keys();
      await Promise.all(
        keys
          .filter((req) => req.url.includes(OFFLINE_MODEL_ID) || req.url.includes('/ort/'))
          .map((req) => cache.delete(req))
      );
      await caches.delete(ORT_CACHE_NAME);
    } catch {
      // Ignore partial cache cleanup failures
    }
  }

  await localDocumentStore.saveOfflineModelManifest(null);
  const storage = await estimateBrowserStorage();

  return emitState({
    status: 'not_downloaded',
    loadedInMemory: false,
    verified: false,
    downloadProgress: 0,
    downloadedBytes: 0,
    totalBytes: ESTIMATED_MODEL_SIZE_BYTES,
    cachedFilesCount: 0,
    downloadedAt: undefined,
    currentFile: undefined,
    generationProgressText: undefined,
    errorMessage: undefined,
    storage,
  });
}

export async function ensureOfflineModelVerifiedReady(): Promise<OfflineModelState> {
  const state = currentState.verified ? currentState : await refreshOfflineModelStatus();
  if (!state.verified || state.status === 'not_downloaded') {
    throw new Error(
      'Offline AI model is not downloaded yet. Connect to the internet and download Qwen2.5-0.5B in Settings → Offline AI Model Manager.'
    );
  }
  if (state.status === 'unsupported') {
    throw new Error(state.errorMessage || 'On-device Transformers.js inference is unsupported on this device.');
  }
  return state;
}

async function runLocalChatCompletion(params: {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxNewTokens?: number;
  temperature?: number;
  statusLabel?: string;
  onToken?: (accumulated: string) => void;
}): Promise<{ text: string; backend: 'webgpu' | 'wasm'; latencyMs: number }> {
  await ensureOfflineModelVerifiedReady();
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;

  emitState({
    generationProgressText: params.statusLabel || 'Generating locally on your device...',
  });

  try {
    const res = await sendWorkerRequest<
      Extract<WorkerEventPayload, { type: 'generate_result' }>
    >(
      {
        type: 'generate',
        modelId: OFFLINE_MODEL_ID,
        dtype: OFFLINE_MODEL_DTYPE,
        offlineOnly: isOffline || currentState.verified,
        messages: params.messages,
        maxNewTokens: params.maxNewTokens ?? 480,
        temperature: params.temperature ?? 0.15,
      },
      (accumulated) => {
        params.onToken?.(accumulated);
      }
    );

    emitState({
      backend: res.backend,
      loadedInMemory: true,
      generationProgressText: undefined,
    });

    return {
      text: res.text,
      backend: res.backend,
      latencyMs: res.latencyMs,
    };
  } catch (err) {
    emitState({ generationProgressText: undefined });
    throw err;
  }
}

export async function runLocalSimplification(params: {
  documentText: string;
  level: SimplificationLevel;
  language: SupportedLanguage;
  onProgress?: (label: string) => void;
}): Promise<{
  summary: string;
  clauses: SimplifiedClause[];
  backend: 'webgpu' | 'wasm';
  latencyMs: number;
}> {
  const started = performance.now();
  const segments = splitTextForSimplification(params.documentText, 1400).slice(0, 5);
  if (segments.length === 0) {
    throw new Error('No readable text found in document to simplify.');
  }

  const levelInstruction =
    params.level === 'very_simple'
      ? 'Use very simple words, short sentences, and bullet points.'
      : params.level === 'detailed'
        ? 'Be thorough, explaining every condition, term, and exception clearly with bullet points.'
        : 'Use clear, concise Simple English with bullet points for key obligations.';

  const langInstruction =
    params.language === 'Simple English'
      ? 'Write in Simple English.'
      : `Write explanations in ${params.language}, keeping official names, dates, numbers, and fees exact.`;

  const clauses: SimplifiedClause[] = [];
  let lastBackend: 'webgpu' | 'wasm' = currentState.backend === 'webgpu' ? 'webgpu' : 'wasm';

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const progressMsg = `Simplifying locally on device (section ${i + 1} of ${segments.length})...`;
    params.onProgress?.(progressMsg);

    const res = await runLocalChatCompletion({
      statusLabel: progressMsg,
      maxNewTokens: 420,
      temperature: 0.1,
      messages: [
        {
          role: 'system',
          content:
            'You are FormWise Local AI. Rewrite the provided document passage clearly. ' +
            `${levelInstruction} ${langInstruction} ` +
            'Explain difficult terms, use bullet points for multi-part rules, preserve EVERY name, date, fee, amount, deadline, and legal condition verbatim, and NEVER invent missing facts. ' +
            'Reply ONLY with JSON: {"simplified":"...","whyItMatters":"...","actionToTake":"..."}',
        },
        {
          role: 'user',
          content: `Section: ${seg.heading}\n\nPASSAGE:\n${seg.content}`,
        },
      ],
    });

    lastBackend = res.backend;
    const parsed = parseJsonFromModelText<{
      simplified?: string;
      whyItMatters?: string;
      actionToTake?: string;
    }>(res.text, {});

    const cleanFallback = res.text
      .replace(/```(?:json)?/gi, '')
      .replace(/```/g, '')
      .trim();

    clauses.push({
      sectionReference: seg.heading,
      originalClause:
        seg.content.length > 360 ? `${seg.content.slice(0, 357).trim()}...` : seg.content,
      simplifiedExplanation: parsed.simplified?.trim() || cleanFallback,
      whyItMatters:
        parsed.whyItMatters?.trim() ||
        'Preserves key rules, dates, and obligations from this section.',
      whatUserShouldDo:
        parsed.actionToTake?.trim() ||
        'Review exact dates, fees, and eligibility terms listed above.',
    });
  }

  let summary = '';
  if (clauses.length === 1) {
    params.onProgress?.('Writing plain-language summary locally...');
    const sumRes = await runLocalChatCompletion({
      statusLabel: 'Writing plain-language summary locally...',
      maxNewTokens: 200,
      temperature: 0.1,
      messages: [
        {
          role: 'system',
          content:
            `Summarize what this document is and what the reader must do in 2-4 factual sentences (${langInstruction}). Preserve exact dates, names, and numbers. Never invent facts.`,
        },
        {
          role: 'user',
          content: clauses[0].simplifiedExplanation,
        },
      ],
    });
    summary = sumRes.text.trim();
    lastBackend = sumRes.backend;
  } else {
    params.onProgress?.('Combining simplified sections into summary...');
    const combinedPoints = clauses
      .map((c, idx) => `[${idx + 1}. ${c.sectionReference}]: ${c.simplifiedExplanation.slice(0, 340)}`)
      .join('\n');
    const sumRes = await runLocalChatCompletion({
      statusLabel: 'Combining simplified sections into summary...',
      maxNewTokens: 240,
      temperature: 0.1,
      messages: [
        {
          role: 'system',
          content:
            `Combine these simplified section notes into one accurate 3-4 sentence overview (${langInstruction}). Keep all critical dates, fees, and conditions intact. Never invent missing details.`,
        },
        {
          role: 'user',
          content: combinedPoints,
        },
      ],
    });
    summary = sumRes.text.trim();
    lastBackend = sumRes.backend;
  }

  return {
    summary: summary || clauses[0].simplifiedExplanation,
    clauses,
    backend: lastBackend,
    latencyMs: Math.round(performance.now() - started),
  };
}

export async function runLocalDocumentQa(params: {
  docId: string;
  documentTitle: string;
  documentText: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  question: string;
  onToken?: (partial: string) => void;
}): Promise<{
  answer: string;
  citations: string[];
  uncertain: boolean;
  backend: 'webgpu' | 'wasm';
  latencyMs: number;
}> {
  let chunks: DocumentChunk[] = await localDocumentStore.getChunks(params.docId);
  if (chunks.length === 0) {
    chunks = chunkDocumentText(params.docId, params.documentText);
    if (chunks.length > 0) {
      await localDocumentStore.saveChunks(params.docId, chunks);
    }
  }

  const retrieved = retrieveRelevantChunks(chunks, params.question, 3);
  const passagesText = retrieved
    .map(
      (item, idx) =>
        `[Passage ${idx + 1} | ${item.citationLabel}]\n${item.chunk.text}`
    )
    .join('\n\n');

  const recentTurns = params.history
    .slice(-4)
    .map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content.slice(0, 420),
    }));

  const res = await runLocalChatCompletion({
    statusLabel: 'Answering locally via on-device RAG...',
    maxNewTokens: 380,
    temperature: 0.1,
    onToken: params.onToken,
    messages: [
      {
        role: 'system',
        content:
          `You are FormWise Local AI answering questions strictly from the provided passages of "${params.documentTitle}". ` +
          'Rules: (1) Use ONLY facts stated in the retrieved passages. (2) Preserve exact names, dates, numbers, and fees. ' +
          '(3) If the passages do not contain the answer, say clearly: "This document does not mention that detail." ' +
          '(4) Keep your answer concise and cite the Passage number or Page.',
      },
      ...recentTurns,
      {
        role: 'user',
        content: `RETRIEVED DOCUMENT PASSAGES:\n${passagesText || params.documentText.slice(0, 1800)}\n\nQUESTION: ${params.question}`,
      },
    ],
  });

  const answerText = res.text.trim();
  const uncertain =
    /does not (specify|mention|state|contain|include)|not (mentioned|stated|specified|found) in|cannot determine|no information/i.test(
      answerText
    ) || retrieved.every((r) => r.score <= 0);

  const citations = retrieved.map((r) => {
    const snippet = r.chunk.text.replace(/\s+/g, ' ').slice(0, 120).trim();
    return `${r.citationLabel}: "${snippet}..."`;
  });

  return {
    answer: answerText,
    citations,
    uncertain,
    backend: res.backend,
    latencyMs: res.latencyMs,
  };
}

export async function runLocalActionPlan(params: {
  userId: string;
  docId: string;
  documentText: string;
}): Promise<{ tasks: ActionTask[]; backend: 'webgpu' | 'wasm'; latencyMs: number }> {
  const excerpt = params.documentText.slice(0, 2600);
  const res = await runLocalChatCompletion({
    statusLabel: 'Extracting action plan locally...',
    maxNewTokens: 450,
    temperature: 0.1,
    messages: [
      {
        role: 'system',
        content:
          'Extract concrete action steps grounded ONLY in the document text. Do not invent steps. ' +
          'Return valid JSON: {"tasks":[{"title":"...","description":"...","priority":"high|medium|low","deadline":"date or empty","sourceReference":"section"}]}',
      },
      {
        role: 'user',
        content: excerpt,
      },
    ],
  });

  const parsed = parseJsonFromModelText<{
    tasks?: Array<{
      title?: string;
      description?: string;
      priority?: string;
      deadline?: string;
      sourceReference?: string;
    }>;
  }>(res.text, { tasks: [] });

  const now = Date.now();
  const tasks: ActionTask[] = (Array.isArray(parsed.tasks) ? parsed.tasks : [])
    .filter((t) => t && t.title)
    .slice(0, 15)
    .map((t, index) => ({
      id: `task_${now}_${index}`,
      userId: params.userId,
      docId: params.docId,
      title: String(t.title).slice(0, 240),
      description: String(t.description || '').slice(0, 1500),
      priority:
        t.priority === 'high' || t.priority === 'low' || t.priority === 'medium'
          ? t.priority
          : 'medium',
      completed: false,
      deadline: t.deadline ? String(t.deadline).slice(0, 64) : undefined,
      sourceReference: t.sourceReference ? String(t.sourceReference).slice(0, 300) : undefined,
      order: index + 1,
    }));

  return { tasks, backend: res.backend, latencyMs: res.latencyMs };
}

export async function runLocalDeadlines(params: {
  userId: string;
  docId: string;
  documentText: string;
}): Promise<{ deadlines: DeadlineEvent[]; backend: 'webgpu' | 'wasm'; latencyMs: number }> {
  const excerpt = params.documentText.slice(0, 2600);
  const res = await runLocalChatCompletion({
    statusLabel: 'Scanning deadlines locally...',
    maxNewTokens: 450,
    temperature: 0.1,
    messages: [
      {
        role: 'system',
        content:
          'Extract ONLY dates and deadlines explicitly written in the document. NEVER invent dates. ' +
          'Return valid JSON: {"deadlines":[{"title":"...","category":"application|verification|payment|exam|interview|event","dateText":"exact date text","isoDate":"YYYY-MM-DD or empty","needsVerification":true,"sourceQuote":"short quote"}]}',
      },
      {
        role: 'user',
        content: excerpt,
      },
    ],
  });

  const parsed = parseJsonFromModelText<{
    deadlines?: Array<{
      title?: string;
      category?: string;
      dateText?: string;
      isoDate?: string;
      needsVerification?: boolean;
      sourceQuote?: string;
    }>;
  }>(res.text, { deadlines: [] });

  const validCategories: DeadlineCategory[] = [
    'application',
    'verification',
    'payment',
    'exam',
    'interview',
    'event',
  ];

  const now = Date.now();
  const deadlines: DeadlineEvent[] = (Array.isArray(parsed.deadlines) ? parsed.deadlines : [])
    .filter((d) => d && d.title && d.dateText)
    .slice(0, 20)
    .map((d, index) => {
      const category = validCategories.includes(d.category as DeadlineCategory)
        ? (d.category as DeadlineCategory)
        : 'event';
      const iso = d.isoDate && /^\d{4}-\d{2}-\d{2}$/.test(d.isoDate) ? d.isoDate : undefined;
      return {
        id: `dl_${now}_${index}`,
        userId: params.userId,
        docId: params.docId,
        title: String(d.title).slice(0, 240),
        category,
        dateText: String(d.dateText).slice(0, 120),
        isoDate: iso,
        needsVerification: Boolean(d.needsVerification) || !iso,
        sourceQuote: d.sourceQuote ? String(d.sourceQuote).slice(0, 500) : undefined,
        addedToTasks: false,
      };
    });

  return { deadlines, backend: res.backend, latencyMs: res.latencyMs };
}

export async function runLocalRequirements(params: {
  userId: string;
  docId: string;
  documentText: string;
}): Promise<{ requirements: RequirementItem[]; backend: 'webgpu' | 'wasm'; latencyMs: number }> {
  const excerpt = params.documentText.slice(0, 2600);
  const res = await runLocalChatCompletion({
    statusLabel: 'Checking required documents locally...',
    maxNewTokens: 450,
    temperature: 0.1,
    messages: [
      {
        role: 'system',
        content:
          'List supporting documents, forms, IDs, or certificates mentioned in the text. Distinguish mandatory vs optional/conditional. ' +
          'Return valid JSON: {"requirements":[{"name":"...","mandatory":true,"sourceQuote":"...","notes":"..."}]}',
      },
      {
        role: 'user',
        content: excerpt,
      },
    ],
  });

  const parsed = parseJsonFromModelText<{
    requirements?: Array<{
      name?: string;
      mandatory?: boolean;
      sourceQuote?: string;
      notes?: string;
    }>;
  }>(res.text, { requirements: [] });

  const now = Date.now();
  const requirements: RequirementItem[] = (Array.isArray(parsed.requirements)
    ? parsed.requirements
    : []
  )
    .filter((r) => r && r.name)
    .slice(0, 25)
    .map((r, index) => ({
      id: `req_${now}_${index}`,
      userId: params.userId,
      docId: params.docId,
      name: String(r.name).slice(0, 240),
      mandatory: Boolean(r.mandatory),
      status: 'needs_verification',
      sourceQuote: r.sourceQuote ? String(r.sourceQuote).slice(0, 500) : undefined,
      notes: r.notes ? String(r.notes).slice(0, 800) : undefined,
    }));

  return { requirements, backend: res.backend, latencyMs: res.latencyMs };
}
