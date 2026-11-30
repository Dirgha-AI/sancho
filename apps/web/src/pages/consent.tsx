import { useEffect, useState } from "react";
import { ConsentScreen } from "../consent/ConsentScreen";
import { openLocalStore, type LocalStore } from "../store/local";
import { routePath } from "../ui/routes";

export function ConsentPage({ navigate }: { readonly navigate: (path: string) => void }): React.JSX.Element {
  const [store, setStore] = useState<LocalStore>();
  useEffect(() => {
    let alive = true;
    openLocalStore().then((opened) => {
      if (alive) setStore(opened);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return <ConsentScreen store={store} onDone={() => navigate(routePath("intake"))} />;
}
