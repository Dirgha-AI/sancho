import { useEffect, useRef, useState, type ReactNode } from "react";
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
import { Link } from "./router";
import { routePath, type RouteName } from "./routes";
import { playChime, readSoundEnabled, writeSoundEnabled } from "./sound";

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
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    if (window.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
  }
  return "light";
}

function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" || pathname === "" : pathname === href || pathname.startsWith(href + "/");
}

export function isPrimaryRoute(href: string): boolean {
  return TABS.some((tab) => routePath(tab.name) === href);
}

export interface AppShellProps {
  readonly pathname: string;
  readonly hideNav?: boolean;
  readonly children: ReactNode;
}

/** Unified desktop header + mobile bottom nav with EN/HI switch, calm sound toggle, day/night theme toggle, and help tooltip. */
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
      {!hideNav ? (
        <header className="sticky top-0 z-50 shrink-0 border-b border-border/25 bg-canvas/95 backdrop-blur-md">
          <div className="mx-auto flex min-h-14 max-w-6xl items-center justify-between gap-3 px-3 py-1 sm:px-6">
            <Link
              href={routePath("home")}
              className="inline-flex min-h-14 shrink-0 items-center font-display text-lg font-semibold tracking-tight text-ink whitespace-nowrap"
            >
              Sancho
            </Link>

            <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
              {TABS.map((t) => {
                const href = routePath(t.name);
                const active = isActive(pathname, href);
                const label = isHindi ? t.labelHi : t.labelEn;
                return (
                  <Link
                    key={t.name}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm leading-tight font-medium tracking-tight whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      active
                        ? "bg-[var(--color-pastel-mint)] font-semibold text-primary"
                        : "text-ink-muted hover:bg-surface hover:text-ink"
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
                className="inline-flex min-h-14 items-center gap-1.5 rounded-xl border border-border/35 bg-surface px-3 text-sm font-semibold text-ink whitespace-nowrap transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Globe size={15} weight="duotone" className="text-primary" aria-hidden="true" />
                <span>{isHindi ? "हिन्दी · EN" : "EN · हिन्दी"}</span>
              </button>

              <button
                type="button"
                onClick={toggleSound}
                aria-label={soundOn ? (isHindi ? "आवाज़ बंद करें" : "Mute calm chimes") : (isHindi ? "आवाज़ चालू करें" : "Enable calm chimes")}
                title={soundOn ? (isHindi ? "मधुर ध्वनि चालू है" : "Calm sound feedback on") : (isHindi ? "ध्वनि बंद है" : "Sound feedback muted")}
                className="inline-flex size-14 items-center justify-center rounded-xl border border-border/35 bg-surface text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                className="inline-flex size-14 items-center justify-center rounded-xl border border-border/35 bg-surface text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {theme === "dark"
                  ? <Sun size={16} weight="duotone" className="text-primary" aria-hidden="true" />
                  : <Moon size={16} weight="duotone" className="text-primary" aria-hidden="true" />}
              </button>

              <InfoTip
                label={isHindi ? "साँचो कैसे काम करता है" : "How Sancho works"}
                body={
                  isHindi
                    ? "साँचो आपकी बात बोलकर सुनता है और डॉक्टर के लिए 15 सेकंड का साफ़ सारांश बनाता है। यह निदान नहीं करता — आपातकाल में 112 दबाएँ।"
                    : "Sancho captures symptoms by voice and prepares a 15-second summary for a doctor. It never diagnoses — for emergencies call 112."
                }
              />
            </div>
          </div>
        </header>
      ) : null}

      <div ref={scroller} className={hideNav ? "" : "min-h-0 flex-1 overflow-y-auto md:overflow-visible"}>{children}</div>

      {!hideNav ? (
        <nav
          aria-label="Primary mobile"
          className="z-30 shrink-0 border-t border-border/20 bg-canvas/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] md:hidden"
        >
          <div className="mx-auto grid max-w-md grid-cols-7">
            {TABS.map((t) => {
              const href = routePath(t.name);
              const active = isActive(pathname, href);
              const label = isHindi ? t.labelHi : t.labelEn;
              return (
                <Link
                  key={t.name}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 text-[11px] leading-tight font-medium tracking-tight whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active ? "font-semibold text-primary" : "text-ink-muted hover:text-ink"
                  }`}
                >
                  {t.icon}
                  <span className="w-full truncate text-center">{label}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
