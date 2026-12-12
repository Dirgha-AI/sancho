import { useStrings } from "@/i18n/useStrings";
import { ExplainerScreen, readExplainerDemoApproved } from "@/explainer/ExplainerScreen";

export function ExplainerPage(): React.JSX.Element {
  const { language, text } = useStrings();
  return <ExplainerScreen approvedDemo={readExplainerDemoApproved()} text={text} lang={language.bcp47} />;
}
