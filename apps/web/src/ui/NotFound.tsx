import { Link } from "./router";
import { ROUTES } from "./routes";

export function NotFound({ pathname }: { readonly pathname: string }): React.JSX.Element {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-6 px-4 py-10 sm:px-6">
      <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-primary">Page not found</p>
      <div className="grid gap-3">
        <h1 className="text-balance text-4xl font-semibold leading-[1.05] sm:text-5xl">That page isn&rsquo;t part of this demo.</h1>
        <p className="max-w-xl text-pretty text-lg leading-relaxed text-muted-foreground">
          <span className="font-mono text-base">{pathname || "/"}</span> has no screen yet. Every working destination is listed below.
        </p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {ROUTES.map((route) => (
          <li key={route.path}>
            <Link href={route.path} className="group grid min-h-16 gap-1 rounded-2xl border border-border bg-card p-4 shadow-soft transition-colors hover:border-primary/40 hover:bg-muted">
              <span className="font-medium group-hover:text-primary">{route.label}</span>
              <span className="text-sm text-muted-foreground">{route.detail}</span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
