export { CLINICIAN_APPROVED_CONTENT_REQUIRED, SYNTHETIC_APPROVED_BRIEF, fixtureTexts } from "./fixture";
export { ChoiceCards } from "./ChoiceCards";
export { TimelineBar } from "./TimelineBar";
export { WatchForList } from "./WatchForList";
export { checkPlainText, findNumberFormatViolations, findPlainWordViolations, passesPlainText } from "./guard";
export { validateApprovedBrief, type BriefValidation, type ValidationIssue } from "./validate";
export { buildExplainerSegments, type BuiltSegments, type ExplainerSegmentKind, type ExplainerVoiceSegment, type SegmentWarning, type SegmentWarningCode } from "./segments";
export { ExplainerPlayer, type ExplainerPlayerProps, type ExplainerPlayerState } from "./ExplainerPlayer";
export { WebSpeechProvider, SpeechAbortedError, SpeechProviderError, SpeechUnavailableError, type SpeechProvider, type SpeechVoiceInfo, type SpeakOptions } from "./speechProvider";
export { SegmentQueue, type SegmentQueueCallbacks, type SegmentQueueOptions, type SegmentQueueState } from "./segmentQueue";
export {
  timelineWhenLabel,
  voiceSegmentId,
  type ApprovedBrief,
  type ApprovedLine,
  type ApprovedMeaning,
  type ApprovalProvenance,
  type ExplainerChoice,
  type ExplainerSection,
  type ExplainerTimelineItem,
} from "./brief";
