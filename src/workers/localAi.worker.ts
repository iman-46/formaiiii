/// <reference lib="webworker" />
import {
  env,
  pipeline,
  TextStreamer,
  InterruptableStoppingCriteria,
  type TextGenerationPipeline,
  type ProgressInfo,
  type Message,
  type DeviceType,
} from '@huggingface/transformers';

const DEFAULT_MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct';
const CACHE_NAME = 'transformers-cache';
const ORT_CACHE_NAME = 'formwise-ort-runtime';

let blockRemoteFetch = false;
const nativeFetch = globalThis.fetch.bind(globalThis);

type DisposablePipelineLike = TextGenerationPipeline & {
  model?: {
    sessions?: Record<string, { release?: () => Promise<void> } | undefined>;
    dispose?: () => Promise<void>;
  };
  tokenizer?: TextGenerationPipeline['tokenizer'];
  dispose?: () => Promise<void>;
};

interface NormalizedErrorInfo {
  message: string;
  stack?: string;
}

function normalizeError(err: unknown): NormalizedErrorInfo {
  if (err instanceof Error) {
    return {
      message: err.message || err.name || 'Unknown local AI error.',
      stack: err.stack,
    };
  }
  if (err && typeof err === 'object') {
    const obj = err as { message?: unknown; stack?: unknown };
    const message =
      typeof obj.message === 'string' && obj.message.trim().length > 0
        ? obj.message
        : String(err);
    const stack = typeof obj.stack === 'string' ? obj.stack : new Error(message).stack;
    return { message, stack };
  }
  const message = String(err || 'Unknown local AI error.');
  return { message, stack: new Error(message).stack };
}

function logWorkerError(
  stage: string,
  err: unknown,
  context: { modelId?: string; backend?: string; requestId?: string } = {}
): NormalizedErrorInfo {
  const info = normalizeError(err);
  console.error(
    `[FormWise LocalAI Worker] Error at stage="${stage}" backend="${context.backend ?? 'none'}" model="${context.modelId ?? DEFAULT_MODEL_ID}" requestId="${context.requestId ?? 'n/a'}": ${info.message}`,
    {
      stage,
      backend: context.backend ?? 'none',
      modelId: context.modelId ?? DEFAULT_MODEL_ID,
      requestId: context.requestId,
      stack: info.stack,
      rawError: err,
    }
  );
  return info;
}

function isOfflineCacheMissingError(message: string): boolean {
  return /offline mode:\s*remote fetch blocked/i.test(message);
}

function isWebGpuRuntimeCrash(message: string): boolean {
  return /reading\s+'destroy'|wgpu|webgpu|gpu-buffer|gpubuffer|device.*lost|createbuffer|out of memory|allocation failed|vk_|dawn/i.test(
    message
  );
}

function getOrtAssetUrls(): { mjs: string; wasm: string } {
  const baseUrl = import.meta.env.BASE_URL || '/';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const origin = self.location.origin;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua);
  const versionMatch = ua.match(/Version\/(\d+)/);
  const safariMajor = versionMatch ? Number(versionMatch[1]) : 99;
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const suffix = isSafari && safariMajor < 26 && !hasWebGpu ? '' : '.asyncify';

  return {
    mjs: `${origin}${normalizedBase}ort/ort-wasm-simd-threaded${suffix}.mjs`,
    wasm: `${origin}${normalizedBase}ort/ort-wasm-simd-threaded${suffix}.wasm`,
  };
}

function configureTransformersEnv() {
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.useBrowserCache = true;
  env.useWasmCache = true;
  env.cacheKey = CACHE_NAME;

  const ortUrls = getOrtAssetUrls();
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.wasmPaths = {
      mjs: ortUrls.mjs,
      wasm: ortUrls.wasm,
    };
    env.backends.onnx.wasm.proxy = false;
  }

  env.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : input.toString();

    const isSameOrigin = url.startsWith(self.location.origin) || url.startsWith('/');
    if (blockRemoteFetch && !isSameOrigin) {
      throw new Error(
        `Offline mode: remote fetch blocked for ${url}. Download the offline AI model while online first.`
      );
    }

    try {
      return await nativeFetch(input, init);
    } catch (fetchErr) {
      // When offline and fetching local same-origin ORT runtime assets without SW interception,
      // fall back to Cache Storage so WASM/MJS initialization stays completely offline-capable.
      if (isSameOrigin && typeof caches !== 'undefined') {
        try {
          const ortCache = await caches.open(ORT_CACHE_NAME);
          const cachedOrt = await ortCache.match(url);
          if (cachedOrt) return cachedOrt;

          const tfCache = await caches.open(CACHE_NAME);
          const cachedTf = await tfCache.match(url);
          if (cachedTf) return cachedTf;
        } catch {
          // Ignore secondary cache lookup errors and throw original fetch error
        }
      }
      throw fetchErr;
    }
  };
}

