import type {
  AIOperationType,
  DeviceModelState,
  HybridInferenceMode,
  OfflineModelState,
} from '../types';
import { getOfflineModelState } from './localAiEngine';

export type ResolvedAiEngine = 'cloud_gemini' | 'local_transformers' | 'chrome_prompt_api';

export interface RouteDecision {
  engine: ResolvedAiEngine;
  effectiveMode: HybridInferenceMode;
  reason: string;
  needsCloudConsent: boolean;
  canSwitchToLocalInConsent: boolean;
}

export function resolveAiEngineRoute(params: {
  online: boolean;
  operation: AIOperationType;
  requestedMode: HybridInferenceMode;
  preferLocalWhenConnected?: boolean;
  requiresCloud?: boolean;
  offlineModelState?: OfflineModelState;
  deviceModelState?: DeviceModelState;
}): RouteDecision {
  const localState = params.offlineModelState ?? getOfflineModelState();
  const localTransformersReady = localState.verified && localState.status === 'ready';
  const chromeNanoReady = params.deviceModelState?.status === 'ready';
  const anyLocalReady = localTransformersReady || chromeNanoReady;

  if (params.requiresCloud) {
    if (!params.online) {
      throw new Error(
        `You are offline. "${params.operation.replace('_', ' ')}" requires an internet connection for Cloud Gemini.`
      );
    }
    return {
      engine: 'cloud_gemini',
      effectiveMode: 'only_in_cloud',
      reason: 'Operation requires multimodal or cross-document cloud inference.',
      needsCloudConsent: true,
      canSwitchToLocalInConsent: false,
    };
  }

  // Offline routing: automatically use local Transformers.js without attempting cloud calls.
  if (!params.online) {
    if (params.requestedMode === 'only_in_cloud') {
      throw new Error(
        'Cloud-only mode is selected while offline. Switch inference mode or download the Offline AI Model in Settings to run locally.'
      );
    }
    if (localTransformersReady) {
      return {
        engine: 'local_transformers',
        effectiveMode: 'only_on_device',
        reason: `Running offline via local ${localState.modelId} (${localState.backend.toUpperCase()}).`,
        needsCloudConsent: false,
        canSwitchToLocalInConsent: false,
      };
    }
    if (chromeNanoReady) {
      return {
        engine: 'chrome_prompt_api',
        effectiveMode: 'only_on_device',
        reason: 'Running offline via Chrome Prompt API.',
        needsCloudConsent: false,
        canSwitchToLocalInConsent: false,
      };
    }
    throw new Error(
      'You are offline and the Offline AI Model (Qwen2.5-0.5B) has not been downloaded yet. Connect to the internet and download it in Settings → Offline AI Model Manager.'
    );
  }

  // Online routing: Firebase AI Logic Gemini is primary unless user explicitly prefers Local/Offline AI.
  const explicitLocalRequested =
    Boolean(params.preferLocalWhenConnected) || params.requestedMode === 'only_on_device';

  if (explicitLocalRequested) {
    if (localTransformersReady) {
      return {
        engine: 'local_transformers',
        effectiveMode: 'only_on_device',
        reason: `Local AI preference active (${localState.modelId} via ${localState.backend.toUpperCase()}).`,
        needsCloudConsent: false,
        canSwitchToLocalInConsent: false,
      };
    }
    if (params.requestedMode === 'only_on_device' && chromeNanoReady) {
      return {
        engine: 'chrome_prompt_api',
        effectiveMode: 'only_on_device',
        reason: 'Running on-device via Chrome Prompt API.',
        needsCloudConsent: false,
        canSwitchToLocalInConsent: false,
      };
    }
    throw new Error(
      'Local / On-Device AI mode is active, but the Offline AI Model (Qwen2.5-0.5B) has not been downloaded yet. Download it in Settings → Offline AI Model Manager, or turn off "Prefer Local AI when connected".'
    );
  }

  // Online hybrid routing: preserve PREFER_ON_DEVICE so Firebase AI Logic uses
  // Chrome Gemini Nano when available and automatically falls back to cloud Gemini.
  const effectiveMode: HybridInferenceMode =
    params.requestedMode === 'prefer_on_device'
      ? 'prefer_on_device'
      : params.requestedMode === 'prefer_in_cloud'
        ? 'prefer_in_cloud'
        : 'only_in_cloud';

  return {
    engine: 'cloud_gemini',
    effectiveMode,
    reason:
      effectiveMode === 'prefer_on_device'
        ? 'Hybrid Firebase AI Logic routing: prefers Chrome Gemini Nano on-device with automatic cloud Gemini fallback.'
        : 'Connected to internet; routing to Firebase AI Logic Gemini.',
    needsCloudConsent: true,
    canSwitchToLocalInConsent: anyLocalReady,
  };
}
