import { Component, type ReactNode } from "react";

/**
 * Shows an error screen where a crash while drawing would otherwise leave a blank page. `resetKey` is what's being shown
 * (the address): when it changes, the new page gets a fresh try.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidUpdate(before: { resetKey?: string }) {
    if (this.state.error && before.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <section className="card crash" role="alert">
        <h3>Something went wrong on this page</h3>
        <p className="muted">Your library and reading progress are safe. Reloading usually fixes it.</p>
        <p className="crashActions">
          <button type="button" className="button" onClick={() => window.location.reload()}>Reload</button>
          {this.props.resetKey !== undefined && <a className="button secondary" href="#/home">Go to Home</a>}
        </p>
        <details>
          <summary className="muted small">Details</summary>
          <code>{error.message}</code>
        </details>
      </section>
    );
  }
}
