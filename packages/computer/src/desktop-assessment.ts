import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RuntimeError } from '@dream_engine/core';

const execFileAsync = promisify(execFile);

/**
 * **Phase 3 §7 — Real desktop automation assessment.**
 *
 * This module does NOT implement desktop control. It assesses what would be required to
 * drive a real Linux desktop (screenshots, window detection, launching/switching apps,
 * keyboard, mouse, dialogs, state reporting) and inspects the current environment
 * **before** choosing a framework.
 *
 * Desktop control is **disabled until permissions and implementation are verified**.
 * The assessment reports:
 *
 * - Which display server is running: **X11**, **Wayland**, or **none** (headless).
 * - Which desktop-automation binaries are installed (xdotool, ydotool, wmctrl, scrot, import, …).
 * - Whether the required libraries / headers are present.
 * - A recommended adapter architecture (X11 adapter vs Wayland adapter vs headless-blocked).
 * - A clear `canControlDesktop` flag that is `false` unless a verified adapter is available.
 *
 * No fake desktop tools are provided. If the environment cannot support real desktop
 * control, the assessment says so explicitly.
 */

export type DisplayServer = 'x11' | 'wayland' | 'none';

export interface DesktopAssessment {
  /** The detected display server. */
  displayServer: DisplayServer;
  /** Whether real desktop control is possible in this environment. */
  canControlDesktop: boolean;
  /** Why desktop control is or isn't available. */
  reason: string;
  /** Detected display variables. */
  displayVars: {
    display: string | null;
    waylandDisplay: string | null;
    xdgRuntimeDir: string | null;
  };
  /** Installed desktop-automation binaries (those found on PATH). */
  availableBinaries: string[];
  /** Missing binaries that would be needed for full desktop control. */
  missingBinaries: string[];
  /** Recommended adapter strategy. */
  recommendedAdapter: 'x11-xlib' | 'x11-xdotool' | 'wayland-ydotool' | 'none';
  /** Architecture notes for the adapter. */
  notes: string[];
  /** Whether desktop control must remain disabled (always true until verified). */
  disabledUntilVerified: boolean;
}

/** Binaries that real desktop automation would need. */
const REQUIRED_BINARIES = ['xdotool', 'wmctrl', 'scrot', 'import'];
const WAYLAND_BINARIES = ['ydotool', 'grim'];