configureTransformersEnv();

let activeGenerator: TextGenerationPipeline | null = null;
let activeModelId: string | null = null;
let activeDtype: string | null = null;
let activeBackend: 'webgpu' | 'wasm' | 'none' = 'none';
let webGpuBlacklisted = false;

const disposedGenerators = new WeakSet<object>();
const abortedRequestIds = new Set<string>();
const activeAbortControllers = new Map<
  string,
  { criteria: InterruptableStoppingCriteria; aborted: boolean }
>();

// Serialize all model lifecycle & generation tasks so ONNX Runtime sessions and
// WebGPU/WASM buffers are never accessed or disposed concurrently.
let taskQueue: Promise<void> = Promise.resolve();

function enqueueTask(task: () => Promise<void>): Promise<void> {
  const next = taskQueue.then(task, task);
  taskQueue = next.catch(() => {
    // Keep queue alive even if an individual task rejects unexpectedly
  });
  return next;
}

function isPipelineInitialized(gen: unknown): gen is DisposablePipelineLike {
  if (!gen || (typeof gen !== 'object' && typeof gen !== 'function')) {
    return false;
  }
  const candidate = gen as DisposablePipelineLike;
  return typeof candidate === 'function' && Boolean(candidate.tokenizer) && Boolean(candidate.model);
}

/**
 * Safely and idempotently disposes a Transformers.js pipeline instance.
 * Never calls `.dispose()` / `.destroy()` on undefined, uninitialized, or already-disposed objects.
 */
async function safeDisposeGenerator(
  gen: unknown,
  stage: string,
  requestId?: string
): Promise<void> {
  if (!gen || (typeof gen !== 'object' && typeof gen !== 'function')) {
    return;
  }

  const target = gen as DisposablePipelineLike;
  const previousModelId = activeModelId ?? DEFAULT_MODEL_ID;
  const previousBackend = activeBackend;

  // Always detach active state BEFORE awaiting disposal so partial/failed cleanup
  // can never leave a broken reference cached in memory.
  if (activeGenerator === target) {
    activeGenerator = null;
    activeModelId = null;
    activeDtype = null;
    activeBackend = 'none';
  }

  if (disposedGenerators.has(target)) {
    return;
  }
  disposedGenerators.add(target);

  try {
    const model = target.model;
    const hasDisposeFn = typeof target.dispose === 'function';
    const hasInitializedModel =
      Boolean(model) &&
      typeof model?.dispose === 'function' &&
      (!model?.sessions ||
        Object.values(model.sessions).some(
          (session) => Boolean(session && typeof session.release === 'function')
        ));

    if (hasDisposeFn && hasInitializedModel) {
      await target.dispose!();
    }
  } catch (cleanupErr) {
    logWorkerError(`dispose:${stage}`, cleanupErr, {
      modelId: previousModelId,
      backend: previousBackend,
      requestId,
    });
  }
}

async function detectCapabilities(): Promise<{
  webGpuAvailable: boolean;
  wasmSupported: boolean;
}> {
  const wasmSupported = typeof WebAssembly === 'object';
  let webGpuAvailable = false;
  try {
    const gpu = (
      navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown | null> } }
    ).gpu;
    if (gpu && typeof gpu.requestAdapter === 'function') {
      const adapter = await gpu.requestAdapter();
      webGpuAvailable = Boolean(adapter);
    }
  } catch {
    webGpuAvailable = false;
  }
  return { webGpuAvailable, wasmSupported };
}

