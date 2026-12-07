import type { ButtonHTMLAttributes } from "react";
import type { SuiteStepKind } from "@shared/types";

type ButtonVariant = "primary" | "secondary" | "ghost" | "active";
type ButtonSize = "sm" | "md";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "border border-moss bg-moss text-[#fdfbf7] hover:bg-moss-deep",
  secondary: "border border-border-control bg-surface text-ink hover:bg-surface-2",
  ghost: "border border-transparent text-ink-muted hover:bg-surface-2 hover:text-ink",
  active: "border border-moss/60 bg-moss-soft text-moss hover:bg-moss-soft",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "min-h-7 gap-1.5 rounded-[6px] px-2.5 py-1 text-[0.8125rem]",
  md: "min-h-9 gap-2 rounded-[7px] px-3.5 py-1.5 text-[0.875rem]",
};

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...props}
    />
  );
}

export function IconButton({
  className = "",
  label,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex min-h-7 min-w-7 items-center justify-center rounded-[6px] text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-40 ${className}`}
      {...props}
    />
  );
}

export function Meter({
  label,
  value,
  percent,
  warning = false,
  detail,
  className = "",
}: {
  label: string;
  value: string;
  percent: number | null;
  warning?: boolean;
  detail?: string;
  className?: string;
}) {
  const width = Math.max(0, Math.min(100, percent ?? 0));
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="eyebrow">{label}</span>
        {detail ? <span className="truncate font-mono text-[0.75rem] text-ink-faint">{detail}</span> : null}
      </div>
      <div
        className={`mt-1 flex items-center gap-1 truncate font-mono text-[0.8125rem] tabular-nums ${warning ? "font-medium text-ember" : "text-ink"}`}
        title={value}
      >
        {warning ? (
          <span aria-hidden="true" className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-ember/50 text-[10px] leading-none">
            !
          </span>
        ) : null}
        <span className="truncate">{value}</span>
        {warning ? <span className="visually-hidden"> (high)</span> : null}
      </div>
      <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-line-soft">
        <div
          className={`h-full rounded-full transition-[width,background-color] duration-500 ease-out ${warning ? "bg-ember" : "bg-moss"}`}
          style={{ width: `${width}%` }}
        />
      </div>
    </div>
  );
}

const KIND_STYLES: Record<SuiteStepKind, string> = {
  coding: "text-moss",
  reasoning: "text-ink-muted",
  "tool-call": "text-ember",
  custom: "text-ink-muted",
  calibration: "text-moss",
};

export function KindChip({ kind, className = "" }: { kind: SuiteStepKind; className?: string }) {
  return <span className={`font-mono text-[0.75rem] font-medium whitespace-nowrap ${KIND_STYLES[kind]} ${className}`}>{kind}</span>;
}

export function StatusDot({
  tone,
  pulse = false,
  className = "",
}: {
  tone: "moss" | "ember" | "muted" | "line";
  pulse?: boolean;
  className?: string;
}) {
  const colors = {
    moss: "bg-moss",
    ember: "bg-ember",
    muted: "bg-ink-faint",
    line: "bg-line-strong",
  };
  return (
    <span
      className={`inline-block h-1.5 w-1.5 rounded-full ${colors[tone]} ${pulse ? "animate-pulse-soft" : ""} ${className}`}
    />
  );
}
