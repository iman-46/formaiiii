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
  | {
      type: 'error';
      requestId: string;
      error: string;
      stack?: string;
      stage?: string;
      backend?: OfflineModelBackend;
      aborted?: boolean;
    };

export class LocalAiError extends Error {
  stage: string;
  backend: OfflineModelBackend;
  workerStack?: string;
  aborted: boolean;

  constructor(
    message: string,
    options: {
      stage?: string;
      backend?: OfflineModelBackend;
      workerStack?: string;
      aborted?: boolean;
    } = {}
  ) {
    super(message);
    this.name = options.aborted ? 'AbortError' : 'LocalAiError';
    this.stage = options.stage || 'unknown';
    this.backend = options.backend || 'none';
    this.workerStack = options.workerStack;
    this.aborted = Boolean(options.aborted);
  }
}

export function isLocalAiAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof LocalAiError && err.aborted) return true;
  return (err as { name?: string }).name === 'AbortError';
}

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
let runtimePreferredBackend: 'auto' | 'webgpu' | 'wasm' = 'auto';

const pendingRequests = new Map<
  string,
  {
    resolve: (msg: WorkerEventPayload) => void;
    reject: (err: Error) => void;
    onToken?: (accumulated: string) => void;
    cleanup?: () => void;
  }
>();

function terminateAndResetWorker(stage: string, errObj?: Error): void {
  const existing = workerInstance;
  workerInstance = null;

  if (existing) {
    try {
      existing.terminate();
    } catch (termErr) {
      console.error(`[FormWise LocalAI] Failed to terminate worker at stage="${stage}"`, termErr);
    }
  }

  const rejection =
    errObj ||
    new LocalAiError('Offline AI worker was reset.', {
      stage,
      backend: currentState.backend,
    });

  const entries = Array.from(pendingRequests.values());
  pendingRequests.clear();
  for (const pending of entries) {
    pending.cleanup?.();
    pending.reject(rejection);
  }

  emitState({
    loadedInMemory: false,
    generationProgressText: undefined,
  });
}

