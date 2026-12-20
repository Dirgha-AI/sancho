import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  ChatCircle,
  ClipboardText,
  Flask,
  Gear,
  Globe,
  House,
  Microphone,
  Moon,
  SpeakerHigh,
  Sun,
} from "@phosphor-icons/react";
import { browserStorage } from "@/i18n/prefs";
import { LANGUAGE_CHANGE_EVENT, useStrings } from "@/i18n/useStrings";
import { InfoTip } from "./InfoTip";
import { isNavActive, MobileNav } from "./MobileNav";
import { Link } from "./router";
import { routePath, type RouteName } from "./routes";
import { playChime, readSoundEnabled, writeSoundEnabled } from "./sound";

/**
 * Session chrome is lazy: it only renders on configured live deployments, so it
 * must not consume the initial route size budget. The fallback is empty, which
 * matches the banner's own unconfigured/loading output.
 */
const AuthSessionBanner = lazy(async () => ({
  default: (await import("../auth/SessionBanner")).AuthSessionBanner,
}));
/** The demo badge is static chrome; load it just after first paint. */
const DemoDataBadge = lazy(async () => ({
  default: (await import("./DemoDataBadge")).DemoDataBadge,
}));

interface Tab {
  readonly name: RouteName;
  readonly labelEn: string;
  readonly labelHi: string;
  readonly icon: ReactNode;
}

const TABS: readonly Tab[] = [
  { name: "home", labelEn: "Home", labelHi: "होम", icon: <House size={18} weight="duotone" aria-hidden="true" /> },
  { name: "intake", labelEn: "Intake", labelHi: "जाँच", icon: <Microphone size={18} weight="duotone" aria-hidden="true" /> },
  { name: "chat", labelEn: "Chat", labelHi: "बातचीत", icon: <ChatCircle size={18} weight="duotone" aria-hidden="true" /> },
  { name: "cases", labelEn: "Records", labelHi: "रिकॉर्ड", icon: <ClipboardText size={18} weight="duotone" aria-hidden="true" /> },
  { name: "research", labelEn: "Research", labelHi: "शोध", icon: <Flask size={18} weight="duotone" aria-hidden="true" /> },
  { name: "reminders", labelEn: "Meds", labelHi: "दवा", icon: <Bell size={18} weight="duotone" aria-hidden="true" /> },
  { name: "settings", labelEn: "Settings", labelHi: "सेटिंग्स", icon: <Gear size={18} weight="duotone" aria-hidden="true" /> },
];

const THEME_KEY = "vc.theme";
type ThemeMode = "light" | "dark";

function readInitialTheme(storage: Pick<Storage, "getItem"> | undefined): ThemeMode {
  try {
    const saved = storage?.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // Ignore restricted storage access.
  }
  // Demo default is the v5 light theme: the phone OS dark mode must not
  // hijack the jury demo (manual toggle still persists a dark choice).
  return "light";
}

export function isPrimaryRoute(href: string): boolean {
  return TABS.some((tab) => routePath(tab.name) === href);
}

export interface AppShellProps {
  readonly pathname: string;
  readonly hideNav?: boolean;
  readonly children: ReactNode;
}

