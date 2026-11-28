import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Send,
  Cloud,
  Cpu,
  ShieldCheck,
  AlertTriangle,
  MessageSquareText,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { useHybridRunner } from '../hooks/useHybridRunner';
import { askDocumentQuestion } from '../services/hybridAIService';
import { OFFLINE_MODEL_ID } from '../services/localAiEngine';
import type { ChatMessage } from '../types';

const SUGGESTED_QUESTIONS = [
  'What is the last date to confirm admission or submit?',
  'Am I eligible according to these conditions?',
  'Which documents are mandatory vs optional?',
  'What happens if I miss the deadline?',
  'Explain Section 4 in plain words.',
  'What should I complete first?',
];

export default function ChatPage() {
  const {
    user,
    isOnline,
    activeDoc,
    chatMessages,
    preferences,
    updatePreferences,
    offlineModelState,
    remoteConfig,
    appendChatMessage,
  } = useApp();
  const { executeTrackedTask } = useHybridRunner();

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const localReady = offlineModelState.verified && offlineModelState.status === 'ready';
  const willUseLocal =
    !isOnline ||
    Boolean(preferences.preferLocalWhenConnected) ||
    preferences.defaultInferenceMode === 'only_on_device';

  if (!activeDoc) {
    return (
      <div className="rounded-2xl border border-dashed border-[var(--border-hairline)] bg-[var(--bg-surface)] p-12 text-center max-w-xl mx-auto">
        <p className="text-sm font-semibold mb-2">Select or upload a document first</p>
        <Link
          to="/upload"
          className="inline-flex px-4 py-2 rounded-lg btn-primary text-xs font-semibold"
        >
          Upload Document
        </Link>
      </div>
    );
  }

  const sendQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed) return;
    if (!activeDoc.extractedText) {
      setError('No extracted text is available for this document.');
      return;
    }

    setError(null);
    setSending(true);
    setStreamingText('');
    setInput('');

    const uid = user?.uid || 'guest';
    const userMsg: ChatMessage = {
      id: `msg_u_${Date.now()}`,
      userId: uid,
      docId: activeDoc.id,
      role: 'user',
      content: trimmed,
      uncertain: false,
      inferenceSource: 'none',
    };

    try {
      const historySnapshot = chatMessages.map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const res = await executeTrackedTask({
        operation: 'chat',
        docId: activeDoc.id,
        docTitle: activeDoc.title,
        requestedMode: willUseLocal ? 'only_on_device' : preferences.defaultInferenceMode,
        consentReason: `Ask Your Document Q&A on "${activeDoc.title}" uses Cloud Gemini (${remoteConfig.cloudModelId}) when online, or runs locally offline via ${OFFLINE_MODEL_ID}.`,
        run: async (effectiveMode) => {
          const out = await askDocumentQuestion({
            docId: activeDoc.id,
            documentTitle: activeDoc.title,
            documentText: activeDoc.extractedText || '',
            history: historySnapshot,
            question: trimmed,
            mode: effectiveMode,
            remoteConfig,
            onToken: (partial) => setStreamingText(partial),
          });
          return { data: out, meta: out.meta };
        },
      });

      if (!res) {
        setSending(false);
        return;
      }

      await appendChatMessage(userMsg);

      const assistantMsg: ChatMessage = {
        id: `msg_a_${Date.now() + 1}`,
        userId: uid,
        docId: activeDoc.id,
        role: 'assistant',
        content: res.data.answer,
        citations: res.data.citations,
        uncertain: res.data.uncertain,
        inferenceSource: res.meta.inferenceSource,
      };
      await appendChatMessage(assistantMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to answer question.');
    } finally {
      setSending(false);
      setStreamingText('');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs text-[var(--text-muted)]">{activeDoc.title}</p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight mt-0.5">
            Ask Your Document
          </h1>
          <p className="text-xs text-[var(--text-secondary)] mt-1">
            {willUseLocal ? (
              <>
                Local RAG grounded Q&amp;A powered by{' '}
                <span className="font-mono">{OFFLINE_MODEL_ID}</span> on-device (
                {offlineModelState.backend !== 'none'
                  ? offlineModelState.backend.toUpperCase()
                  : 'WebGPU / WASM'}
                ).
              </>
            ) : (
              <>
                Multi-turn grounded Q&amp;A powered by Cloud Gemini via Firebase AI Logic (
                <span className="font-mono">{remoteConfig.cloudModelId}</span>).
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isOnline && localReady && (
            <button
              type="button"
              onClick={() =>
                void updatePreferences({
                  preferLocalWhenConnected: !preferences.preferLocalWhenConnected,
                })
              }
              className="min-h-[36px] px-3 py-1.5 rounded-lg btn-secondary text-xs font-medium"
            >
              {preferences.preferLocalWhenConnected ? 'Switch to Cloud Gemini' : 'Use Local AI'}
            </button>
          )}

          {willUseLocal ? (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-xs font-mono text-[var(--status-success-text)] shrink-0">
              <Cpu className="w-3.5 h-3.5" />
              LOCAL RAG · ON DEVICE
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--accent-gold)]/40 bg-[var(--accent-gold-soft)] text-xs font-mono text-[var(--accent-gold-ink)] shrink-0">
              <Cloud className="w-3.5 h-3.5" />
              ONLINE AI · GEMINI
            </div>
          )}
        </div>
      </div>

      {willUseLocal && (
        <div className="rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)]/65 px-4 py-2.5 text-xs text-[var(--status-success-text)] flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 font-medium">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            Local AI — Your data stays on this device
          </span>
          {!localReady && (
            <Link to="/settings#offline-ai" className="underline font-semibold">
              Download Offline AI Model in Settings
            </Link>
          )}
        </div>
      )}

      {/* Suggested Questions */}
      <div className="flex overflow-x-auto sm:flex-wrap pb-1.5 sm:pb-0 gap-2 no-scrollbar">
        {SUGGESTED_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={sending}
            onClick={() => void sendQuestion(q)}
            className="shrink-0 sm:shrink whitespace-nowrap sm:whitespace-normal min-h-[38px] px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent-gold)] transition-settle"
          >
            {q}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-4 text-xs text-[var(--status-danger-text)] flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          {!localReady && (
            <Link to="/settings#offline-ai" className="underline font-semibold shrink-0">
              Model Manager
            </Link>
          )}
        </div>
      )}

      {/* Conversation Thread */}
      <div className="rounded-2xl surface-sheet p-4 sm:p-6 min-h-[280px] sm:min-h-[400px] max-h-[52vh] sm:max-h-[560px] overflow-y-auto space-y-4 sm:space-y-5">
        {chatMessages.length === 0 && !sending ? (
          <div className="py-12 sm:py-20 text-center">
            <div className="w-11 h-11 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-hairline)] flex items-center justify-center mx-auto mb-3.5">
              <MessageSquareText className="w-5 h-5 text-[var(--accent-ink)]" />
            </div>
            <p className="text-sm font-semibold mb-1">Ask anything about "{activeDoc.title}"</p>
            <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
              Answers are grounded strictly in the extracted document passages, include page or section references, and warn you when details are missing — online or offline.
            </p>
          </div>
        ) : (
          <>
            {chatMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-[#123C35] dark:bg-[#D2AE75] text-[#F5F1E8] dark:text-[#122420]'
                      : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.content}</p>

                  {msg.role === 'assistant' && msg.uncertain && (
                    <div className="mt-3 pt-2.5 border-t border-[var(--status-warning-border)] text-xs text-[var(--status-warning-text)] flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Uncertainty warning: The document may not state this completely; verify with the issuing organization.
                      </span>
                    </div>
                  )}

                  {msg.role === 'assistant' && msg.citations && msg.citations.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-[var(--border-hairline)] text-[11px] text-[var(--text-muted)] space-y-1">
                      <p className="font-semibold text-[var(--text-secondary)]">Document references:</p>
                      {msg.citations.map((c, idx) => (
                        <p key={idx}>• {c}</p>
                      ))}
                    </div>
                  )}

                  {msg.role === 'assistant' && (
                    <p className="mt-2 text-[10px] font-mono text-[var(--accent-gold-ink)]">
                      inferenceSource: {msg.inferenceSource.toUpperCase()}
                    </p>
                  )}
                </div>
              </div>
            ))}

            {sending && (
              <div className="flex flex-col items-start">
                <div className="max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]">
                  <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] mb-1.5 font-mono">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-gold-ink)]" />
                    <span>
                      {willUseLocal
                        ? 'Local AI — Generating response on your device...'
                        : 'Querying Firebase AI Logic...'}
                    </span>
                  </div>
                  {streamingText && <p className="whitespace-pre-wrap">{streamingText}</p>}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <form onSubmit={handleSubmit} className="flex gap-2 pb-1">
        <input
          type="text"
          value={input}
          disabled={sending}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about deadlines, fees, eligibility..."
          className="flex-1 min-w-0 min-h-[44px] px-3.5 sm:px-4 py-2.5 text-sm rounded-xl input-luxe scroll-mb-24"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl btn-primary text-xs font-semibold disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          {sending ? 'Thinking...' : 'Ask'}
        </button>
      </form>
    </div>
  );
}
