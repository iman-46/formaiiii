import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected application error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] p-6">
          <div className="max-w-lg w-full rounded-xl surface-sheet p-8">
            <div className="flex items-center gap-3 text-[var(--status-danger-text)] mb-4">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-lg font-semibold font-display text-[var(--text-primary)]">
                Workspace Recovery
              </h2>
            </div>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed mb-6">
              FormWise AI encountered an error while rendering this view. Details:
            </p>
            <pre className="text-xs font-mono bg-[var(--bg-canvas)] text-[var(--text-primary)] p-3 rounded-lg overflow-x-auto mb-6 border border-[var(--border-hairline)]">
              {this.state.errorMessage}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg"
            >
              <RotateCcw className="w-4 h-4" />
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
