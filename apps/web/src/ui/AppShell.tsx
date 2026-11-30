import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  ChatCircle,
  ClipboardText,
  Gear,
  Globe,
  House,
  Microphone,
  SpeakerHigh,
  TextAa,
} from "@phosphor-icons/react";
import { applyTextSize, browserStorage, readLargeText, writeLargeText } from "@/i18n/prefs";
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
  { name: "home", labelEn: "Home", labelHi: "होम", icon: <House size={20} weight="duotone" aria-hidden="true" /> },
  { name: "intake", labelEn: "Speak", labelHi: "बोलें", icon: <Microphone size={20} weight="duotone" aria-hidden="true" /> },
  { name: "chat", labelEn: "Chat", labelHi: "बातचीत", icon: <ChatCircle size={20} weight="duotone" aria-hidden="true" /> },
  { name: "cases", labelEn: "Records", labelHi: "रिकॉर्ड", icon: <ClipboardText size={20} weight="duotone" aria-hidden="true" /> },
  { name: "reminders", labelEn: "Medicines", labelHi: "दवाइयाँ", icon: <Bell size={20} weight="duotone" aria-hidden="true" /> },
  { name: "settings", labelEn: "Settings", labelHi: "सेटिंग्स", icon: <Gear size={20} weight="duotone" aria-hidden="true" /> },
];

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

/** Crisp white + healing green shell with quick EN/HI switch, gentle sound toggle, text-size toggle, and help tooltip. */
export function AppShell({ pathname, hideNav = false, children }: AppShellProps): React.JSX.Element {
  const scroller = useRef<HTMLDivElement>(null);
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const storage = browserStorage();
  const [soundOn, setSoundOn] = useState(readSoundEnabled);

  useEffect(() => {
    window.scrollTo(0, 0);
    scroller.current?.scrollTo(0, 0);
  }, [pathname]);

  const toggleLanguage = () => {
    const next = isHindi ? "en" : "hi";
    storage?.setItem("vc.lang", next);
    playChime("tap");
    window.dispatchEvent(new Event(LANGUAGE_CHANGE_EVENT));
  };

  const toggleTextSize = () => {
    const next = !readLargeText(storage);
    writeLargeText(storage, next);
    applyTextSize(document.documentElement, next);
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
        <header className="z-30 shrink-0 border-b border-border/25 bg-canvas/95 backdrop-blur-md md:order-1">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3 sm:px-6">
            <Link href={routePath("home")} className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <span className="grid size-8 place-items-center rounded-xl bg-primary font-display text-sm font-semibold text-primary-foreground shadow-soft">
                S
              </span>
              <span className="font-display text-lg font-semibold tracking-tight text-ink">Sancho</span>
            </Link>

            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={toggleLanguage}
                aria-label={isHindi ? "Switch app to English" : "ऐप को हिन्दी में बदलें"}
                title={isHindi ? "Switch between Hindi and English" : "हिन्दी और अंग्रेज़ी बदलें"}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-border/35 bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink whitespace-nowrap transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-10 sm:px-3"
              >
                <Globe size={15} weight="duotone" className="text-primary" aria-hidden="true" />
                <span>{isHindi ? "हिन्दी · EN" : "EN · हिन्दी"}</span>
              </button>

              <button
                type="button"
                onClick={toggleSound}
                aria-label={soundOn ? (isHindi ? "आवाज़ बंद करें" : "Mute calm chimes") : (isHindi ? "आवाज़ चालू करें" : "Enable calm chimes")}
                title={soundOn ? (isHindi ? "मधुर ध्वनि चालू है" : "Calm sound feedback on") : (isHindi ? "ध्वनि बंद है" : "Sound feedback muted")}
                className="inline-flex size-9 items-center justify-center rounded-xl border border-border/35 bg-surface text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:size-10"
              >
                {soundOn
                  ? <SpeakerHigh size={16} weight="duotone" className="text-primary" aria-hidden="true" />
                  : <SpeakerHigh size={16} weight="regular" className="opacity-45" aria-hidden="true" />}
              </button>

              <button
                type="button"
                onClick={toggleTextSize}
                aria-label={isHindi ? "अक्षर का आकार बदलें" : "Toggle larger readable text"}
                title={isHindi ? "बड़े या सामान्य अक्षर" : "Larger readable text"}
                className="inline-flex size-9 items-center justify-center rounded-xl border border-border/35 bg-surface text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:size-10"
              >
                <TextAa size={16} weight="duotone" aria-hidden="true" />
              </button>

              <InfoTip
                label={isHindi ? "साँचो कैसे काम करता है" : "How Sancho works"}
                body={
                  isHindi
                    ? "साँचो आपकी बात बोलकर सुनता है और डॉक्टर के लिए 15 सेकंड का साफ़ सारांश बनाता है। यह निदान नहीं करता — आपातकाल में 112 दबाएँ।"
                    : "Sancho captures symptoms by voice and prepares a 15-second summary for a doctor. It never diagnoses — for emergencies call 112."
                }
              />

              <Link
                href={routePath("settings")}
                aria-label={isHindi ? "सेटिंग्स और गोपनीयता" : "Settings and privacy"}
                title={isHindi ? "सेटिंग्स और गोपनीयता" : "Settings and privacy"}
                className="hidden size-10 items-center justify-center rounded-xl border border-border/35 bg-surface text-ink transition-colors hover:bg-[var(--color-pastel-mint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"
              >
                <Gear size={16} weight="duotone" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </header>
      ) : null}

      <div ref={scroller} className={hideNav ? "" : "min-h-0 flex-1 overflow-y-auto md:order-3 md:overflow-visible"}>{children}</div>

      {!hideNav ? (
        <nav
          aria-label="Primary"
          className="z-30 shrink-0 border-t border-border/20 bg-canvas/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] md:order-2 md:border-t-0 md:border-b md:pb-0"
        >
          <div className="mx-auto grid max-w-md grid-cols-6 md:mx-auto md:flex md:max-w-6xl md:gap-2 md:px-4">
            {TABS.map((t) => {
              const href = routePath(t.name);
              const active = isActive(pathname, href);
              const label = isHindi ? t.labelHi : t.labelEn;
              return (
                <Link
                  key={t.name}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 text-[11px] leading-tight font-medium tracking-tight whitespace-nowrap transition-colors md:flex-row md:gap-2 md:rounded-xl md:px-3.5 md:py-2 md:text-sm ${
                    active ? "text-primary font-semibold md:bg-[var(--color-pastel-mint)]" : "text-ink-muted hover:text-ink md:hover:bg-surface"
                  }`}
                >
                  {t.icon}
                  <span className="w-full truncate text-center md:w-auto md:text-start">{label}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
