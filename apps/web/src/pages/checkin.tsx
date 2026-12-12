import { useStrings } from "@/i18n/useStrings";
import { CheckInScreen } from "@/checkin/CheckInScreen";

export function CheckInPage(): React.JSX.Element {
  const { language, text } = useStrings();
  return <CheckInScreen text={text} lang={language.bcp47} />;
}
