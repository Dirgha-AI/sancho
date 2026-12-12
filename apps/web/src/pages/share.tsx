import { createFetchFamilyClient } from "../family/client";
import { ShareScreen } from "../family/ShareScreen";

export function SharePage(): React.JSX.Element {
  return <ShareScreen client={createFetchFamilyClient()} />;
}
