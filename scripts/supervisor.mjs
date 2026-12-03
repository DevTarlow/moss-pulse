import { spawn } from "node:child_process";
import process from "node:process";

/** How long to let Ctrl+C'd children finish before relaying SIGTERM to them. */
const TERM_GRACE_MS = 4000;
/** Absolute deadline before stragglers are SIGKILLed and the launcher exits. */
const FORCE_EXIT_MS = 10_000;

/**
 * Supervise the child processes behind the `dev`, `demo` and e2e launchers.
 *
 * Ctrl+C is delivered by the terminal to the whole foreground process group, so
 * `tsx` and `vite` already receive SIGINT themselves. Relaying another signal
 * races tsx's own graceful shutdown: a second signal makes it SIGKILL the API
 * server mid-shutdown ("Previous process hasn't exited yet. Force killing...").
 * On SIGINT we therefore only wait for the children, and escalate only if they
 * ignore it. A targeted SIGTERM (e.g. `kill <pid>`) still gets relayed.
 */
export function createSupervisor({ name, cwd = process.cwd(), log = console.error } = {}) {
  const children = [];
  let shuttingDown = false;
  let exitCode = 0;
  let escalateTimer = null;
  let forceTimer = null;

  function signalChildren(signal) {
    for (const entry of children) {
      if (entry.gone) continue;
      try {
        entry.child.kill(signal);
      } catch {
        // already gone
      }
    }
  }

  function finish() {
    clearTimeout(escalateTimer);
    clearTimeout(forceTimer);
    process.exit(exitCode);
  }

  function shutdown(code = 0, { relay = true } = {}) {
    if (shuttingDown) {
      // Second Ctrl+C: stop waiting for a graceful exit.
      signalChildren("SIGKILL");
      finish();
      return;
    }
    shuttingDown = true;
    exitCode = code;
    if (relay) signalChildren("SIGTERM");
    if (children.every((entry) => entry.gone)) {
      finish();
      return;
    }
    if (!relay) {
      escalateTimer = setTimeout(() => signalChildren("SIGTERM"), TERM_GRACE_MS);
      escalateTimer.unref?.();
    }
    forceTimer = setTimeout(() => {
      signalChildren("SIGKILL");
      finish();
    }, FORCE_EXIT_MS);
    forceTimer.unref?.();
  }

  function start(label, command, args, env = {}, options = {}) {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: "inherit",
      ...options,
    });
    const entry = { child, gone: false };
    children.push(entry);

    const markGone = () => {
      if (entry.gone) return;
      entry.gone = true;
      if (shuttingDown && children.every((item) => item.gone)) finish();
    };

    child.on("exit", (code, signal) => {
      markGone();
      if (shuttingDown) return;
      log(`[${name}] ${label} exited (${code ?? signal}).`);
      shutdown(code ?? 1);
    });
    child.on("error", (error) => {
      if (child.pid !== undefined) return;
      markGone();
      log(`[${name}] ${label} could not start: ${error.message}`);
      if (shuttingDown) {
        if (children.every((item) => item.gone)) finish();
      } else {
        shutdown(1);
      }
    });

    return child;
  }

  process.on("SIGINT", () => shutdown(0, { relay: false }));
  process.on("SIGTERM", () => shutdown(0));
  process.on("exit", () => signalChildren("SIGTERM"));

  return { start, shutdown };
}
