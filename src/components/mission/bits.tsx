import type { ReactNode } from "react";
import { markKind, markLabel, type Freshness, type Origin } from "@/lib/mission/model";
import { cn } from "@/lib/utils";

export function SourceMark({ origin, freshness }: { origin: Origin; freshness: Freshness }) {
  return (
    <span className="source" data-kind={markKind(origin, freshness)}>
      <span className="source-dot" aria-hidden />
      {markLabel(origin, freshness)}
    </span>
  );
}

export function PageIntro({
  kicker,
  title,
  lede,
  action,
}: {
  kicker: string;
  title: string;
  lede: string;
  action?: ReactNode;
}) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="max-w-3xl">
        <p className="font-mono text-xs tracking-wide text-subtle uppercase">{kicker}</p>
        <h1 className="mt-1 text-2xl font-medium tracking-tight">{title}</h1>
        <p className="mt-2 text-sm text-muted">{lede}</p>
      </div>
      {action}
    </header>
  );
}

export function TruthBanner({ mode }: { mode: "demo" | "actual" }) {
  return (
    <p className="mb-4 rounded-2xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
      {mode === "demo" ? (
        <>
          <span className="font-medium text-fg">Demonstration profile. </span>
          No collector is connected. Figures marked simulated are illustrations, not readings from
          your machines. The Lenovo server stays not provisioned even in this view.
        </>
      ) : (
        <>
          <span className="font-medium text-fg">Actual. </span>
          Figures appear only after an authenticated collector posts them. Missing sensors stay blank.
          Records you typed are kept. Demonstration numbers are hidden in this profile.
        </>
      )}
    </p>
  );
}

export function Panel({
  title,
  extra,
  children,
  className,
}: {
  title: string;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-3xl border border-border bg-surface p-4 shadow-card", className)}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <h2 className="text-sm font-medium">{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}

export function Metric({
  label,
  value,
  unit,
  detail,
}: {
  label: string;
  value: string;
  unit?: string;
  detail?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-subtle">{label}</div>
      <div className="mt-1 font-mono text-lg tabular-nums tracking-tight">
        {value}
        {unit ? <span className="ml-1 text-xs text-muted">{unit}</span> : null}
      </div>
      {detail ? <p className="mt-1 text-xs text-muted">{detail}</p> : null}
    </div>
  );
}

export function Bar({ value }: { value: number | null }) {
  const width = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className="mc-bar mt-2 h-1.5 rounded-full bg-surface-2" aria-hidden>
      <span className="block h-1.5 rounded-full bg-accent" style={{ width: `${width}%` }} />
    </div>
  );
}

export function FieldError({ children }: { children: string | null }) {
  if (!children) return null;
  return <p className="text-xs text-bad">{children}</p>;
}

export function formatWhen(at: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}
