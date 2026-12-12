import { useStrings } from "@/i18n/useStrings";
import { ReceiptVerifier } from "@/receipt/ReceiptVerifier";

export function ReceiptPage(): React.JSX.Element {
  const { language, text } = useStrings();
  return <ReceiptVerifier text={text} languageTag={language.bcp47} />;
}