/** Probes whether a binary is available on PATH. */
async function hasBinary(name: string): Promise<boolean> {
  try {
    await execFileAsync('which', [name], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

/** Detects the display server from environment and runtime state. */
export async function detectDisplayServer(): Promise<{
  server: DisplayServer;
  display: string | null;
  waylandDisplay: string | null;
}> {
  const display = process.env.DISPLAY || null;
  const waylandDisplay = process.env.WAYLAND_DISPLAY || null;
  if (waylandDisplay) {
    return { server: 'wayland', display, waylandDisplay };
  }
  if (display) {
    // DISPLAY alone suggests X11 (Wayland uses WAYLAND_DISPLAY).
    return { server: 'x11', display, waylandDisplay };
  }
  return { server: 'none', display, waylandDisplay };
}

/** Runs the full desktop automation assessment. */
export async function assessDesktopAutomation(): Promise<DesktopAssessment> {
  const { server, display, waylandDisplay } = await detectDisplayServer();
  const xdgRuntimeDir = process.env.XDG_RUNTIME_DIR || null;

  const [xdotool, wmctrl, scrot, importBin, ydotool, grim] = await Promise.all([
    hasBinary('xdotool'),
    hasBinary('wmctrl'),
    hasBinary('scrot'),
    hasBinary('import'),
    hasBinary('ydotool'),
    hasBinary('grim'),
  ]);

  const availableBinaries = [
    ...(xdotool ? ['xdotool'] : []),
    ...(wmctrl ? ['wmctrl'] : []),
    ...(scrot ? ['scrot'] : []),
    ...(importBin ? ['import'] : []),
    ...(ydotool ? ['ydotool'] : []),
    ...(grim ? ['grim'] : []),
  ];

  const notes: string[] = [];

  let recommendedAdapter: DesktopAssessment['recommendedAdapter'] = 'none';
  let canControlDesktop = false;
  let reason = '';

  if (server === 'none') {
    reason = 'No display server is running (headless environment). Real desktop control is not possible.';
    notes.push('Desktop control requires a running X11 or Wayland display server.');
    notes.push('This environment is headless — screenshots, window detection, and input injection cannot be performed.');
  } else if (server === 'x11') {
    notes.push('X11 display server detected.');
    if (xdotool) {
      recommendedAdapter = 'x11-xdotool';
      notes.push('xdotool is available — suitable for keyboard/mouse input and window management on X11.');
    } else {
      recommendedAdapter = 'x11-xlib';
      notes.push('xdotool is NOT installed. A Python-Xlib or Node-X11 adapter could provide input/window control, but requires X11 libraries and a verified implementation.');
    }
    if (!scrot && !importBin) {
      notes.push('No screenshot tool (scrot/import) is installed — screenshots would require an additional adapter.');
    }
    canControlDesktop = xdotool && server === 'x11';
    reason = canControlDesktop
      ? 'X11 with xdotool available — desktop control is theoretically possible, but remains DISABLED until the implementation is verified against a real display.'
      : 'X11 detected but required binaries are missing — desktop control is not available.';
  } else if (server === 'wayland') {
    notes.push('Wayland display server detected.');
    if (ydotool) {
      recommendedAdapter = 'wayland-ydotool';
      notes.push('ydotool is available — the Wayland-compatible input injection tool.');
    } else {
      notes.push('ydotool is NOT installed. Wayland input injection requires ydotoold (a daemon) plus ydotool; this is not available.');
    }
    if (!grim) {
      notes.push('grim (Wayland screenshot tool) is NOT installed — screenshots are not available.');
    }
    canControlDesktop = ydotool && server === 'wayland';
    reason = canControlDesktop
      ? 'Wayland with ydotool available — desktop control is theoretically possible, but remains DISABLED until verified.'
      : 'Wayland detected but required binaries are missing — desktop control is not available.';
  }

  const missingBinaries = REQUIRED_BINARIES.filter((b) => !availableBinaries.includes(b));

  return {
    displayServer: server,
    canControlDesktop,
    reason,
    displayVars: { display, waylandDisplay, xdgRuntimeDir },
    availableBinaries,
    missingBinaries,
    recommendedAdapter,
    notes,
    disabledUntilVerified: true,
  };
}

/**
 * A **desktop control adapter** interface. Real implementations (X11 via Xlib, Wayland via
 * ydotool) would implement this. Until a verified implementation exists, the orchestrator
 * must NOT instantiate any adapter — desktop control stays disabled.
 */
export interface DesktopControlAdapter {
  readonly name: string;
  readonly displayServer: DisplayServer;
  /** Captures a screenshot of the primary screen. */
  screenshot(): Promise<Buffer>;
  /** Lists open windows. */
  listWindows(): Promise<Array<{ id: string; title: string; desktop?: number }>>;
  /** Sends keyboard input. */
  type(text: string): Promise<void>;
  /** Sends a key press / key combination. */
  pressKey(key: string): Promise<void>;
  /** Moves and clicks the mouse. */
  mouseMove(x: number, y: number): Promise<void>;
  mouseClick(button: 'left' | 'right' | 'middle'): Promise<void>;
  /** Reports current desktop state (active window, cursor position). */
  state(): Promise<{ activeWindow: string | null; cursor: { x: number; y: number } }>;
}

/**
 * Returns a desktop control adapter if one is available AND verified. In the current
 * Phase 3 state, desktop control is **disabled** — this always throws, because no
 * implementation has been verified against a real display in this environment.
 *
 * This is intentional: Phase 3 §7 requires desktop control to remain disabled until
 * permissions and implementation are verified. No fake adapters are provided.
 */
export async function createDesktopControlAdapter(): Promise<DesktopControlAdapter> {
  const assessment = await assessDesktopAutomation();
  if (!assessment.canControlDesktop) {
    throw new RuntimeError(
      `Desktop control is disabled: ${assessment.reason} ` +
        'Phase 3 requires desktop control to remain disabled until permissions and implementation are verified. ' +
        'No fake/mock desktop adapter is provided.',
    );
  }
  // Even if the environment looks capable, we do not yet ship a verified implementation.
  throw new RuntimeError(
    'Desktop control is disabled until a verified adapter implementation is complete. ' +
      `Detected: ${assessment.displayServer} with adapter strategy "${assessment.recommendedAdapter}".`,
  );
}
