/**
 * Every destination the app serves. A destination is a page module in `pages/`;
 * its path is computed from the page name, so a path cannot exist without a page.
 * Sub-paths (`/clinician/cases/:id`, `/voice-notes/:id`, `/voice-notes/new`) and
 * the dev-only `/design` gallery are matched separately in `screens.tsx`.
 */
interface PageDefinition {
  readonly name: string;
  readonly page: string;
  readonly label: string;
  readonly detail: string;
}

const PAGES = [
  { name: "home", page: "home", label: "Home", detail: "Your care overview." },
  { name: "intake", page: "intake", label: "Talk to Sancho", detail: "Describe a concern in your own words — live chat." },
  { name: "voice", page: "voice", label: "Voice chat", detail: "Speak your concern instead of tapping." },
  { name: "chat", page: "chat", label: "Sancho Consult", detail: "Ask a question and get a grounded answer." },
  { name: "consult", page: "consult", label: "Consult (same chat)", detail: "Open the consult chat from its own address." },
  { name: "cases", page: "cases", label: "Saved cases", detail: "Cases stored on this device." },
  { name: "clinician", page: "clinician", label: "Clinician queue", detail: "Review the demo case." },
  { name: "reminders", page: "reminders", label: "Reminders", detail: "What is due next." },
  { name: "voiceNotes", page: "voice-notes", label: "Voice notes", detail: "Recordings kept on this device." },
  { name: "settings", page: "settings", label: "Settings", detail: "Language, text size and permissions." },
  { name: "device", page: "device", label: "Shared phone", detail: "Lock, hand over and wipe a shared phone." },
  { name: "consent", page: "consent", label: "Permissions", detail: "Microphone, camera and cloud processing." },
  { name: "privacy", page: "privacy", label: "Privacy notice", detail: "What we collect, why, your rights and who to contact." },
  { name: "receipt", page: "receipt", label: "Verify receipt", detail: "Check a signed approval offline." },
  { name: "research", page: "research", label: "Research Plan", detail: "Your question, what would leave this device, and a labelled replay brief." },
  { name: "demoV5", page: "demo-v5", label: "Demo walkthrough", detail: "A scripted synthetic voice demo — not live AI." },
  { name: "explainer", page: "explainer", label: "Your report explained", detail: "Hear your approved report explained, step by step." },
  { name: "checkin", page: "checkin", label: "Warm check-in (demo)", detail: "A short spoken check-in with your care team." },
  { name: "emergency", page: "emergency", label: "Emergency help", detail: "What to do right now." },
  { name: "regulator", page: "regulator", label: "Regulator trace", detail: "Read-only trace viewer (role-gated)." },
  { name: "developer", page: "developer", label: "Developer shell", detail: "Read-only developer shell (role-gated)." },
  { name: "showcase", page: "showcase", label: "Platform showcase", detail: "Open developer showcase - no login, synthetic data." },
  { name: "family", page: "family", label: "Family", detail: "Your family members and their own records." },
  { name: "share", page: "share", label: "Sharing", detail: "Who can see parts of your information." },
  { name: "contribute", page: "contribute", label: "Contribute", detail: "Your three separate choices." },
] as const satisfies readonly PageDefinition[];

export type RouteName = (typeof PAGES)[number]["name"];

export interface Route {
  readonly name: RouteName;
  readonly page: string;
  readonly path: string;
  readonly label: string;
  readonly detail: string;
}

const ROOT = "/";

/** The page named home is the root; every other page lives at its own name. */
function pathFor(page: string): string {
  return page === "home" ? ROOT : `${ROOT}${page}`;
}

export const ROUTES: readonly Route[] = PAGES.map((entry) => ({
  name: entry.name,
  page: entry.page,
  path: pathFor(entry.page),
  label: entry.label,
  detail: entry.detail,
}));

export const HOME_ALIASES: ReadonlySet<string> = new Set(["", "/app", "/home", "/start"]);

/** `/app`, `/home` and `/start` are the same screen as `/`, so one path per destination is canonical. */
export function canonicalPath(pathname: string): string {
  return HOME_ALIASES.has(pathname) ? ROOT : pathname;
}

export function routePath(name: RouteName): string {
  const route = ROUTES.find((candidate) => candidate.name === name);
  if (route === undefined) throw new Error(`Unknown route: ${name}`);
  return route.path;
}

/** The static route this pathname belongs to, or null when it is a sub-path or unknown. */
export function matchRoute(pathname: string): Route | null {
  const path = canonicalPath(pathname);
  return ROUTES.find((route) => route.path === path) ?? null;
}
