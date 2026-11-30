let updateAction: (() => Promise<void>) | undefined;

export function setUpdateAction(action: () => Promise<void>): void { updateAction = action; }
export function applyUpdate(): Promise<void> { return updateAction?.() ?? Promise.resolve(); }

export function createUpdateGate(isRecording: () => boolean, show: () => void) {
  let waiting = false;
  let shown = false;
  return {
    onNeedRefresh() { if (shown) return; if (isRecording()) waiting = true; else { shown = true; show(); } },
    onRecordingStopped() { if (waiting && !shown && !isRecording()) { waiting = false; shown = true; show(); } },
  };
}
