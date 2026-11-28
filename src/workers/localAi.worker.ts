/// <reference lib="webworker" />
import {
  env,
  pipeline,
  TextStreamer,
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
    return nativeFetch(input, init);
  };
}

configureTransformersEnv();

let activeGenerator: TextGenerationPipeline | null = null;
let activeModelId: string | null = null;
let activeDtype: string | null = null;
let activeBackend: 'webgpu' | 'wasm' | 'none' = 'none';
let loadingPromise: Promise<{ backend: 'webgpu' | 'wasm' }> | null = null;

async function detectCapabilities(): Promise<{
  webGpuAvailable: boolean;
  wasmSupported: boolean;
}> {
  const wasmSupported = typeof WebAssembly === 'object';
  let webGpuAvailable = false;
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown | null> } }).gpu;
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
  if (
    activeGenerator &&
    activeModelId === params.modelId &&
    activeDtype === params.dtype &&
    activeBackend !== 'none'
  ) {
    return { backend: activeBackend };
  }

  if (loadingPromise) {
    return loadingPromise;
  }

  loadingPromise = (async () => {
    blockRemoteFetch = params.offlineOnly;
    if (!params.offlineOnly) {
      await ensureOrtAssetsCached();
    }

    const caps = await detectCapabilities();
    if (!caps.wasmSupported && !caps.webGpuAvailable) {
      throw new Error('This browser supports neither WebGPU nor WebAssembly.');
    }

    const candidateDevices: Array<'webgpu' | 'wasm'> =
      params.preferredBackend === 'wasm'
        ? ['wasm']
        : caps.webGpuAvailable
          ? ['webgpu', 'wasm']
          : ['wasm'];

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
      try {
        if (activeGenerator) {
          await activeGenerator.dispose();
          activeGenerator = null;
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

        activeGenerator = gen;
        activeModelId = params.modelId;
        activeDtype = params.dtype;
        activeBackend = device;
        return { backend: device };
      } catch (err) {
        lastErr = err;
        if (device === 'webgpu' && candidateDevices.includes('wasm')) {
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
      : new Error('Unable to initialize local Transformers.js model.');
  })().finally(() => {
    loadingPromise = null;
    blockRemoteFetch = false;
  });

  return loadingPromise;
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

type WorkerIncoming =
  | { type: 'probe'; requestId: string; modelId?: string }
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

self.addEventListener('message', async (event: MessageEvent<WorkerIncoming>) => {
  const msg = event.data;
  const modelId = ('modelId' in msg && msg.modelId) || DEFAULT_MODEL_ID;

  try {
    if (msg.type === 'probe') {
      const caps = await detectCapabilities();
      const cacheInfo = await inspectModelCache(modelId);
      self.postMessage({
        type: 'probe_result',
        requestId: msg.requestId,
        webGpuAvailable: caps.webGpuAvailable,
        wasmSupported: caps.wasmSupported,
        loadedInMemory: Boolean(activeGenerator),
        backend: activeBackend,
        ...cacheInfo,
      });
      return;
    }

    if (msg.type === 'load_or_download') {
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
        loadedInMemory: true,
        ...cacheInfo,
      });
      return;
    }

    if (msg.type === 'generate') {
      const started = performance.now();
      const dtype = msg.dtype || 'q4';
      const { backend } = await loadPipeline({
        requestId: msg.requestId,
        modelId,
        dtype,
        offlineOnly: msg.offlineOnly,
        preferredBackend: msg.preferredBackend,
      });

      if (!activeGenerator) {
        throw new Error('Local model failed to load.');
      }

      let streamed = '';
      const streamer = new TextStreamer(activeGenerator.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (chunk: string) => {
          streamed += chunk;
          self.postMessage({
            type: 'token',
            requestId: msg.requestId,
            textDelta: chunk,
            accumulatedText: streamed,
          });
        },
      });

      const temperature = msg.temperature ?? 0.15;
      const result = await activeGenerator(msg.messages, {
        max_new_tokens: msg.maxNewTokens ?? 512,
        do_sample: temperature > 0.05,
        temperature: temperature > 0.05 ? temperature : undefined,
        repetition_penalty: 1.08,
        streamer,
      });

      const text = extractGeneratedText(result) || streamed.trim();
      const latencyMs = Math.round(performance.now() - started);

      self.postMessage({
        type: 'generate_result',
        requestId: msg.requestId,
        text,
        backend,
        latencyMs,
      });
      return;
    }

    if (msg.type === 'dispose') {
      if (activeGenerator) {
        await activeGenerator.dispose();
        activeGenerator = null;
      }
      activeModelId = null;
      activeDtype = null;
      activeBackend = 'none';
      self.postMessage({
        type: 'dispose_result',
        requestId: msg.requestId,
      });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId: msg.requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
