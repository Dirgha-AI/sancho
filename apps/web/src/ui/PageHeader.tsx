import type { ReactNode } from "react";
import { ArrowLeft } from "@phosphor-icons/react";

export interface PageHeaderProps {
  readonly eyebrow?: string;
  readonly title: string;
  readonly description?: string;
  readonly back?: string;
  readonly backLabel?: string;
  readonly icon?: ReactNode;
}

/** Consistent page header used across subpages: optional back, icon chip, eyebrow, display title. */
export function PageHeader({ eyebrow, title, description, back, backLabel = "Back", icon }: PageHeaderProps): React.JSX.Element {
  return (
    <header className="grid gap-3">
      {back ? (
        <a href={back} className="press inline-flex w-fit items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium shadow-soft hover:bg-muted">
          <ArrowLeft size={16} weight="bold" aria-hidden="true" /> {backLabel}
        </a>
      ) : null}
      <div className="flex items-center gap-3">
        {icon ? <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">{icon}</div> : null}
        <div className="min-w-0">
          {eyebrow ? <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-primary">{eyebrow}</p> : null}
          <h1 className="text-balance font-display text-2xl font-semibold leading-tight sm:text-3xl">{title}</h1>
        </div>
      </div>
      {description ? <p className="max-w-2xl text-pretty leading-relaxed text-muted-foreground">{description}</p> : null}
    </header>
  );
}