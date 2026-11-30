export const AVATAR_SETTING_KEY = "vc.avatar.enabled" as const;

export interface AvatarSettings {
  read(): boolean;
  write(enabled: boolean): void;
}

export function createAvatarSettings(storage: Pick<Storage, "getItem" | "setItem">): AvatarSettings {
  return {
    read() {
      try {
        const value = storage.getItem(AVATAR_SETTING_KEY);
        return value === "false" ? false : true;
      } catch {
        return true;
      }
    },
    write(enabled) {
      try { storage.setItem(AVATAR_SETTING_KEY, String(enabled)); } catch { /* default-on is safe */ }
    },
  };
}
