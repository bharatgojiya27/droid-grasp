import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { device, policy, unsupported } from "./errors.ts";

export const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const RUN_DIR = join(PROJECT_ROOT, ".run");
export const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;

const PREFIX = process.env.PREFIX || "/data/data/com.termux/files/usr";
const SU = existsSync(join(PREFIX, "bin/su")) ? join(PREFIX, "bin/su") : "su";
const SYSTEM = "/system/bin";

export const KEYCODES: Record<string, number> = {
  back: 4,
  home: 3,
  recents: 187,
  appswitch: 187,
  menu: 82,
  enter: 66,
  return: 66,
  delete: 67,
  del: 67,
  forward_delete: 112,
  tab: 61,
  escape: 111,
  esc: 111,
  space: 62,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  move_home: 122,
  move_end: 123,
  page_up: 92,
  page_down: 93,
  volume_up: 24,
  volume_down: 25,
  volume_mute: 164,
  power: 26,
  wakeup: 224,
  sleep: 223,
  camera: 27,
  search: 84,
  notification: 83,
  play_pause: 85,
  media_next: 87,
  media_previous: 88,
  mute: 91,
  brightness_up: 221,
  brightness_down: 220,
};

function shQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function run(bin: string, args: string[], timeout = 20000): string {
  try {
    if (IS_ROOT) {
      return execFileSync(bin, args, {
        encoding: "utf8",
        timeout,
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    const command = [bin, ...args].map(shQuote).join(" ");
    return execFileSync(SU, ["-c", command], {
      encoding: "utf8",
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const err = error as { stderr?: Buffer | string; message?: string; status?: number };
    const stderr = err.stderr ? err.stderr.toString().trim() : "";
    const detail = stderr || err.message || "command failed";
    throw device(`${bin} failed: ${detail}`, { bin, args, status: err.status });
  }
}

export function ensureRunDir(): string {
  mkdirSync(RUN_DIR, { recursive: true });
  return RUN_DIR;
}

export function systemAvailable(name: string): boolean {
  return existsSync(join(SYSTEM, name));
}

export function getprop(prop: string): string {
  try {
    return run(join(SYSTEM, "getprop"), [prop], 5000).trim();
  } catch {
    return "";
  }
}

export interface DumpResult {
  xml: string;
  path: string;
  windowsMode: boolean;
}

export function dumpHierarchy(opts: { windows?: boolean; compressed?: boolean; timeout?: number } = {}): DumpResult {
  ensureRunDir();
  const path = join(RUN_DIR, "ui.xml");
  const timeout = opts.timeout ?? 25000;
  const compressed = opts.compressed ? ["--compressed"] : [];
  let windowsMode = opts.windows !== false;

  const clear = () => {
    try {
      unlinkSync(path);
    } catch {
      /* ignore */
    }
  };

  const attempt = (windows: boolean) => {
    const args = ["dump"];
    if (windows) args.push("--windows");
    args.push(...compressed, path);
    clear();
    const output = run(join(SYSTEM, "uiautomator"), args, timeout);
    if (!existsSync(path)) {
      throw device("uiautomator reported success but wrote no dump", {
        path,
        output: output.slice(0, 300),
      });
    }
  };

  try {
    attempt(windowsMode);
  } catch (error) {
    if (!windowsMode) throw error;
    windowsMode = false;
    attempt(false);
  }

  try {
    chmodSync(path, IS_ROOT ? 0o600 : 0o644);
  } catch {
    if (!IS_ROOT) {
      try {
        run(join(SYSTEM, "chmod"), ["644", path], 5000);
      } catch {
        /* ignore */
      }
    }
  }

  const xml = readFileSync(path, "utf8");
  if (!xml.includes("<hierarchy") && !xml.includes("<displays")) {
    throw device("uiautomator returned an unexpected dump", { path, head: xml.slice(0, 200) });
  }
  if (xml.includes("<displays")) windowsMode = true;
  return { xml, path, windowsMode };
}

export function screenSize(): { width: number; height: number; raw: string } {
  try {
    const raw = run(join(SYSTEM, "wm"), ["size"], 5000).trim();
    const overrides = [...raw.matchAll(/Override size:\s*(\d+)x(\d+)/g)];
    const physical = [...raw.matchAll(/Physical size:\s*(\d+)x(\d+)/g)];
    const hit = overrides[overrides.length - 1] ?? physical[physical.length - 1];
    if (!hit) return { width: 0, height: 0, raw };
    return { width: Number(hit[1]), height: Number(hit[2]), raw };
  } catch {
    return { width: 0, height: 0, raw: "" };
  }
}

export interface FocusInfo {
  package: string;
  activity: string;
  window: string;
  raw: string;
}

export function currentFocus(): FocusInfo {
  try {
    const raw = run(join(SYSTEM, "dumpsys"), ["window"], 10000);
    const focus = raw.match(/mCurrentFocus=Window\{[^}]*?\s([\w.]+)\/([\w.$]+)\}/);
    const focusedApp = raw.match(/mFocusedApp=ActivityRecord\{[^}]*?\s([\w.]+)\/([\w.$]+)/);
    const pkg = focus?.[1] ?? focusedApp?.[1] ?? "";
    const activity = focus?.[2] ?? focusedApp?.[2] ?? "";
    return { package: pkg, activity, window: focus?.[0] ?? "", raw };
  } catch {
    return { package: "", activity: "", window: "", raw: "" };
  }
}

export function isAwake(): boolean {
  try {
    const raw = run(join(SYSTEM, "dumpsys"), ["power"], 8000);
    return /mWakefulness=Awake/.test(raw);
  } catch {
    return false;
  }
}

export function isKeyguardShowing(): boolean {
  try {
    const raw = run(join(SYSTEM, "dumpsys"), ["window"], 10000);
    return /mDreamingLockscreen=true|mShowingLockscreen=true|KeyguardShowing=true/.test(raw);
  } catch {
    return false;
  }
}

export function inputTap(x: number, y: number): void {
  run(join(SYSTEM, "input"), ["tap", String(Math.round(x)), String(Math.round(y))], 10000);
}

export function inputSwipe(x1: number, y1: number, x2: number, y2: number, duration = 300): void {
  run(
    join(SYSTEM, "input"),
    ["swipe", String(Math.round(x1)), String(Math.round(y1)), String(Math.round(x2)), String(Math.round(y2)), String(Math.round(duration))],
    15000,
  );
}

export function inputLongPress(x: number, y: number, duration = 800): void {
  inputSwipe(x, y, x, y, duration);
}

export function inputKey(key: string, times = 1): void {
  const code = KEYCODES[key.toLowerCase()] ?? (/^\d+$/.test(key) ? Number(key) : undefined);
  if (code === undefined) {
    throw usageKey(key);
  }
  for (let i = 0; i < Math.max(1, times); i++) {
    run(join(SYSTEM, "input"), ["keyevent", String(code)], 10000);
  }
}

function usageKey(key: string) {
  return unsupported(`unknown key "${key}"`, `known keys: ${Object.keys(KEYCODES).join(", ")}`);
}

export function inputText(value: string, force = false): void {
  if (!force && /[^\x20-\x7e]/.test(value)) {
    throw unsupported("input text is ASCII-only on this backend", "remove non-ASCII characters or pass --force to try anyway");
  }
  const escaped = value.replace(/ /g, "%s");
  run(join(SYSTEM, "input"), ["text", escaped], 15000);
}

export function screenshot(path: string): { path: string; bytes: number } {
  ensureRunDir();
  run(join(SYSTEM, "screencap"), ["-p", path], 20000);
  try {
    chmodSync(path, IS_ROOT ? 0o600 : 0o644);
  } catch {
    /* ignore */
  }
  const bytes = readFileSync(path).length;
  return { path, bytes };
}

export function listPackages(thirdParty = false): string[] {
  const args = ["list", "packages"];
  if (thirdParty) args.push("-3");
  const raw = run(join(SYSTEM, "pm"), args, 20000);
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("package:"))
    .map((line) => line.slice("package:".length))
    .sort();
}

export function resolveLauncherActivity(pkg: string): string {
  const raw = run(
    join(SYSTEM, "cmd"),
    ["package", "resolve-activity", "--brief", "-c", "android.intent.category.LAUNCHER", pkg],
    10000,
  );
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("/") && !line.startsWith("priority="));
  return lines[lines.length - 1] ?? "";
}

export function launchPackage(pkg: string): { package: string; component: string } {
  try {
    const raw = run(join(SYSTEM, "monkey"), ["-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], 15000);
    if (/No activities found|monkey aborted/i.test(raw)) {
      throw new Error(raw.trim());
    }
    return { package: pkg, component: "" };
  } catch {
    const component = resolveLauncherActivity(pkg);
    if (!component) {
      throw device(`could not resolve a launcher activity for ${pkg}`, { package: pkg });
    }
    run(join(SYSTEM, "am"), ["start", "-n", component], 15000);
    return { package: pkg, component };
  }
}

export function startActivity(component: string): void {
  run(join(SYSTEM, "am"), ["start", "-n", component], 15000);
}

export function openUri(uri: string): void {
  run(join(SYSTEM, "am"), ["start", "-a", "android.intent.action.VIEW", "-d", uri], 15000);
}

export function requireRootForWrite(): void {
  if (!IS_ROOT) {
    throw policy("this action needs root or an already-granted su", "run as root, or grant su to Termux");
  }
}
