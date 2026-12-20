/**
 * The screen for every route in `routes.ts`, plus the sub-paths that take an
 * id. One table, so a link can never point at a destination without a page.
 */
import { Suspense, lazy, type ReactNode } from "react";
import { matchClinicianRoute } from "../clinician/model/routes";
import { EmergencyPage } from "../pages/emergency";
import { HomePage } from "../pages/home";
// Reminders/Settings are lazy (size fix): non-home routes stay out of the
// initial bundle until rendered, matching every other non-home route.
const RemindersPage = lazy(() => import("../pages/reminders").then((page) => ({ default: page.RemindersPage })));
const SettingsPage = lazy(() => import("../pages/settings").then((page) => ({ default: page.SettingsPage })));
const DevicePage = lazy(() => import("../pages/device").then((page) => ({ default: page.DevicePage })));

// Clinician screens are lazy (size fix): the queue and case view are
// role-gated, so their review/approval model (and the core approval schemas it
// imports) must not sit in the initial bundle.
const ClinicianQueuePage = lazy(() => import("../pages/clinician").then((page) => ({ default: page.ClinicianQueuePage })));
const ClinicianCasePage = lazy(() => import("../pages/clinician").then((page) => ({ default: page.ClinicianCasePage })));

import { NotFound } from "./NotFound";
import { routePath, type RouteName } from "./routes";
import { googleCalendarEnabledFromBuildEnv } from "../appointments/googleCalendarFlag";

const CasesPage = lazy(() => import("../pages/cases").then((page) => ({ default: page.CasesPage })));
const ChatPage = lazy(() => import("../pages/chat").then((page) => ({ default: page.ChatPage })));
const ConsentPage = lazy(() => import("../pages/consent").then((page) => ({ default: page.ConsentPage })));
const PrivacyPage = lazy(() => import("../pages/privacy").then((page) => ({ default: page.PrivacyPage })));
const ConsultPage = lazy(() => import("../pages/consult").then((page) => ({ default: page.ConsultPage })));
{/* Intake/Voice standalone pages retired from navigation 2026-12-13 (owner: brutal focus — live chat is the front door). Routes alias to ChatPage below; components remain in pages/ for settings deep-links. */}
const ReceiptPage = lazy(() => import("../pages/receipt").then((page) => ({ default: page.ReceiptPage })));
const ResearchPage = lazy(() => import("../pages/research").then((page) => ({ default: page.ResearchPage })));
const DemoV5Page = lazy(() => import("../pages/demo-v5").then((page) => ({ default: page.DemoV5Page })));
const ExplainerPage = lazy(() => import("../pages/explainer").then((page) => ({ default: page.ExplainerPage })));
const CheckInPage = lazy(() => import("../pages/checkin").then((page) => ({ default: page.CheckInPage })));
const VoiceNotesPage = lazy(() => import("../pages/voice-notes").then((page) => ({ default: page.VoiceNotesPage })));
// Dual-surface pages are lazy (step 16 size fix): TraceViewer/DeveloperShell
// stay out of the initial bundle, matching every other non-home route.
const RegulatorPage = lazy(() => import("../pages/regulator").then((page) => ({ default: page.RegulatorPage })));
const DeveloperPage = lazy(() => import("../pages/developer").then((page) => ({ default: page.DeveloperPage })));
const ShowcasePage = lazy(() => import("../pages/showcase").then((page) => ({ default: page.ShowcasePage })));
// Family pages lazy for the same reason (step-12 size gate): screens + client
// stay out of the initial bundle until their route renders.
const FamilyPage = lazy(() => import("../pages/family").then((page) => ({ default: page.FamilyPage })));
const SharePage = lazy(() => import("../pages/share").then((page) => ({ default: page.SharePage })));
const ContributePage = lazy(() => import("../pages/contribute").then((page) => ({ default: page.ContributePage })));
// PR-6a: lazy so the Google chunk loads only when this route renders AND
// the build flag is on; flag-off renders NotFound without importing it.
const GoogleCalendarCallbackPage = lazy(() =>
  import("../settings/GoogleCalendarSection").then((page) => ({ default: page.GoogleCalendarCallbackScreen })),
);
const GOOGLE_CALENDAR_ENABLED = googleCalendarEnabledFromBuildEnv({
  VITE_GOOGLE_CALENDAR_ENABLED: import.meta.env.VITE_GOOGLE_CALENDAR_ENABLED,
});
/** Path must stay in sync with GOOGLE_CALENDAR_CALLBACK_PATH in settings/GoogleCalendarSection.tsx. */
export const GOOGLE_CALENDAR_CALLBACK_ROUTE = "/auth/google-callback";
const VoiceNoteNewPage = lazy(() => import("../pages/voice-notes").then((page) => ({ default: page.VoiceNoteNewPage })));
const VoiceNoteDetailPage = lazy(() => import("../pages/voice-notes").then((page) => ({ default: page.VoiceNoteDetailPage })));

const VOICE_NOTE_ID = /^\/voice-notes\/([^/]+)$/;
const CLINICIAN_CASE = /^\/clinician\/cases\/([^/]+)$/;

export interface ScreenContext {
  readonly pathname: string;
  readonly navigate: (path: string) => void;
  readonly languageTag: string;
}

function Loading({ label }: { readonly label: string }): React.JSX.Element {
  return <p role="status" className="mx-auto max-w-3xl px-4 py-10 text-sm text-muted-foreground">Loading {label}…</p>;
}

