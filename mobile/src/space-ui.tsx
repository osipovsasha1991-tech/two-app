import { Component, type ReactNode } from "react";

const paths: Record<string, string> = {
  home: "M3 10.2 12 3l9 7.2V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z",
  calendar: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18M8 14h.4m3.3 0h.4m3.3 0h.4M8 17.5h.4m3.3 0h.4",
  memories: "M12 21C9 18 2 14 2 8.5a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3C22 14 15 18 12 21Z",
  collection: "M12 2 2 7.5 12 13l10-5.5ZM2 12l10 5.5L22 12M2 16.5l10 5.4 10-5.4",
  profile: "M16.5 7.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM4 21c0-8.5 16-8.5 16 0",
};

export const tabIcons = Object.fromEntries(Object.entries(paths).map(([id, path]) => [
  id, <svg key={id} width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" focusable="false"><path d={path} /></svg>,
]));

// Only remount the read-only Space boot sequence on explicit retry.
// Email verification and password forms must never be resubmitted by this boundary.
export class SpaceBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="two-outage">
      <div className="two-copy">
        <p className="brand">TWO</p>
        <h1 role="alert">Не удалось открыть пространство</h1>
        <p>Проверьте связь и попробуйте ещё раз. Несохранённые изменения могут быть потеряны.</p>
        <button type="button" className="two-primary" onClick={() => this.setState({ failed: false })}>
          Открыть заново
        </button>
      </div>
    </section>;
  }
}
