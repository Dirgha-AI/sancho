/**
 * The screen for every route in `routes.ts`, plus the sub-paths that take an
 * id. One table, so a link can never point at a destination without a page.
 */
import { Suspense, lazy, type ReactNode } from "react";
import { matchClinicianRoute } from "../clinician/model/routes";
import { ClinicianCasePage, ClinicianQueuePage } from "../pages/clinician";
import { EmergencyPage } from "../pages/emergency";
import { HomePage } from "../pages/home";
import { RemindersPage } from "../pages/reminders";
import { SettingsPage } from "../pages/settings";
import { NotFound } from "./NotFound";
import { routePath, type RouteName } from "./routes";

const CasesPage = lazy(() => import("../pages/cases").then((page) => ({ default: page.CasesPage })));
const ChatPage = lazy(() => import("../pages/chat").then((page) => ({ default: page.ChatPage })));
const ConsentPage = lazy(() => import("../pages/consent").then((page) => ({ default: page.ConsentPage })));
const ConsultPage = lazy(() => import("../pages/consult").then((page) => ({ default: page.ConsultPage })));
const IntakePage = lazy(() => import("../pages/intake").then((page) => ({ default: page.IntakePage })));
const VoicePage = lazy(() => import("../pages/voice").then((page) => ({ default: page.VoicePage })));
const ReceiptPage = lazy(() => import("../pages/receipt").then((page) => ({ default: page.ReceiptPage })));
const ResearchPage = lazy(() => import("../pages/research").then((page) => ({ default: page.ResearchPage })));
const ExplainerPage = lazy(() => import("../pages/explainer").then((page) => ({ default: page.ExplainerPage })));
const CheckInPage = lazy(() => import("../pages/checkin").then((page) => ({ default: page.CheckInPage })));
const VoiceNotesPage = lazy(() => import("../pages/voice-notes").then((page) => ({ default: page.VoiceNotesPage })));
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
  intake: ({ navigate }) => <Suspense fallback={<Loading label="intake" />}><IntakePage onBack={() => navigate(routePath("home"))} /></Suspense>,
  voice: ({ navigate, languageTag }) => <Suspense fallback={<Loading label="voice" />}><VoicePage onNavigate={navigate} languageTag={languageTag} /></Suspense>,
  chat: ({ navigate, languageTag }) => <Suspense fallback={<Loading label="Sancho Consult" />}><ChatPage languageTag={languageTag} onClose={() => navigate(routePath("home"))} /></Suspense>,
  consult: ({ navigate, languageTag }) => <Suspense fallback={<Loading label="consult" />}><ConsultPage languageTag={languageTag} onClose={() => navigate(routePath("home"))} /></Suspense>,
  cases: ({ navigate }) => <Suspense fallback={<Loading label="saved cases" />}><CasesPage onBack={() => navigate(routePath("home"))} /></Suspense>,
  clinician: ({ navigate }) => <ClinicianQueuePage navigate={navigate} />,
  reminders: () => <RemindersPage />,
  voiceNotes: ({ navigate }) => <Suspense fallback={<Loading label="voice notes" />}><VoiceNotesPage onNavigate={navigate} /></Suspense>,
  settings: () => <SettingsPage />,
  consent: ({ navigate }) => <Suspense fallback={<Loading label="permissions" />}><ConsentPage navigate={navigate} /></Suspense>,
  receipt: () => <Suspense fallback={<Loading label="receipt" />}><ReceiptPage /></Suspense>,
  research: () => <Suspense fallback={<Loading label="research plan" />}><ResearchPage /></Suspense>,
  explainer: () => <Suspense fallback={<Loading label="your report explained" />}><ExplainerPage /></Suspense>,
  checkin: () => <Suspense fallback={<Loading label="warm check-in" />}><CheckInPage /></Suspense>,
  emergency: ({ navigate }) => <EmergencyPage onBack={() => navigate(routePath("intake"))} />,
};

interface DynamicScreen {
  readonly match: (pathname: string) => boolean;
  readonly render: (context: ScreenContext) => ReactNode;
}

/** Destinations that carry an id, matched after the static table. */
export const DYNAMIC_SCREENS: readonly DynamicScreen[] = [
  {
    match: (pathname) => matchClinicianRoute(pathname)?.kind === "case",
    render: ({ pathname, navigate }) => {
      const id = CLINICIAN_CASE.exec(pathname)?.[1];
      if (id === undefined) return <NotFound pathname={pathname} />;
      return <ClinicianCasePage id={decodeURIComponent(id)} navigate={navigate} />;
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
