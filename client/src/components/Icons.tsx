import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

export function SprigMark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 21V6.4" />
      <path d="M12 14.6C12 11 9.4 8.2 5.9 8.2c0 3.6 2.6 6.4 6.1 6.4Z" />
      <path d="M12 17.4c0-2.9 2.1-5.1 5.4-5.1 0 2.9-2.1 5.1-5.4 5.1Z" />
      <path d="M12 9.8c-.8-1.5-.3-3.1 1.3-4 .8 1.5.3 3.1-1.3 4Z" />
    </svg>
  );
}

export function PlayIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="currentColor" aria-hidden="true">
      <path d="M4.6 3.1c0-.6.66-.98 1.18-.66l7.1 4.4a.78.78 0 0 1 0 1.32l-7.1 4.4A.78.78 0 0 1 4.6 11.9V3.1Z" />
    </svg>
  );
}

export function StopIcon({ className = "h-3 w-3" }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="currentColor" aria-hidden="true">
      <rect x="3.6" y="3.6" width="8.8" height="8.8" rx="1.1" />
    </svg>
  );
}

export function PinIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7.2 3.2h5.6l-.8 4 2.4 2.5H5.6l2.4-2.5-.8-4Z" />
      <path d="M10 9.7V17" />
    </svg>
  );
}

export function DownloadIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 3v9" />
      <path d="m6.5 8.5 3.5 3.5 3.5-3.5" />
      <path d="M4 14v2.2c0 .44.36.8.8.8h10.4c.44 0 .8-.36.8-.8V14" />
    </svg>
  );
}

export function CopyIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="7" y="7" width="9" height="9" rx="1.4" />
      <path d="M13 7V5.4A1.4 1.4 0 0 0 11.6 4H5.4A1.4 1.4 0 0 0 4 5.4v6.2A1.4 1.4 0 0 0 5.4 13H7" />
    </svg>
  );
}

export function RefreshIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 5.5v4h-4" />
      <path d="M15.4 9.5a5.5 5.5 0 1 0-1.2 4.6" />
    </svg>
  );
}

export function ChevronIcon({ className = "h-3 w-3" }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

export function ArrowUpIcon({ className = "h-3 w-3" }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 12V4" />
      <path d="m4.5 7.5 3.5-3.5 3.5 3.5" />
    </svg>
  );
}

export function ArrowDownIcon({ className = "h-3 w-3" }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 4v8" />
      <path d="m4.5 8.5 3.5 3.5 3.5-3.5" />
    </svg>
  );
}

export function CloseIcon({ className = "h-3.5 w-3.5" }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m4 4 8 8" />
      <path d="m12 4-8 8" />
    </svg>
  );
}
