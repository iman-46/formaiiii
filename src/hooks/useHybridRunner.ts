import { useCallback } from 'react';
import { useApp } from '../contexts/AppContext';
import { getIsOnline } from '../platform/network';
import { resolveAiEngineRoute } from '../services/aiRouter';
import type { AIOperationType, HybridInferenceMode } from '../types';
import type { AIExecutionMeta } from '../services/hybridAIService';

export function useHybridRunner() {
  const {
    preferences,
    deviceModelState,
    offlineModelState,
    requestCloudConsent,
    setAiProcessingState,
    recordAiTelemetry,
  } = useApp();

  const resolveExecutionMode = useCallback(
    async (params: {
      operation: AIOperationType;
      requestedMode?: HybridInferenceMode;
      requiresCloud?: boolean;
      reason: string;
    }): Promise<HybridInferenceMode | null> => {
      const mode = params.requestedMode ?? preferences.defaultInferenceMode;
      const online = getIsOnline();

      const decision = resolveAiEngineRoute({
        online,
        operation: params.operation,
        requestedMode: mode,
        preferLocalWhenConnected: preferences.preferLocalWhenConnected,
        requiresCloud: params.requiresCloud,
        offlineModelState,
        deviceModelState,
      });

      if (decision.engine === 'cloud_gemini' && decision.needsCloudConsent) {
        const consent = await requestCloudConsent(
          params.reason,
          decision.canSwitchToLocalInConsent
        );
        if (consent === 'cancel') return null;
        if (consent === 'local_only') return 'only_on_device';
        return decision.effectiveMode;
      }

      return decision.effectiveMode;
    },
    [
      deviceModelState,
      offlineModelState,
      preferences.defaultInferenceMode,
      preferences.preferLocalWhenConnected,
      requestCloudConsent,
    ]
  );

  const executeTrackedTask = useCallback(
    async <T>(params: {
      operation: AIOperationType;
      docId?: string;
      docTitle?: string;
      requestedMode?: HybridInferenceMode;
      requiresCloud?: boolean;
      consentReason: string;
      run: (effectiveMode: HybridInferenceMode) => Promise<{ data: T; meta: AIExecutionMeta }>;
    }): Promise<{ data: T; meta: AIExecutionMeta } | null> => {
      let effectiveMode: HybridInferenceMode | null = null;
      try {
        effectiveMode = await resolveExecutionMode({
          operation: params.operation,
          requestedMode: params.requestedMode,
          requiresCloud: params.requiresCloud,
          reason: params.consentReason,
        });
      } catch (routeErr) {
        const msg =
          routeErr instanceof Error ? routeErr.message : 'AI routing unavailable.';
        setAiProcessingState('ERROR', msg);
        throw routeErr;
      }

      if (!effectiveMode) {
        return null;
      }

      if (!getIsOnline() && effectiveMode !== 'only_on_device') {
        const msg =
          'Connection lost before AI request started. Reconnect or enable Offline Local AI.';
        setAiProcessingState('ERROR', msg);
        throw new Error(msg);
      }

      const localModelLabel =
        offlineModelState.verified && offlineModelState.backend !== 'none'
          ? `Local AI (${offlineModelState.backend.toUpperCase()})`
          : 'Local On-Device';

      setAiProcessingState(
        effectiveMode === 'only_on_device' ? 'LOCAL_AI' : 'CLOUD_AI',
        effectiveMode === 'only_on_device'
          ? `Running ${params.operation.replace('_', ' ')} on your device via ${localModelLabel}...`
          : `Running ${params.operation.replace('_', ' ')} via Cloud Gemini...`
      );

      try {
        const result = await params.run(effectiveMode);
        await recordAiTelemetry({
          meta: result.meta,
          docId: params.docId,
          docTitle: params.docTitle,
          operation: params.operation,
          requestedMode: effectiveMode,
          status: 'success',
        });
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'AI inference failed.';
        await recordAiTelemetry({
          docId: params.docId,
          docTitle: params.docTitle,
          operation: params.operation,
          requestedMode: effectiveMode,
          status: 'error',
          errorMessage: message,
        });
        throw err;
      }
    },
    [
      offlineModelState.backend,
      offlineModelState.verified,
      recordAiTelemetry,
      resolveExecutionMode,
      setAiProcessingState,
    ]
  );

  return { executeTrackedTask };
}
