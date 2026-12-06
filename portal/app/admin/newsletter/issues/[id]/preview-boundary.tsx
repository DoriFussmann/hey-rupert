"use client";

import { Component, type ReactNode } from "react";
import { PREVIEW_FAILED } from "@/lib/newsletter/preview-guard";

// Catches a render error in a draft preview, so it shows a plain message
// instead of taking the editor (and its unsaved edits) down with it. A new
// `resetKey` (the text changed) tries again.

type Props = { resetKey: unknown; children: ReactNode };
type State = { failed: boolean; key: unknown };

export class PreviewBoundary extends Component<Props, State> {
  state: State = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null;
  }

  render() {
    if (this.state.failed) {
      return (
        <p role="status" className="rounded-md border border-warning/40 bg-background p-sm text-body-sm text-body">
          {PREVIEW_FAILED}
        </p>
      );
    }
    return this.props.children;
  }
}
