import { bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core/language/registry";
import { Warning } from "@phosphor-icons/react";
import type * as React from "react";
import { useEffect } from "react";
import { CATALOGS } from "@/i18n/catalogs";
import { useCatalogReady } from "@/i18n/useCatalog";
import type { StringKey } from "@/i18n/catalog";
import { loadScriptFont } from "@/i18n/fonts";
import { applyTextSize } from "@/i18n/prefs";
import { applyDocumentLanguage, resolveString, type ResolvedString } from "@/i18n/resolve";
import { Badge } from "@/ui/badge";
import { BigChoice, type ChoiceValue } from "@/ui/BigChoice";
import { Button } from "@/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/ui/dialog";
import { Progress } from "@/ui/progress";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/ui/sheet";
import { StatusBanner, type BannerState } from "@/ui/StatusBanner";
import { TierBadge } from "@/ui/TierBadge";
import { ToastProvider, ToastRegion, useToastManager } from "@/ui/toast";
import { galleryHref, GALLERY_LANGUAGES, type GalleryOptions } from "./route";

export interface DesignGalleryProps {
  readonly options: GalleryOptions;
}

/** Logs a missing key in development builds only. The message names the key and tag, never a string value. */
function logMissing(key: string, tag: string): void {
  if (import.meta.env.DEV) {
    console.warn(`missing string ${key} for ${tag}`);
  }
}

const CLINICAL_KEYS = ["consent.intro", "redflag.intro", "medicine.intro"] as const;
const BANNER_STATES: readonly BannerState[] = ["offline", "pending", "sent", "emergency"];

/**
 * The /design page. It shows every design-system component for one language, theme, text size and
 * stretch setting, so screenshots and audits can cover all 16 configurations. The route is loaded only in
 * development and e2e builds (see App.tsx).
 */
export default function DesignGallery({ options }: DesignGalleryProps): React.JSX.Element {
  const entry = lookupLanguage(bundledRegistry, options.lang);

  useEffect(() => {
    const root = document.documentElement;
    applyDocumentLanguage(root, entry);
    root.setAttribute("data-theme", options.theme);
    applyTextSize(root, options.text === "large");
    void loadScriptFont(entry.script);
  }, [entry, options.theme, options.text]);

  return (
    <ToastProvider>
      <GalleryBody entry={entry} options={options} />
    </ToastProvider>
  );
}

function GalleryBody({ entry, options }: { readonly entry: LanguageEntry; readonly options: GalleryOptions }) {
  useCatalogReady(entry.bcp47);
  const resolve = (key: StringKey): ResolvedString => resolveString(key, entry, bundledRegistry, CATALOGS, logMissing);
  const show = (key: StringKey): string => {
    const text = resolve(key).text;
    return options.stretch ? `${text} ${"m".repeat(Math.ceil(text.length * 0.4))}` : text;
  };
  const manager = useToastManager();

  const labels: Record<ChoiceValue, string> = {
    yes: show("choice.yes"),
    no: show("choice.no"),
    unsure: show("choice.unsure"),
    repeat: show("choice.repeat"),
    stop: show("choice.stop"),
  };
  const bannerMessages: Record<BannerState, string> = {
    offline: show("banner.offline"),
    pending: show("banner.pending"),
    sent: show("banner.sent"),
    emergency: show("banner.emergency"),
  };
  const drafted = resolve("choice.yes").draft;

  return (
    <main lang={entry.bcp47} dir={entry.dir} className="mx-auto grid max-w-md gap-6 p-4 wrap-anywhere">
      <h2 className="text-xl font-semibold">{show("gallery.title")}</h2>

      <section aria-labelledby="gallery-languages" className="grid gap-3">
        <h3 id="gallery-languages" className="text-base font-semibold">
          {entry.nativeName}
        </h3>
        <nav className="flex flex-wrap gap-2">
          {GALLERY_LANGUAGES.map((tag) => {
            const language = lookupLanguage(bundledRegistry, tag);
            const current = tag === options.lang;
            return (
              <a
                key={tag}
                href={galleryHref({ ...options, lang: tag })}
                aria-current={current ? "page" : undefined}
                lang={language.bcp47}
                className="inline-flex min-h-14 min-w-14 items-center justify-center rounded-xl border border-boundary px-4 text-action underline focus-visible:ring-4 focus-visible:ring-focus focus-visible:outline-none"
              >
                {language.nativeName}
              </a>
            );
          })}
        </nav>
        <TierBadge tier={entry.tier} label={show(`tier.${entry.tier}` as StringKey)} />
      </section>

      <section aria-label="Answers" className="grid gap-3">
        {drafted ? (
          <div>
            <Badge variant="outline" className="h-auto whitespace-normal wrap-anywhere py-0.5">{show("notice.draft")}</Badge>
          </div>
        ) : null}
        <BigChoice labels={labels} onChoose={() => undefined} />
      </section>

      <section aria-label="Status" className="grid gap-3">
        {BANNER_STATES.map((state) => (
          <StatusBanner key={state} state={state} message={bannerMessages[state]} />
        ))}
      </section>

      <section aria-label="Clinical text" className="grid gap-3">
        {CLINICAL_KEYS.map((key) => {
          const result = resolve(key);
          return (
            <div key={key} className="grid gap-2">
              {result.text !== "" ? <p>{show(key)}</p> : null}
              {result.notReviewed ? (
                <p role="note" className="flex items-start gap-2 text-warning">
                  <Warning aria-hidden="true" size={22} weight="bold" className="mt-1 shrink-0" />
                  <span>{show("notice.notReviewed")}</span>
                </p>
              ) : null}
            </div>
          );
        })}
      </section>

      <section aria-label="Components" className="grid gap-4">
        <Card>
          <CardHeader>
            <CardTitle>{show("tier.full_voice")}</CardTitle>
            <CardDescription>{show("banner.pending")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <Progress value={60} aria-label={show("gallery.progress")} />
            <div>
              <Badge className="h-auto whitespace-normal wrap-anywhere py-0.5">{show("banner.sent")}</Badge>
            </div>
          </CardContent>
        </Card>

        <div aria-hidden="true" data-testid="motion-probe" className="duration-(--duration-base) h-2 rounded-full bg-action" />

        <div className="flex flex-wrap gap-3">
          <Button className="min-h-14 min-w-14 max-w-full h-auto whitespace-normal wrap-anywhere text-lg" size="lg" onClick={() => undefined}>
            {show("choice.yes")}
          </Button>
          <Button className="min-h-14 min-w-14 max-w-full h-auto whitespace-normal wrap-anywhere text-lg" size="lg" variant="outline" onClick={() => undefined}>
            {show("choice.no")}
          </Button>
        </div>

        <div className="flex flex-wrap gap-3">
          <Dialog>
            <DialogTrigger render={<Button className="min-h-14 min-w-14 max-w-full h-auto whitespace-normal wrap-anywhere text-lg" size="lg" variant="outline" />}>
              {show("gallery.dialog")}
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{show("gallery.title")}</DialogTitle>
                <DialogDescription>{show("banner.pending")}</DialogDescription>
              </DialogHeader>
            </DialogContent>
          </Dialog>

          <Sheet>
            <SheetTrigger render={<Button className="min-h-14 min-w-14 max-w-full h-auto whitespace-normal wrap-anywhere text-lg" size="lg" variant="outline" />}>
              {show("gallery.sheet")}
            </SheetTrigger>
            <SheetContent>
              <SheetHeader>
                <SheetTitle>{show("gallery.title")}</SheetTitle>
                <SheetDescription>{show("banner.pending")}</SheetDescription>
              </SheetHeader>
            </SheetContent>
          </Sheet>

          <Button
            className="min-h-14 min-w-14 max-w-full h-auto whitespace-normal wrap-anywhere text-lg"
            size="lg"
            onClick={() => manager.add({ title: show("banner.sent") })}
          >
            {show("gallery.toast")}
          </Button>
        </div>
      </section>

      <ToastRegion dismissLabel={show("toast.dismiss")} />
    </main>
  );
}
