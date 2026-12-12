import { createFetchFamilyClient } from "../family/client";
import { ContributeScreen } from "../family/ContributeScreen";

export function ContributePage(): React.JSX.Element {
  return <ContributeScreen client={createFetchFamilyClient()} />;
}