/** Unified desktop header + mobile bottom nav (MobileNav) with EN/HI switch, calm sound toggle, day/night theme toggle, and help tooltip. `hideNav` hides the header and scroller chrome for immersive flows; the mobile bottom nav still renders after the content on small screens so a way out is always present. */
export function AppShell({ pathname, hideNav = false, children }: AppShellProps): React.JSX.Element {
  const scroller = useRef<HTMLDivElement>(null);
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const storage = browserStorage();
  const [soundOn, setSoundOn] = useState(readSoundEnabled);
  const [theme, setTheme] = useState<ThemeMode>(() => readInitialTheme(storage));

  useEffect(() => {
    window.scrollTo(0, 0);
    scroller.current?.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme);
    }
  }, [theme]);

  const toggleLanguage = () => {
    const next = isHindi ? "en" : "hi";
    storage?.setItem("vc.lang", next);
    playChime("tap");
    window.dispatchEvent(new Event(LANGUAGE_CHANGE_EVENT));
  };

  const toggleTheme = () => {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      storage?.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage errors in private browsing.
    }
    playChime("tap");
  };

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    writeSoundEnabled(next);
    if (next) playChime("calm");
  };

  return (
    <div className={hideNav ? "min-h-[100dvh] bg-canvas" : "flex h-[100dvh] flex-col bg-canvas md:h-auto md:min-h-[100dvh]"}>
      <Suspense fallback={null}>
        <DemoDataBadge isHindi={isHindi} />
      </Suspense>
      <Suspense fallback={null}>
        <AuthSessionBanner />
      </Suspense>
      {!hideNav ? (
        <header className="sticky top-0 z-50 shrink-0 border-b border-hairline bg-canvas/90 backdrop-blur-md">
          <div className="mx-auto flex min-h-14 max-w-6xl items-center justify-between gap-3 px-3 py-1 sm:px-6">
            <span aria-hidden="true" className="size-14 shrink-0 md:hidden" />
            <Link
              href={routePath("home")}
              className="inline-flex min-h-14 flex-1 items-center justify-center font-display text-lg font-medium tracking-tight whitespace-nowrap text-ink sm:text-xl md:flex-none md:justify-start"
            >
              Sancho
            </Link>

            <nav aria-label="Primary" className="hidden items-center gap-2 md:flex">
              {TABS.map((t) => {
                const href = routePath(t.name);
                const active = isNavActive(pathname, href);
                const label = isHindi ? t.labelHi : t.labelEn;
                return (
                  <Link
                    key={t.name}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex min-h-12 items-center gap-1.5 rounded-full px-3.5 py-2 text-sm leading-tight font-medium tracking-tight whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      active
                        ? "relative text-ink after:absolute after:inset-x-3.5 after:bottom-1 after:h-[2px] after:rounded-full after:bg-primary"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {t.icon}
                    <span>{label}</span>
                  </Link>
                );
              })}
            </nav>

            <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
              <button
                type="button"
                onClick={toggleLanguage}
                aria-label={`${isHindi ? "हिन्दी · EN" : "EN · हिन्दी"} — ${isHindi ? "switch to English" : "हिन्दी में बदलें"}`}
                title={isHindi ? "Switch between Hindi and English" : "हिन्दी और अंग्रेज़ी बदलें"}
                className="inline-flex min-h-14 min-w-14 items-center justify-center gap-1.5 rounded-full border border-hairline bg-surface px-0 text-sm font-semibold text-ink whitespace-nowrap transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3"
              >
                <Globe size={16} weight="duotone" className="text-primary" aria-hidden="true" />
                <span className="hidden sm:inline">{isHindi ? "हिन्दी · EN" : "EN · हिन्दी"}</span>
              </button>

              <button
                type="button"
                onClick={toggleSound}
                aria-label={soundOn ? (isHindi ? "आवाज़ बंद करें" : "Mute calm chimes") : (isHindi ? "आवाज़ चालू करें" : "Enable calm chimes")}
                title={soundOn ? (isHindi ? "मधुर ध्वनि चालू है" : "Calm sound feedback on") : (isHindi ? "ध्वनि बंद है" : "Sound feedback muted")}
                className="hidden size-14 items-center justify-center rounded-full border border-hairline bg-surface md:inline-flex text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {soundOn
                  ? <SpeakerHigh size={16} weight="duotone" className="text-primary" aria-hidden="true" />
                  : <SpeakerHigh size={16} weight="regular" className="opacity-45" aria-hidden="true" />}
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? (isHindi ? "दिन मोड चालू करें" : "Switch to light mode") : (isHindi ? "रात मोड चालू करें" : "Switch to dark mode")}
                title={theme === "dark" ? (isHindi ? "दिन मोड" : "Light mode") : (isHindi ? "रात मोड" : "Dark mode")}
                className="hidden size-14 items-center justify-center rounded-full border border-hairline bg-surface md:inline-flex text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {theme === "dark"
                  ? <Sun size={16} weight="duotone" className="text-primary" aria-hidden="true" />
                  : <Moon size={16} weight="duotone" className="text-primary" aria-hidden="true" />}
              </button>

              <span className="hidden md:inline-flex">
                <InfoTip
                    label={isHindi ? "साँचो कैसे काम करता है" : "How Sancho works"}
                    body={
                      isHindi
                        ? "साँचो आपकी बात बोलकर सुनता है और डॉक्टर के लिए 15 सेकंड का साफ़ सारांश बनाता है। यह निदान नहीं करता — आपातकाल में 112 दबाएँ।"
                        : "Sancho captures symptoms by voice and prepares a 15-second summary for a doctor. It never diagnoses — for emergencies call 112."
                    }
                />
              </span>
            </div>
          </div>
        </header>
      ) : null}

      <div ref={scroller} className={hideNav ? "" : "min-h-0 flex-1 overflow-y-auto md:overflow-visible"}>{children}</div>

      <MobileNav pathname={pathname} isHindi={isHindi} />
    </div>
  );
}
