import { useStrings } from "@/i18n/useStrings";
import { ReceiptVerifier } from "@/receipt/ReceiptVerifier";

export function ReceiptPage(): React.JSX.Element {
  const { text } = useStrings();
  return <ReceiptVerifier text={text} />;
}
