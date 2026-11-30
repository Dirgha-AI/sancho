export const EMERGENCY_SCREEN_ID = "emergency" as const;

export interface AvatarMountInput {
  readonly screen: string;
  readonly enabled: boolean;
}

export function shouldMountAvatar(input: AvatarMountInput): boolean {
  return input.enabled && input.screen !== EMERGENCY_SCREEN_ID;
}
