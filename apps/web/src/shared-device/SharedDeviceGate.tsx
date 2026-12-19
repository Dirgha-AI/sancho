import { useEffect, useState, type ReactNode } from "react";
import { browserStorage } from "../i18n/prefs";
import { LockedDeviceScreen } from "./SharedDeviceScreen";
import {
  SHARED_DEVICE_CHANGE_EVENT,
  readSharedDeviceState,
  type SharedDeviceState,
} from "./session";

/**
 * When a shared-device profile exists and its session is locked, every route
 * renders the lock/handover screen instead of the app content. Without a shared
 * profile (default single-device use) children render unchanged.
 */
export function SharedDeviceGate({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const storage = browserStorage();
  const [state, setState] = useState<SharedDeviceState | null>(null);

  useEffect(() => {
    const refresh = () => setState(readSharedDeviceState(storage));
    refresh();
    if (typeof window === "undefined") return;
    window.addEventListener(SHARED_DEVICE_CHANGE_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(SHARED_DEVICE_CHANGE_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [storage]);

  if (state !== null && state.session.locked) {
    return (
      <LockedDeviceScreen
        state={state}
        storage={storage}
        nowISO={() => new Date().toISOString()}
        onState={setState}
      />
    );
  }
  return <>{children}</>;
}
