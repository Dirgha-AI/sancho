let active = false;
export function setRecordingActive(value: boolean): void { active = value; window.dispatchEvent(new Event("recordingstatechange")); }
export function isRecordingActive(): boolean { return active; }
