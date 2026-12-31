import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('CueCrate render error:', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center px-4 py-10">
        <div className="record-sleeve w-full max-w-md space-y-4 rounded-xl p-6 text-center">
          <h1 className="font-display text-xl font-bold text-[var(--vinyl-ink)]">
            Something went wrong
          </h1>
          <p className="text-sm text-[var(--vinyl-ink-muted)]">
            CueCrate hit an unexpected display error. Reload to start fresh.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="riso-btn-primary rounded-lg px-4 py-2 text-sm font-semibold"
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
