import { useEffect, useState, type ReactNode } from "react";
import { browserStorage } from "../i18n/prefs";
import {
  SHARED_DEVICE_CHANGE_EVENT,
  gateAllowsContent,
  readGateState,
  type GateState,
} from "./gateState";
import { LockedScreen } from "./LockedScreen";

/**
 * When a shared-device profile exists and its session is locked, every route
 * renders the lock/handover screen instead of the app content. Without a shared
 * profile (default single-device use) children render unchanged.
 *
 * Only `gateState.ts` is loaded eagerly; the handover, store, export and
 * recorder code behind the buttons is imported on demand. A failed import
 * leaves the device locked, so laziness can never widen access.
 */
export function SharedDeviceGate({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const storage = browserStorage();
  // Decided synchronously on the first render so a locked phone never paints
  // the app content for a frame while an effect catches up.
  const [state, setState] = useState<GateState>(() => readGateState(storage));

  useEffect(() => {
    const refresh = () => setState(readGateState(storage));
    refresh();
    if (typeof window === "undefined") return;
    window.addEventListener(SHARED_DEVICE_CHANGE_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(SHARED_DEVICE_CHANGE_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [storage]);

  if (!gateAllowsContent(state)) {
    return (
      <LockedScreen
        variant={state.kind === "locked" ? "locked" : "indeterminate"}
        storage={storage}
        nowISO={() => new Date().toISOString()}
        onResolved={() => setState(readGateState(storage))}
      />
    );
  }
  return <>{children}</>;
}
