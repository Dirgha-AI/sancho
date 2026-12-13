import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  BookOpenText,
  ChatCircle,
  ClipboardText,
  Code,
  FileText,
  FirstAidKit,
  Flask,
  Gear,
  HandHeart,
  Heartbeat,
  House,
  List,
  Microphone,
  NotePencil,
  Receipt,
  ShareNetwork,
  ShieldCheck,
  Stethoscope,
  Users,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { Link } from "./router";
import { ROUTES, routePath, type RouteName } from "./routes";

/**
 * Persistent mobile navigation: a docked bottom bar (Home, Intake, Chat,
 * Cases, Menu) visible below the `md` breakpoint, plus a Menu sheet listing
 * every major surface. Every destination is a `RouteName` from the registry
 * in `routes.ts`, so a link can never point at an undeclared route.
 */

export interface NavDestination {
  readonly name: RouteName;
  readonly labelEn: string;
  readonly labelHi?: string;
  readonly icon: ReactNode;
}

const iconProps = { size: 22, weight: "duotone", "aria-hidden": true } as const;

/** Destinations docked in the bottom bar itself (the fifth slot is the Menu button). */
export const MOBILE_PRIMARY: readonly NavDestination[] = [
  { name: "home", labelEn: "Home", labelHi: "होम", icon: <House {...iconProps} /> },
  { name: "intake", labelEn: "Intake", labelHi: "जाँच", icon: <Microphone {...iconProps} /> },
  { name: "chat", labelEn: "Chat", labelHi: "बातचीत", icon: <ChatCircle {...iconProps} /> },
  { name: "cases", labelEn: "Cases", labelHi: "रिकॉर्ड", icon: <ClipboardText {...iconProps} /> },
];

export interface MenuSection {
  readonly id: "care" | "review" | "learn" | "account";
  readonly titleEn: string;
  readonly titleHi: string;
  readonly items: readonly NavDestination[];
}

function dest(
  name: RouteName,
  labelEn: string,
  icon: ReactNode,
  labelHi?: string,
): NavDestination {
  return labelHi === undefined ? { name, labelEn, icon } : { name, labelEn, labelHi, icon };
}

/**
 * Every major surface, grouped for scanning. Labels are the plain registry
 * names (`routes.ts`); `consult` is left out because it renders the same
 * chat as `chat`. Routes with no registry entry (no Lab, Commons or Academy
 * page exists) are not listed.
 */
export const MENU_SECTIONS: readonly MenuSection[] = [
  {
    id: "care",
    titleEn: "Care",
    titleHi: "देखभाल",
    items: [
      dest("home", "Home", <House {...iconProps} />, "होम"),
      dest("intake", "Start intake", <FirstAidKit {...iconProps} />, "जाँच"),
      dest("voice", "Voice intake", <Microphone {...iconProps} />),
      dest("chat", "Chat", <ChatCircle {...iconProps} />, "बातचीत"),
      dest("cases", "Saved cases", <ClipboardText {...iconProps} />, "रिकॉर्ड"),
      dest("reminders", "Reminders", <Bell {...iconProps} />, "दवा"),
      dest("voiceNotes", "Voice notes", <NotePencil {...iconProps} />),
      dest("family", "Family", <Users {...iconProps} />),
      dest("checkin", "Warm check-in", <Heartbeat {...iconProps} />),
      dest("emergency", "Emergency help", <WarningCircle {...iconProps} />),
    ],
  },
  {
    id: "review",
    titleEn: "Review",
    titleHi: "समीक्षा",
    items: [
      dest("clinician", "Clinician inbox", <Stethoscope {...iconProps} />),
      dest("explainer", "Your report explained", <BookOpenText {...iconProps} />),
      dest("receipt", "Verify receipt", <Receipt {...iconProps} />),
      dest("regulator", "Regulator trace", <FileText {...iconProps} />),
    ],
  },
  {
    id: "learn",
    titleEn: "Learn",
    titleHi: "जानें",
    items: [
      dest("research", "Research plan", <Flask {...iconProps} />, "शोध"),
      dest("contribute", "Contribute", <HandHeart {...iconProps} />),
    ],
  },
  {
    id: "account",
    titleEn: "Account",
    titleHi: "खाता",
    items: [
      dest("settings", "Settings", <Gear {...iconProps} />, "सेटिंग्स"),
      dest("consent", "Consent", <ShieldCheck {...iconProps} />),
      dest("share", "Sharing", <ShareNetwork {...iconProps} />),
      dest("developer", "Developer", <Code {...iconProps} />),
    ],
  },
];

/** True when `pathname` is the destination itself or one of its sub-paths. */
export function isNavActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" || pathname === "" : pathname === href || pathname.startsWith(href + "/");
}

