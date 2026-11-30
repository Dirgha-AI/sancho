import { Component, type ReactNode } from "react";

interface AvatarBoundaryState { readonly failed: boolean }

export class AvatarBoundary extends Component<{ readonly children: ReactNode }, AvatarBoundaryState> {
  state: AvatarBoundaryState = { failed: false };

  static getDerivedStateFromError(): AvatarBoundaryState {
    return { failed: true };
  }

  componentDidCatch(): void {
    // Decorative failures are intentionally silent and never include app data.
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