export const ROUTE_SCREENS: Readonly<Record<RouteName, (context: ScreenContext) => ReactNode>> = {
  home: () => <HomePage />,
  intake: ({ navigate, languageTag }) => <Suspense fallback={<Loading label="Sancho Consult" />}><ChatPage languageTag={languageTag} onClose={() => navigate(routePath("home"))} /></Suspense>,
  voice: ({ navigate, languageTag }) => <Suspense fallback={<Loading label="Sancho Consult" />}><ChatPage languageTag={languageTag} onClose={() => navigate(routePath("home"))} /></Suspense>,
  chat: ({ navigate, languageTag }) => <Suspense fallback={<Loading label="Sancho Consult" />}><ChatPage languageTag={languageTag} onClose={() => navigate(routePath("home"))} /></Suspense>,
  consult: ({ navigate, languageTag }) => <Suspense fallback={<Loading label="consult" />}><ConsultPage languageTag={languageTag} onClose={() => navigate(routePath("home"))} /></Suspense>,
  cases: ({ navigate }) => <Suspense fallback={<Loading label="saved cases" />}><CasesPage onBack={() => navigate(routePath("home"))} /></Suspense>,
  clinician: ({ navigate }) => <Suspense fallback={<Loading label="clinician inbox" />}><ClinicianQueuePage navigate={navigate} /></Suspense>,
  reminders: () => <Suspense fallback={<Loading label="reminders" />}><RemindersPage /></Suspense>,
  voiceNotes: ({ navigate }) => <Suspense fallback={<Loading label="voice notes" />}><VoiceNotesPage onNavigate={navigate} /></Suspense>,
  settings: () => <Suspense fallback={<Loading label="settings" />}><SettingsPage /></Suspense>,
  device: () => <Suspense fallback={<Loading label="shared phone" />}><DevicePage /></Suspense>,
  consent: ({ navigate }) => <Suspense fallback={<Loading label="permissions" />}><ConsentPage navigate={navigate} /></Suspense>,
  privacy: () => <Suspense fallback={<Loading label="privacy notice" />}><PrivacyPage /></Suspense>,
  receipt: () => <Suspense fallback={<Loading label="receipt" />}><ReceiptPage /></Suspense>,
  research: () => <Suspense fallback={<Loading label="research plan" />}><ResearchPage /></Suspense>,
  demoV5: () => <Suspense fallback={<Loading label="demo walkthrough" />}><DemoV5Page /></Suspense>,
  explainer: () => <Suspense fallback={<Loading label="your report explained" />}><ExplainerPage /></Suspense>,
  checkin: () => <Suspense fallback={<Loading label="warm check-in" />}><CheckInPage /></Suspense>,
  emergency: ({ navigate }) => <EmergencyPage onBack={() => navigate(routePath("chat"))} />,
  regulator: () => <Suspense fallback={<Loading label="regulator" />}><RegulatorPage /></Suspense>,
  developer: () => <Suspense fallback={<Loading label="developer" />}><DeveloperPage /></Suspense>,
  showcase: () => <Suspense fallback={<Loading label="showcase" />}><ShowcasePage /></Suspense>,
  family: () => <Suspense fallback={<Loading label="family" />}><FamilyPage /></Suspense>,
  share: () => <Suspense fallback={<Loading label="share" />}><SharePage /></Suspense>,
  contribute: () => <Suspense fallback={<Loading label="contribute" />}><ContributePage /></Suspense>,
};

interface DynamicScreen {
  readonly match: (pathname: string) => boolean;
  readonly render: (context: ScreenContext) => ReactNode;
}

/** Destinations that carry an id, matched after the static table. */
export const DYNAMIC_SCREENS: readonly DynamicScreen[] = [
  {
    // OAuth callback for Google Calendar sync (dark until the build flag
    // is on; the screen exchanges the code once, then returns to Settings).
    match: (pathname) => pathname === GOOGLE_CALENDAR_CALLBACK_ROUTE,
    render: ({ pathname, navigate }) =>
      GOOGLE_CALENDAR_ENABLED ? (
        <Suspense fallback={<Loading label="Google Calendar sign-in" />}>
          <GoogleCalendarCallbackPage navigate={navigate} />
        </Suspense>
      ) : (
        <NotFound pathname={pathname} />
      ),
  },
  {
    match: (pathname) => matchClinicianRoute(pathname)?.kind === "case",
    render: ({ pathname, navigate }) => {
      const id = CLINICIAN_CASE.exec(pathname)?.[1];
      if (id === undefined) return <NotFound pathname={pathname} />;
      return <Suspense fallback={<Loading label="case workspace" />}><ClinicianCasePage id={decodeURIComponent(id)} navigate={navigate} /></Suspense>;
    },
  },
  {
    match: (pathname) => pathname === "/voice-notes/new",
    render: ({ navigate }) => <Suspense fallback={<Loading label="voice note" />}><VoiceNoteNewPage onNavigate={navigate} /></Suspense>,
  },
  {
    match: (pathname) => VOICE_NOTE_ID.test(pathname) && pathname !== "/voice-notes/new",
    render: ({ pathname, navigate }) => {
      const id = VOICE_NOTE_ID.exec(pathname)?.[1];
      if (id === undefined) return <NotFound pathname={pathname} />;
      return <Suspense fallback={<Loading label="voice note" />}><VoiceNoteDetailPage id={decodeURIComponent(id)} onNavigate={navigate} /></Suspense>;
    },
  },
];