function routeDetail(name: RouteName): string {
  return ROUTES.find((route) => route.name === name)?.detail ?? "";
}

export interface MenuSheetProps {
  readonly pathname: string;
  readonly isHindi?: boolean;
  readonly onClose: () => void;
}

/** Bottom sheet listing every major surface. Escape, backdrop tap and the close button dismiss it. */
export function MenuSheet({ pathname, isHindi = false, onClose }: MenuSheetProps): React.JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeLabel = isHindi ? "मेनू बंद करें" : "Close menu";

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <div className="fixed inset-0 z-[60] md:hidden">
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-ink/40"
      />
      <div
        id="mobile-menu-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-menu-title"
        className="absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto rounded-t-3xl border-t border-border/30 bg-canvas pb-[env(safe-area-inset-bottom)] shadow-soft"
      >
        <div className="flex items-center justify-between gap-2 px-4 pt-2">
          <h2 id="mobile-menu-title" className="text-base font-semibold text-ink">
            {isHindi ? "मेनू" : "Menu"}
          </h2>
          <button
            ref={closeRef}
            type="button"
            aria-label={closeLabel}
            onClick={onClose}
            className="inline-flex min-h-12 min-w-12 items-center justify-center rounded-xl text-ink transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X size={20} weight="bold" aria-hidden="true" />
          </button>
        </div>
        <nav aria-label={isHindi ? "मेनू" : "Menu"} className="px-3 pb-4">
          {MENU_SECTIONS.map((section) => (
            <div key={section.id} className="mt-3 first:mt-1">
              <h3 className="px-2 text-xs font-semibold tracking-wide text-ink-muted uppercase">
                {isHindi ? section.titleHi : section.titleEn}
              </h3>
              <ul className="mt-1 grid gap-0.5">
                {section.items.map((item) => {
                  const href = routePath(item.name);
                  const active = isNavActive(pathname, href);
                  const label = isHindi && item.labelHi !== undefined ? item.labelHi : item.labelEn;
                  return (
                    <li key={item.name}>
                      <Link
                        href={href}
                        onClick={onClose}
                        aria-current={active ? "page" : undefined}
                        className={`flex min-h-12 items-center gap-3 rounded-xl px-3 py-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          active ? "bg-[var(--color-pastel-mint)] text-primary" : "text-ink hover:bg-surface"
                        }`}
                      >
                        <span aria-hidden="true" className="shrink-0">{item.icon}</span>
                        <span className="min-w-0">
                          <span className="block truncate text-base leading-tight font-medium">{label}</span>
                          <span className="block truncate text-sm leading-tight text-ink-muted">{routeDetail(item.name)}</span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </div>
  );
}

export interface MobileNavProps {
  readonly pathname: string;
  readonly isHindi?: boolean;
  /** Controlled sheet state; omit for internal state. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/** Docked mobile bottom bar (below `md`) with a Menu button opening the full menu sheet. */
export function MobileNav({ pathname, isHindi = false, open, onOpenChange }: MobileNavProps): React.JSX.Element {
  const [internalOpen, setInternalOpen] = useState(false);
  const menuOpen = open ?? internalOpen;
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const closeMenu = () => {
    setOpen(false);
    menuButtonRef.current?.focus();
  };

  const menuLabel = isHindi ? "मेनू" : "Menu";

  return (
    <>
      <nav
        aria-label={isHindi ? "प्राथमिक" : "Primary mobile"}
        className="z-30 shrink-0 border-t border-border/25 bg-canvas/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <div className="mx-auto grid max-w-md grid-cols-5 gap-2 px-2">
          {MOBILE_PRIMARY.map((item) => {
            const href = routePath(item.name);
            const active = isNavActive(pathname, href);
            const label = isHindi && item.labelHi !== undefined ? item.labelHi : item.labelEn;
            return (
              <Link
                key={item.name}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-xs leading-tight font-medium tracking-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active ? "font-semibold text-primary" : "text-ink-muted hover:text-ink"
                }`}
              >
                {active ? <span aria-hidden="true" className="absolute inset-x-4 top-0 h-0.5 rounded-full bg-primary" /> : null}
                {item.icon}
                <span className="w-full truncate text-center">{label}</span>
              </Link>
            );
          })}
          <button
            ref={menuButtonRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            aria-controls="mobile-menu-sheet"
            onClick={() => setOpen(!menuOpen)}
            className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-xs leading-tight font-medium tracking-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              menuOpen ? "font-semibold text-primary" : "text-ink-muted hover:text-ink"
            }`}
          >
            <List {...iconProps} />
            <span className="w-full truncate text-center">{menuLabel}</span>
          </button>
        </div>
      </nav>
      {menuOpen ? <MenuSheet pathname={pathname} isHindi={isHindi} onClose={closeMenu} /> : null}
    </>
  );
}
