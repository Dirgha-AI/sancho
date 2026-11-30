import { lazy, Suspense } from "react";
import { AvatarBoundary } from "./AvatarBoundary";
import { shouldMountAvatar } from "./guard";
import type { MascotProps } from "./types";

export interface AvatarSlotProps extends MascotProps {
  readonly screen: string;
  readonly enabled: boolean;
}

export function AvatarSlot({ screen, enabled, ...mascotProps }: AvatarSlotProps): React.JSX.Element | null {
  if (!shouldMountAvatar({ screen, enabled })) return null;
  const Mascot = lazy(() => import("./Mascot"));
  return (
    <AvatarBoundary>
      <Suspense fallback={null}>
        <Mascot {...mascotProps} />
      </Suspense>
    </AvatarBoundary>
  );
}
