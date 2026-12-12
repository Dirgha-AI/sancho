import { createFetchFamilyClient } from "../family/client";
import { FamilyScreen } from "../family/FamilyScreen";

export function FamilyPage(): React.JSX.Element {
  return <FamilyScreen client={createFetchFamilyClient()} />;
}
