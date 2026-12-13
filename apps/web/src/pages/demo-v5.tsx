import { useStrings } from "@/i18n/useStrings";
import { DemoV5Screen } from "@/demo-v5/DemoV5Screen";

export function DemoV5Page(): React.JSX.Element {
  const { language } = useStrings();
  return <DemoV5Screen languageTag={language.bcp47} />;
}
