// A page that fails (its file did not load after an update, or it hit an error) shows a message with Reload, never an
// empty screen. The menu around it keeps working; opening another page starts fresh (App keys it by the address).
import { Component, type ReactNode } from "react";

export class PageGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="card" role="alert">
        <h2>This page did not load</h2>
        <p className="muted">The app may have been updated while it was open. Your data is safe.</p>
        <button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
