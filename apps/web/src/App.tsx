import { Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { useStrings } from "./i18n/useStrings";
import { applyTextSize, browserStorage, readLargeText } from "./i18n/prefs";
import { GalleryBoundary } from "./routes/design/GalleryBoundary";
import { isDesignRoute, parseGalleryOptions } from "./routes/design/route";
import { AppShell } from "./ui/AppShell";
import { NotFound } from "./ui/NotFound";
import { canonicalPath, matchRoute, type RouteName } from "./ui/routes";
import { DYNAMIC_SCREENS, ROUTE_SCREENS } from "./ui/screens";
import { NavigationContext } from "./ui/router";
import { SharedDeviceGate } from "./shared-device/SharedDeviceGate";

const GALLERY_ENABLED = import.meta.env.DEV || import.meta.env.VITE_DESIGN_GALLERY === "true";
const DesignGallery = GALLERY_ENABLED ? lazy(() => import("./routes/design/DesignGallery")) : null;
/**
 * Reminders are a background host: the overlay only appears when a medicine is
 * due, so its runtime (and the core approval schemas it imports) loads after
 * first paint instead of holding the initial route over the size budget.
 */
const ReminderHost = lazy(() => import("./reminders/ReminderHost").then((m) => ({ default: m.ReminderHost })));
/** The update banner only appears after a service-worker update event, so it loads after first paint. */
const UpdatePrompt = lazy(() => import("./pwa/UpdatePrompt").then((m) => ({ default: m.UpdatePrompt })));
/** Flows that own the whole viewport, so the desktop header steps out of the way (the mobile bottom nav still renders after the content). */
const IMMERSIVE: ReadonlySet<RouteName> = new Set<RouteName>(["intake", "chat", "consult", "emergency", "consent"]);

export function App() {
  const { language } = useStrings();
  const [largeText] = useState(() => readLargeText(browserStorage()));
  const [pathname, setPathname] = useState(() => typeof window === "undefined" ? "" : window.location.pathname);

  useEffect(() => { applyTextSize(document.documentElement, largeText); }, [largeText]);
  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (path: string) => {
    window.history.pushState({}, "", path);
    setPathname(path);
    window.scrollTo({ top: 0 });
  };
  const Gallery = DesignGallery;
  const route = matchRoute(pathname);
  const dynamic = route === null ? DYNAMIC_SCREENS.find((screen) => screen.match(pathname)) : undefined;
  const context = { pathname, navigate, languageTag: language.bcp47 };
  let content: ReactNode = route !== null ? ROUTE_SCREENS[route.name](context) : dynamic?.render(context) ?? null;
  if (content === null) {
    content = Gallery !== null && isDesignRoute(pathname)
      ? <GalleryBoundary><Suspense fallback={null}><Gallery options={parseGalleryOptions(window.location.search)} /></Suspense></GalleryBoundary>
      : <NotFound pathname={pathname} />;
  }
  return (
    <NavigationContext.Provider value={navigate}>
      <AppShell pathname={canonicalPath(pathname)} hideNav={route !== null && IMMERSIVE.has(route.name)}>
        {route?.name !== "emergency" ? <Suspense fallback={null}><ReminderHost /></Suspense> : null}
        <Suspense fallback={null}>
          <UpdatePrompt />
        </Suspense>
        <SharedDeviceGate>{content}</SharedDeviceGate>
      </AppShell>
    </NavigationContext.Provider>
  );
}
