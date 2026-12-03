import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CloseIcon } from "./Icons";

type ToastTone = "info" | "success" | "error";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => undefined);

let nextToastId = 1;
const AUTO_DISMISS_MS = 4200;

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: number) => void;
}) {
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback(() => {
    if (toast.tone === "error" || pausedRef.current) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      onDismiss(toast.id);
    }, AUTO_DISMISS_MS);
  }, [clearTimer, onDismiss, toast.id, toast.tone]);

  useEffect(() => {
    startTimer();
    return clearTimer;
  }, [clearTimer, startTimer]);

  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => {
        pausedRef.current = true;
        clearTimer();
      }}
      onMouseLeave={() => {
        pausedRef.current = false;
        startTimer();
      }}
      onFocusCapture={() => {
        pausedRef.current = true;
        clearTimer();
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          pausedRef.current = false;
          startTimer();
        }
      }}
      className={`pointer-events-auto flex items-start gap-2.5 rounded-[8px] border bg-surface px-3.5 py-2.5 text-[0.8125rem] leading-5 shadow-[0_8px_24px_rgba(24,26,24,0.08)] motion-safe:animate-fade-rise ${
        toast.tone === "error"
          ? "border-ember/40 text-ember"
          : toast.tone === "success"
            ? "border-moss/30 text-ink"
            : "border-line text-ink"
      }`}
    >
      <span className="min-w-0 flex-1">{toast.message}</span>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
        className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-[4px] text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
      >
        <CloseIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const regionRef = useRef<HTMLDivElement | null>(null);

  const dismiss = useCallback((id: number): void => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback((message: string, tone: ToastTone = "info"): void => {
    const id = nextToastId++;
    setToasts((current) => [...current.slice(-2), { id, message, tone }]);
  }, []);

  useEffect(() => {
    const element = regionRef.current;
    if (!element || typeof element.showPopover !== "function") return;
    if (toasts.length > 0) {
      if (!element.matches(":popover-open")) {
        try {
          element.showPopover();
        } catch {
          // Ignore if already open or detached.
        }
      }
    } else if (element.matches(":popover-open")) {
      try {
        element.hidePopover();
      } catch {
        // Ignore if already closed.
      }
    }
  }, [toasts.length]);

  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        ref={regionRef}
        {...({ popover: "manual" } as Record<string, string>)}
        role="region"
        aria-label="Notifications"
        aria-live="polite"
        style={{ inset: "auto 1rem 1rem auto", margin: 0 }}
        className="pointer-events-none fixed z-50 m-0 flex w-[min(340px,calc(100vw-2rem))] flex-col gap-2 overflow-visible border-0 bg-transparent p-0"
      >
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): (message: string, tone?: ToastTone) => void {
  return useContext(ToastContext);
}