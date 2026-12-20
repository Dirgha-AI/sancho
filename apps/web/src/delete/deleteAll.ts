import type { Route } from "../routing";
import { browserStorage } from "../i18n/prefs";
import { knownSubjectDbNames } from "../shared-device/session";

export async function deleteAllAppData(deps: {
  closeDb: () => void;
  deleteDb: (name: string) => Promise<void>;
  deleteCaches: () => Promise<void>;
  clearPrefixKeys: (prefix: "vc.") => void;
  route: (r: Route) => void;
}): Promise<void> {
  deps.closeDb();
  await deps.deleteDb("sancho");
  for (const name of knownSubjectDbNames(browserStorage())) {
    await deps.deleteDb(name);
  }
  await deps.deleteCaches();
  deps.clearPrefixKeys("vc.");
  deps.route({ screen: "home" });
}
