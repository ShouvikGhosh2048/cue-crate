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

  private handleResetAndReload = () => {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith('cuecrate:v1:round:')) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
    window.location.reload();
  };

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
            CueCrate hit an unexpected display error. Your stats are safe in this browser.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="riso-btn-primary rounded-lg px-4 py-2 text-sm font-semibold"
            >
              Reload
            </button>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              className="riso-btn-tertiary rounded-lg px-4 py-2 text-sm font-semibold"
            >
              Reset saved round
            </button>
          </div>
        </div>
      </div>
    );
  }
}