async function ensureOrtAssetsCached(): Promise<void> {
  if (typeof caches === 'undefined') return;
  const ortUrls = getOrtAssetUrls();
  const urls = [ortUrls.mjs, ortUrls.wasm];
  try {
    const ortCache = await caches.open(ORT_CACHE_NAME);
    const tfCache = await caches.open(CACHE_NAME);
    for (const url of urls) {
      const existingOrt = await ortCache.match(url);
      const existingTf = await tfCache.match(url);
      if (existingOrt && existingTf) continue;
      if (blockRemoteFetch) continue;
      const resp = await nativeFetch(url);
      if (resp.ok) {
        if (!existingOrt) await ortCache.put(url, resp.clone());
        if (!existingTf) await tfCache.put(url, resp.clone());
      }
    }
  } catch {
    // Non-fatal; ensureWasmLoaded will also fetch and cache wasm via env.useWasmCache
  }
}

async function inspectModelCache(modelId: string): Promise<{
  verified: boolean;
  cachedFilesCount: number;
  totalBytes: number;
  requiredUrls: string[];
}> {
  if (typeof caches === 'undefined') {
    return { verified: false, cachedFilesCount: 0, totalBytes: 0, requiredUrls: [] };
  }
  try {
    const cache = await caches.open(CACHE_NAME);
    const keys = await cache.keys();
    const modelKeys = keys.filter((req) => req.url.includes(modelId));
    let totalBytes = 0;
    let hasOnnxWeights = false;
    let hasTokenizerOrConfig = false;
    const urls: string[] = [];

    for (const req of modelKeys) {
      urls.push(req.url);
      if (/\.onnx(_data)?(\?|$)/i.test(req.url)) hasOnnxWeights = true;
      if (/(tokenizer\.json|config\.json)/i.test(req.url)) hasTokenizerOrConfig = true;
      const match = await cache.match(req);
      if (match) {
        const lenHeader = match.headers.get('content-length');
        if (lenHeader && /^\d+$/.test(lenHeader)) {
          totalBytes += parseInt(lenHeader, 10);
        } else {
          const buf = await match.clone().arrayBuffer();
          totalBytes += buf.byteLength;
        }
      }
    }

    return {
      verified: hasOnnxWeights && hasTokenizerOrConfig && modelKeys.length >= 2,
      cachedFilesCount: modelKeys.length,
      totalBytes,
      requiredUrls: urls,
    };
  } catch {
    return { verified: false, cachedFilesCount: 0, totalBytes: 0, requiredUrls: [] };
  }
}