function getWorker(): Worker {
  if (typeof Worker === 'undefined') {
    throw new LocalAiError('Web Workers are not supported in this browser.', {
      stage: 'worker_init',
    });
  }
  if (!workerInstance) {
    const worker = new Worker(new URL('../workers/localAi.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerInstance = worker;

    worker.addEventListener('message', (event: MessageEvent<WorkerEventPayload>) => {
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
      pending.cleanup?.();

      if (msg.type === 'error') {
        const localErr = new LocalAiError(msg.error, {
          stage: msg.stage || 'worker_request',
          backend: msg.backend || currentState.backend,
          workerStack: msg.stack,
          aborted: msg.aborted,
        });
        if (!localErr.aborted) {
          console.error(
            `[FormWise LocalAI] Worker returned error at stage="${localErr.stage}" backend="${localErr.backend}": ${localErr.message}`,
            {
              stage: localErr.stage,
              backend: localErr.backend,
              workerStack: localErr.workerStack,
              stack: localErr.stack,
            }
          );
        }
        pending.reject(localErr);
      } else {
        pending.resolve(msg);
      }
    });

    worker.addEventListener('error', (err) => {
      const message = err.message || 'Offline AI worker encountered a fatal runtime error.';
      if (currentState.backend === 'webgpu') {
        runtimePreferredBackend = 'wasm';
      }
      const errorObj = new LocalAiError(message, {
        stage: 'worker_runtime_error',
        backend: currentState.backend,
        workerStack: `${err.filename || 'localAi.worker.ts'}:${err.lineno || 0}:${err.colno || 0}`,
      });
      console.error(
        `[FormWise LocalAI] Fatal worker error at stage="worker_runtime_error" backend="${currentState.backend}": ${message}`,
        {
          filename: err.filename,
          lineno: err.lineno,
          colno: err.colno,
          error: err.error,
          stack: err.error instanceof Error ? err.error.stack : errorObj.stack,
        }
      );
      terminateAndResetWorker('worker_runtime_error', errorObj);
    });

    worker.addEventListener('messageerror', () => {
      const errorObj = new LocalAiError('Failed to deserialize message from Offline AI worker.', {
        stage: 'worker_message_error',
        backend: currentState.backend,
      });
      console.error('[FormWise LocalAI] Worker messageerror', errorObj);
      terminateAndResetWorker('worker_message_error', errorObj);
    });
  }
  return workerInstance;
}

function sendWorkerRequest<T extends WorkerEventPayload>(
  payload: Record<string, unknown>,
  options?: {
    onToken?: (accumulated: string) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<T> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(
      new LocalAiError('Local AI request was cancelled.', {
        stage: String(payload.type || 'request'),
        backend: currentState.backend,
        aborted: true,
      })
    );
  }

  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const worker = getWorker();

  return new Promise<T>((resolve, reject) => {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (!pendingRequests.has(requestId)) return;
      pendingRequests.delete(requestId);
      cleanup();
      try {
        worker.postMessage({ type: 'abort', requestId });
      } catch {
        // Ignore postMessage failure if worker was already terminated
      }
      reject(
        new LocalAiError('Local AI request was cancelled.', {
          stage: `${String(payload.type || 'request')}:aborted`,
          backend: currentState.backend,
          aborted: true,
        })
      );
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (options?.timeoutMs && options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        if (!pendingRequests.has(requestId)) return;
        pendingRequests.delete(requestId);
        cleanup();
        reject(
          new LocalAiError(`Offline AI worker timed out during ${String(payload.type || 'request')}.`, {
            stage: `${String(payload.type || 'request')}:timeout`,
            backend: currentState.backend,
          })
        );
      }, options.timeoutMs);
    }

    pendingRequests.set(requestId, {
      resolve: resolve as (msg: WorkerEventPayload) => void,
      reject,
      onToken: options?.onToken,
      cleanup,
    });

    try {
      worker.postMessage({ ...payload, requestId });
    } catch (postErr) {
      pendingRequests.delete(requestId);
      cleanup();
      reject(
        new LocalAiError(
          postErr instanceof Error ? postErr.message : 'Unable to send request to Offline AI worker.',
          {
            stage: `${String(payload.type || 'request')}:post_message`,
            backend: currentState.backend,
          }
        )
      );
    }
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

    if (manifest?.backend === 'wasm') {
      runtimePreferredBackend = 'wasm';
    }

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

    if (preferredBackend === 'wasm' || loadRes.backend === 'wasm') {
      runtimePreferredBackend = 'wasm';
    } else if (preferredBackend === 'auto') {
      runtimePreferredBackend = 'auto';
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
      await sendWorkerRequest<Extract<WorkerEventPayload, { type: 'dispose_result' }>>(
        { type: 'dispose' },
        { timeoutMs: 5000 }
      );
    } catch (err) {
      console.error('[FormWise LocalAI] Safe worker unload fallback triggered:', err);
      terminateAndResetWorker(
        'unload_fallback',
        new LocalAiError('Offline AI memory was released.', {
          stage: 'unload',
          backend: currentState.backend,
          aborted: true,
        })
      );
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
  signal?: AbortSignal;
  stage?: string;
  skipReadyCheck?: boolean;
}): Promise<{ text: string; backend: 'webgpu' | 'wasm'; latencyMs: number }> {
  if (!params.skipReadyCheck) {
    await ensureOfflineModelVerifiedReady();
  }
  if (params.signal?.aborted) {
    throw new LocalAiError('Local AI request was cancelled.', {
      stage: params.stage || 'generate',
      backend: currentState.backend,
      aborted: true,
    });
  }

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
        preferredBackend: runtimePreferredBackend,
      },
      {
        onToken: (accumulated) => {
          params.onToken?.(accumulated);
        },
        signal: params.signal,
      }
    );

    if (res.backend === 'wasm' && currentState.backend === 'webgpu') {
      runtimePreferredBackend = 'wasm';
    }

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
    if (!isLocalAiAbortError(err)) {
      console.error(
        `[FormWise LocalAI] Completion failed at stage="${params.stage || 'chat_completion'}"`,
        err
      );
    }
    throw err;
  }
}

