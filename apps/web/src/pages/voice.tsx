import { useStrings } from "@/i18n/useStrings";
import { VoiceIntake } from "@/voice/VoiceIntake";

export function VoicePage({
  onNavigate,
  languageTag,
}: {
  readonly onNavigate: (path: string) => void;
  readonly languageTag: string;
}): React.JSX.Element {
  const { text } = useStrings();
  return <VoiceIntake text={text} languageTag={languageTag} onNavigate={onNavigate} />;
}