async function loadPipeline(params: {
  requestId: string;
  modelId: string;
  dtype: string;
  offlineOnly: boolean;
  preferredBackend?: 'auto' | 'webgpu' | 'wasm';
}): Promise<{ backend: 'webgpu' | 'wasm' }> {
  const caps = await detectCapabilities();
  if (!caps.wasmSupported && !caps.webGpuAvailable) {
    throw new Error('This browser supports neither WebGPU nor WebAssembly.');
  }

  const candidateDevices: Array<'webgpu' | 'wasm'> =
    params.preferredBackend === 'wasm' || webGpuBlacklisted
      ? ['wasm']
      : caps.webGpuAvailable
        ? ['webgpu', 'wasm']
        : ['wasm'];

  // Reuse an already initialized, healthy pipeline whenever model, dtype, and backend match
  if (
    isPipelineInitialized(activeGenerator) &&
    activeModelId === params.modelId &&
    activeDtype === params.dtype &&
    activeBackend !== 'none' &&
    candidateDevices.includes(activeBackend)
  ) {
    return { backend: activeBackend };
  }

  blockRemoteFetch = params.offlineOnly;
  try {
    if (!params.offlineOnly) {
      await ensureOrtAssetsCached();
    }

    const fileMap = new Map<string, { loaded: number; total: number }>();
    let peakPercent = 0;

    const onProgress = (info: ProgressInfo) => {
      if (info.status === 'progress') {
        const total = Math.max(info.total || 0, info.loaded || 0);
        fileMap.set(info.file, { loaded: info.loaded || 0, total });
        let sumLoaded = 0;
        let sumTotal = 0;
        for (const entry of fileMap.values()) {
          sumLoaded += entry.loaded;
          sumTotal += entry.total;
        }
        const pct = sumTotal > 0 ? Math.min(0.99, sumLoaded / sumTotal) : peakPercent;
        peakPercent = Math.max(peakPercent, pct);
        self.postMessage({
          type: 'download_progress',
          requestId: params.requestId,
          file: info.file,
          downloadedBytes: sumLoaded,
          totalBytes: sumTotal,
          progress: peakPercent,
        });
      } else if (info.status === 'done' && 'file' in info) {
        const existing = fileMap.get(info.file);
        if (existing && existing.total > 0) {
          existing.loaded = existing.total;
        }
      }
    };

    let lastErr: unknown = null;
    for (const device of candidateDevices) {
      if (abortedRequestIds.has(params.requestId)) {
        const abortErr = new Error('Local AI initialization was cancelled.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      try {
        if (activeGenerator) {
          await safeDisposeGenerator(activeGenerator, `reload_${device}`, params.requestId);
        }

        const createPipeline = pipeline as unknown as (
          task: 'text-generation',
          model: string,
          options: Record<string, unknown>
        ) => Promise<TextGenerationPipeline>;

        const gen = await createPipeline('text-generation', params.modelId, {
          dtype: params.dtype,
          device: device as DeviceType,
          progress_callback: onProgress,
        });

        if (!isPipelineInitialized(gen)) {
          await safeDisposeGenerator(gen, `partial_init_${device}`, params.requestId);
          throw new Error(
            `Local model pipeline (${device.toUpperCase()}) initialized incompletely (missing tokenizer or model sessions).`
          );
        }

        if (abortedRequestIds.has(params.requestId)) {
          // Keep the newly loaded model reusable rather than destroying it on a single request abort
          activeGenerator = gen;
          activeModelId = params.modelId;
          activeDtype = params.dtype;
          activeBackend = device;
          const abortErr = new Error('Local AI request was cancelled.');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        activeGenerator = gen;
        activeModelId = params.modelId;
        activeDtype = params.dtype;
        activeBackend = device;
        return { backend: device };
      } catch (err) {
        lastErr = err;
        const info = logWorkerError(`load_pipeline:${device}`, err, {
          modelId: params.modelId,
          backend: device,
          requestId: params.requestId,
        });

        if (err instanceof Error && err.name === 'AbortError') {
          throw err;
        }

        // Ensure no partially-initialized generator remains attached after a failed load
        if (activeGenerator) {
          await safeDisposeGenerator(activeGenerator, `load_failed_${device}`, params.requestId);
        }

        if (
          device === 'webgpu' &&
          candidateDevices.includes('wasm') &&
          !isOfflineCacheMissingError(info.message)
        ) {
          webGpuBlacklisted = true;
          self.postMessage({
            type: 'status_note',
            requestId: params.requestId,
            note: 'WebGPU initialization failed on this device; switching automatically to WASM CPU fallback.',
          });
          continue;
        }
      }
    }

    throw lastErr instanceof Error
      ? lastErr
      : new Error(normalizeError(lastErr).message || 'Unable to initialize local Transformers.js model.');
  } finally {
    blockRemoteFetch = false;
  }
}

function extractGeneratedText(output: unknown): string {
  if (Array.isArray(output) && output.length > 0) {
    const first = output[0] as { generated_text?: unknown };
    if (typeof first?.generated_text === 'string') {
      return first.generated_text.trim();
    }
    if (Array.isArray(first?.generated_text)) {
      const msgs = first.generated_text as Array<{ role?: string; content?: string }>;
      const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant');
      if (lastAssistant?.content) return lastAssistant.content.trim();
    }
  }
  return '';
}

async function runGenerationAttempt(params: {
  requestId: string;
  generator: TextGenerationPipeline;
  messages: Message[];
  maxNewTokens: number;
  temperature: number;
}): Promise<{ text: string; aborted: boolean }> {
  const criteria = new InterruptableStoppingCriteria();
  const entry = { criteria, aborted: abortedRequestIds.has(params.requestId) };
  activeAbortControllers.set(params.requestId, entry);

  if (entry.aborted) {
    criteria.interrupt();
    activeAbortControllers.delete(params.requestId);
    return { text: '', aborted: true };
  }

  let streamed = '';
  const streamer = new TextStreamer(params.generator.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (chunk: string) => {
      if (entry.aborted) return;
      streamed += chunk;
      self.postMessage({
        type: 'token',
        requestId: params.requestId,
        textDelta: chunk,
        accumulatedText: streamed,
      });
    },
  });

  try {
    const result = await params.generator(params.messages, {
      max_new_tokens: params.maxNewTokens,
      do_sample: params.temperature > 0.05,
      temperature: params.temperature > 0.05 ? params.temperature : undefined,
      repetition_penalty: 1.08,
      streamer,
      stopping_criteria: [criteria],
    });

    if (entry.aborted) {
      return { text: '', aborted: true };
    }

    const text = extractGeneratedText(result) || streamed.trim();
    return { text, aborted: false };
  } finally {
    activeAbortControllers.delete(params.requestId);
  }
}

type WorkerIncoming =
  | { type: 'probe'; requestId: string; modelId?: string }
  | { type: 'abort'; requestId: string }
  | {
      type: 'load_or_download';
      requestId: string;
      modelId?: string;
      dtype?: string;
      offlineOnly?: boolean;
      preferredBackend?: 'auto' | 'webgpu' | 'wasm';
    }
  | {
      type: 'generate';
      requestId: string;
      modelId?: string;
      dtype?: string;
      offlineOnly: boolean;
      messages: Message[];
      maxNewTokens?: number;
      temperature?: number;
      preferredBackend?: 'auto' | 'webgpu' | 'wasm';
    }
  | { type: 'dispose'; requestId: string };

self.addEventListener('message', (event: MessageEvent<WorkerIncoming>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  // Handle abort immediately without waiting for the serialized inference queue
  if (msg.type === 'abort') {
    abortedRequestIds.add(msg.requestId);
    const active = activeAbortControllers.get(msg.requestId);
    if (active) {
      active.aborted = true;
      try {
        active.criteria.interrupt();
      } catch {
        // Ignore stopping criteria interruption errors
      }
    }
    return;
  }

  // Probe is read-only and does not mutate model sessions
  if (msg.type === 'probe') {
    const modelId = msg.modelId || DEFAULT_MODEL_ID;
    void (async () => {
      try {
        const caps = await detectCapabilities();
        const cacheInfo = await inspectModelCache(modelId);
        self.postMessage({
          type: 'probe_result',
          requestId: msg.requestId,
          webGpuAvailable: caps.webGpuAvailable && !webGpuBlacklisted,
          wasmSupported: caps.wasmSupported,
          loadedInMemory: isPipelineInitialized(activeGenerator),
          backend: activeBackend,
          ...cacheInfo,
        });
      } catch (err) {
        const info = logWorkerError('probe', err, {
          modelId,
          backend: activeBackend,
          requestId: msg.requestId,
        });
        self.postMessage({
          type: 'error',
          requestId: msg.requestId,
          error: info.message,
          stack: info.stack,
          stage: 'probe',
          backend: activeBackend,
        });
      }
    })();
    return;
  }

  void enqueueTask(async () => {
    const modelId = ('modelId' in msg && msg.modelId) || DEFAULT_MODEL_ID;
    let currentStage: string = msg.type;

    try {
      if (msg.type === 'load_or_download') {
        currentStage = 'load_or_download';
        const dtype = msg.dtype || 'q4';
        const { backend } = await loadPipeline({
          requestId: msg.requestId,
          modelId,
          dtype,
          offlineOnly: Boolean(msg.offlineOnly),
          preferredBackend: msg.preferredBackend,
        });
        const cacheInfo = await inspectModelCache(modelId);
        self.postMessage({
          type: 'load_result',
          requestId: msg.requestId,
          backend,
          loadedInMemory: isPipelineInitialized(activeGenerator),
          ...cacheInfo,
        });
        return;
      }

      if (msg.type === 'generate') {
        const started = performance.now();
        const dtype = msg.dtype || 'q4';
        const maxNewTokens = msg.maxNewTokens ?? 512;
        const temperature = msg.temperature ?? 0.15;

        if (abortedRequestIds.has(msg.requestId)) {
          abortedRequestIds.delete(msg.requestId);
          self.postMessage({
            type: 'error',
            requestId: msg.requestId,
            error: 'Local AI request was cancelled.',
            stage: 'generate:aborted_before_start',
            backend: activeBackend,
            aborted: true,
          });
          return;
        }

        currentStage = 'generate:load_pipeline';
        let { backend } = await loadPipeline({
          requestId: msg.requestId,
          modelId,
          dtype,
          offlineOnly: msg.offlineOnly,
          preferredBackend: msg.preferredBackend,
        });

        if (!isPipelineInitialized(activeGenerator)) {
          throw new Error('Local model pipeline is not initialized.');
        }

        currentStage = `generate:${backend}`;
        let attemptResult: { text: string; aborted: boolean };

        try {
          attemptResult = await runGenerationAttempt({
            requestId: msg.requestId,
            generator: activeGenerator,
            messages: msg.messages,
            maxNewTokens,
            temperature,
          });
        } catch (genErr) {
          const genInfo = logWorkerError(`generate:${backend}`, genErr, {
            modelId,
            backend,
            requestId: msg.requestId,
          });

          // If WebGPU threw a runtime / ORT buffer `.destroy()` error during inference,
          // safely tear down the failed WebGPU session, blacklist WebGPU for this session,
          // and automatically fall back to the local WASM CPU backend using the same offline cache.
          const isKnownWebGpuCrash = isWebGpuRuntimeCrash(genInfo.message);
          const shouldFallbackToWasm =
            backend === 'webgpu' &&
            !abortedRequestIds.has(msg.requestId) &&
            !isOfflineCacheMissingError(genInfo.message);

          if (!shouldFallbackToWasm) {
            throw genErr;
          }

          webGpuBlacklisted = true;
          currentStage = 'generate:webgpu_fallback_dispose';
          await safeDisposeGenerator(activeGenerator, 'webgpu_generate_crash', msg.requestId);

          self.postMessage({
            type: 'status_note',
            requestId: msg.requestId,
            note: isKnownWebGpuCrash
              ? 'WebGPU buffer error detected; switching automatically to local WASM CPU backend...'
              : 'WebGPU inference failed on this device; switching automatically to local WASM CPU backend...',
          });

          currentStage = 'generate:webgpu_fallback_load_wasm';
          const fallbackLoaded = await loadPipeline({
            requestId: msg.requestId,
            modelId,
            dtype,
            offlineOnly: msg.offlineOnly,
            preferredBackend: 'wasm',
          });
          backend = fallbackLoaded.backend;

          if (!isPipelineInitialized(activeGenerator)) {
            throw new Error('Local WASM fallback model failed to initialize.');
          }

          currentStage = `generate:${backend}_retry`;
          attemptResult = await runGenerationAttempt({
            requestId: msg.requestId,
            generator: activeGenerator,
            messages: msg.messages,
            maxNewTokens,
            temperature,
          });
        }

        abortedRequestIds.delete(msg.requestId);

        if (attemptResult.aborted) {
          self.postMessage({
            type: 'error',
            requestId: msg.requestId,
            error: 'Local AI generation was cancelled.',
            stage: `generate:${backend}:aborted`,
            backend,
            aborted: true,
          });
          return;
        }

        const latencyMs = Math.round(performance.now() - started);
        self.postMessage({
          type: 'generate_result',
          requestId: msg.requestId,
          text: attemptResult.text,
          backend,
          latencyMs,
        });
        return;
      }

      if (msg.type === 'dispose') {
        currentStage = 'dispose';
        await safeDisposeGenerator(activeGenerator, 'explicit_dispose', msg.requestId);
        activeGenerator = null;
        activeModelId = null;
        activeDtype = null;
        activeBackend = 'none';
        self.postMessage({
          type: 'dispose_result',
          requestId: msg.requestId,
        });
      }
    } catch (err) {
      abortedRequestIds.delete(msg.requestId);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const info = logWorkerError(currentStage, err, {
        modelId,
        backend: activeBackend,
        requestId: msg.requestId,
      });
      self.postMessage({
        type: 'error',
        requestId: msg.requestId,
        error: info.message,
        stack: info.stack,
        stage: currentStage,
        backend: activeBackend,
        aborted: isAbort,
      });
    }
  });
});