export async function runLocalSimplification(params: {
  documentText: string;
  level: SimplificationLevel;
  language: SupportedLanguage;
  onProgress?: (label: string) => void;
  signal?: AbortSignal;
}): Promise<{
  summary: string;
  clauses: SimplifiedClause[];
  backend: 'webgpu' | 'wasm';
  latencyMs: number;
  failedSections?: number[];
}> {
  const started = performance.now();
  await ensureOfflineModelVerifiedReady();

  const segments = splitTextForSimplification(params.documentText, 1400)
    .filter((s) => s.content.trim().length > 0)
    .slice(0, 5);
  if (segments.length === 0) {
    throw new LocalAiError('No readable text found in document to simplify.', {
      stage: 'simplify:split_sections',
      backend: currentState.backend,
    });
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
  const failedSections: number[] = [];
  let succeededCount = 0;
  let lastSectionError: unknown = null;
  let lastBackend: 'webgpu' | 'wasm' = currentState.backend === 'webgpu' ? 'webgpu' : 'wasm';

  const buildSectionMessages = (seg: { heading: string; content: string }) => [
    {
      role: 'system' as const,
      content:
        'You are FormWise Local AI. Rewrite the provided document passage clearly. ' +
        `${levelInstruction} ${langInstruction} ` +
        'Explain difficult terms, use bullet points for multi-part rules, preserve EVERY name, date, fee, amount, deadline, and legal condition verbatim, and NEVER invent missing facts. ' +
        'Reply ONLY with JSON: {"simplified":"...","whyItMatters":"...","actionToTake":"..."}',
    },
    {
      role: 'user' as const,
      content: `Section: ${seg.heading}\n\nPASSAGE:\n${seg.content}`,
    },
  ];

  for (let i = 0; i < segments.length; i++) {
    if (params.signal?.aborted) {
      throw new LocalAiError('Offline simplification was cancelled.', {
        stage: `simplify:section_${i + 1}_of_${segments.length}`,
        backend: lastBackend,
        aborted: true,
      });
    }

    const seg = segments[i];
    const sectionStage = `simplify:section_${i + 1}_of_${segments.length}`;
    const progressMsg = `Simplifying locally on device (section ${i + 1} of ${segments.length})...`;
    params.onProgress?.(progressMsg);

    let res: { text: string; backend: 'webgpu' | 'wasm'; latencyMs: number } | null = null;

    try {
      res = await runLocalChatCompletion({
        statusLabel: progressMsg,
        maxNewTokens: 420,
        temperature: 0.1,
        signal: params.signal,
        stage: sectionStage,
        skipReadyCheck: true,
        messages: buildSectionMessages(seg),
      });
    } catch (firstErr) {
      if (isLocalAiAbortError(firstErr)) {
        throw firstErr;
      }

      const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      console.error(
        `[FormWise LocalAI] Section ${i + 1}/${segments.length} failed on first attempt (${sectionStage}): ${firstMsg}`,
        {
          stage: sectionStage,
          sectionHeading: seg.heading,
          error: firstErr,
          stack: firstErr instanceof Error ? firstErr.stack : undefined,
        }
      );

      // Do not retry if the offline model cache itself is missing
      if (/offline mode:\s*remote fetch blocked|not downloaded yet/i.test(firstMsg)) {
        throw firstErr;
      }

      // Retry this section once without tearing down the loaded model for other sections
      try {
        const retryMsg = `Retrying section ${i + 1} of ${segments.length} locally on device...`;
        params.onProgress?.(retryMsg);
        res = await runLocalChatCompletion({
          statusLabel: retryMsg,
          maxNewTokens: 320,
          temperature: 0.1,
          signal: params.signal,
          stage: `${sectionStage}:retry`,
          skipReadyCheck: true,
          messages: buildSectionMessages(seg),
        });
      } catch (retryErr) {
        if (isLocalAiAbortError(retryErr)) {
          throw retryErr;
        }
        lastSectionError = retryErr;
        failedSections.push(i + 1);
        console.error(
          `[FormWise LocalAI] Section ${i + 1}/${segments.length} failed after retry (${sectionStage}:retry); continuing remaining sections without destroying local model.`,
          {
            stage: `${sectionStage}:retry`,
            sectionHeading: seg.heading,
            error: retryErr,
            stack: retryErr instanceof Error ? retryErr.stack : undefined,
          }
        );
        clauses.push({
          sectionReference: seg.heading,
          originalClause:
            seg.content.length > 360 ? `${seg.content.slice(0, 357).trim()}...` : seg.content,
          simplifiedExplanation:
            'This section could not be simplified locally on this attempt. Click Retry to process it again, or review the original wording alongside.',
          whyItMatters: 'Other sections completed normally while isolating this section error.',
          whatUserShouldDo:
            'Review the original clause on the left or click Retry to re-run local simplification.',
        });
        continue;
      }
    }

    if (!res) continue;
    succeededCount += 1;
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

  // If offline processing genuinely failed for every section, throw a clear actionable error
  if (succeededCount === 0) {
    const rootMsg =
      lastSectionError instanceof Error
        ? lastSectionError.message
        : 'Local on-device simplification failed for all document sections.';
    throw new LocalAiError(
      `Offline simplification failed (${rootMsg}). Please retry or verify your offline model in Settings.`,
      {
        stage: 'simplify:all_sections_failed',
        backend: lastBackend,
        workerStack: lastSectionError instanceof LocalAiError ? lastSectionError.workerStack : undefined,
      }
    );
  }

  let summary = '';
  try {
    if (clauses.length === 1) {
      params.onProgress?.('Writing plain-language summary locally...');
      const sumRes = await runLocalChatCompletion({
        statusLabel: 'Writing plain-language summary locally...',
        maxNewTokens: 200,
        temperature: 0.1,
        signal: params.signal,
        stage: 'simplify:summary_single',
        skipReadyCheck: true,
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
        .filter((_, idx) => !failedSections.includes(idx + 1))
        .map((c, idx) => `[${idx + 1}. ${c.sectionReference}]: ${c.simplifiedExplanation.slice(0, 340)}`)
        .join('\n');
      const sumRes = await runLocalChatCompletion({
        statusLabel: 'Combining simplified sections into summary...',
        maxNewTokens: 240,
        temperature: 0.1,
        signal: params.signal,
        stage: 'simplify:summary_combined',
        skipReadyCheck: true,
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
  } catch (sumErr) {
    if (isLocalAiAbortError(sumErr)) {
      throw sumErr;
    }
    console.error(
      '[FormWise LocalAI] Final summary step failed; preserving simplified section clauses.',
      sumErr
    );
    const firstValid = clauses.find((_, idx) => !failedSections.includes(idx + 1));
    summary = firstValid?.simplifiedExplanation || clauses[0]?.simplifiedExplanation || '';
  }

  return {
    summary: summary || clauses[0].simplifiedExplanation,
    clauses,
    backend: lastBackend,
    latencyMs: Math.round(performance.now() - started),
    failedSections: failedSections.length > 0 ? failedSections : undefined,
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
