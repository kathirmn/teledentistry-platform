'use client';

import React from 'react';
import { AlertOctagon, RefreshCw } from 'lucide-react';

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Human label of what crashed, e.g. "video feed". */
  label?: string;
  /** Called for every caught error (hook up telemetry here; never include PHI). */
  onError?: (error: Error, info: React.ErrorInfo) => void;
  /** Called when the user presses "Reload feed" (before re-render). */
  onReset?: () => void;
  /** When any value changes, a tripped boundary resets automatically. */
  resetKeys?: ReadonlyArray<unknown>;
  /** Custom fallback; receives the error and a reset fn. */
  fallback?: (args: { error: Error; reset: () => void }) => React.ReactNode;
  /** Compact fallback for small tiles. */
  compact?: boolean;
  className?: string;
}

interface State { error: Error | null }

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    try { this.props.onError?.(error, info); } catch { /* never throw from handler */ }
    // eslint-disable-next-line no-console
    console.error('[ErrorBoundary]', this.props.label ?? 'component', error);
  }

  componentDidUpdate(prev: ErrorBoundaryProps) {
    if (this.state.error && this.props.resetKeys && prev.resetKeys) {
      const a = prev.resetKeys, b = this.props.resetKeys;
      if (a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]))) this.reset();
    }
  }

  reset = () => {
    try { this.props.onReset?.(); } catch { /* ignore */ }
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback({ error, reset: this.reset });
    const label = this.props.label ?? 'feed';
    return (
      <div
        role="alert"
        className={`flex ${this.props.compact ? 'flex-row gap-3 p-3' : 'flex-col gap-3 p-6'} items-center justify-center text-center rounded-2xl border border-rose-700/60 bg-slate-900 text-slate-200 ${this.props.className ?? ''}`}
      >
        <AlertOctagon className="w-7 h-7 text-rose-400 shrink-0" aria-hidden />
        <div>
          <p className="text-sm font-bold">The {label} hit a problem</p>
          {!this.props.compact && (
            <p className="text-xs text-slate-400 mt-1">Your consultation is still connected. Reload this part to continue.</p>
          )}
        </div>
        <button
          type="button"
          onClick={this.reset}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-sm font-bold"
        >
          <RefreshCw className="w-4 h-4" aria-hidden /> Reload feed
        </button>
      </div>
    );
  }
}
