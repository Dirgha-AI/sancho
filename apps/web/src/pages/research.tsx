import { useStrings } from "@/i18n/useStrings";
import { ResearchPlanScreen } from "@/research/ResearchPlanScreen";

export function ResearchPage(): React.JSX.Element {
  const { language, text } = useStrings();
  return <ResearchPlanScreen text={text} languageTag={language.bcp47} />;
}
