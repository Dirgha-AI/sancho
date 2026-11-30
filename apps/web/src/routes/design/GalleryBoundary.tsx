import { Component, type ReactNode } from "react";

interface GalleryBoundaryProps {
  readonly children: ReactNode;
}

interface GalleryBoundaryState {
  readonly failed: boolean;
}

/** Shows a short message when the gallery chunk fails to load. The patient route is not affected. */
export class GalleryBoundary extends Component<GalleryBoundaryProps, GalleryBoundaryState> {
  override state: GalleryBoundaryState = { failed: false };

  static getDerivedStateFromError(): GalleryBoundaryState {
    return { failed: true };
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return <p role="alert">Gallery could not load.</p>;
    }
    return this.props.children;
  }
}
