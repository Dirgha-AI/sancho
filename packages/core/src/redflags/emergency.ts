/**
 * The single emergency-phrase pattern for chat providers (X11 dedupe).
 *
 * This is the superset of the copies that used to live in each chat
 * provider: every provider now routes the same phrases to the same
 * 112 reply, including heavy bleeding and fainting, which two of the
 * old copies missed. The pattern has no global flag, so repeated
 * tests are stateless.
 */
export const EMERGENCY_TEXT_PATTERN =
  /chest pain|trouble breathing|shortness of breath|breathless|faint|heavy bleeding|bleeding heavily|साँस|सांस|सीने|बेहोश|भारी रक्तस्राव|seene mein dard|ألم في الصدر/i;

/** True when the text carries an emergency phrase from the shared pattern. */
export function isEmergencyText(text: string): boolean {
  return EMERGENCY_TEXT_PATTERN.test(text);
}

export const EMERGENCY_REPLY_HI =
  "यह गंभीर लक्षण हो सकता है। कृपया तुरंत 112 पर कॉल करें या नज़दीकी अस्पताल जाएँ।" as const;

export const EMERGENCY_REPLY_EN =
  "This could be serious. Please call 112 or go to the nearest hospital now." as const;

/** The fixed emergency reply for the caller's language choice. */
export function emergencyReplyFor(isHindi: boolean): string {
  return isHindi ? EMERGENCY_REPLY_HI : EMERGENCY_REPLY_EN;
}
