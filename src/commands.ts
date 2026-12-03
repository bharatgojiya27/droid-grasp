import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { parseArgs, flagString, flagBool, flagNumber } from "./args.ts";
import { usage, notFound, unsupported, asAppError } from "./errors.ts";
import { VERSION, fail } from "./envelope.ts";
import * as dev from "./device.ts";
import {
  buildSnapshot,
  writeState,
  readState,
  requireState,
  resolveRef,
  refKey,
  flatten,
  findNodeByLocator,
  type BuiltNode,
  type RefInfo,
  type SnapshotResult,
} from "./snapshot.ts";

export interface CommandResult {
  command: string;
  data: unknown;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function screenString(): string {
  const size = dev.screenSize();
  return size.width && size.height ? `${size.width}x${size.height}` : "";
}

function summarizeWindows(result: SnapshotResult) {
  return result.windows.map((window) => ({
    index: window.index,
    title: window.title,
    type: window.type,
    package: window.package,
    bounds: window.bounds,
    focused: window.focused,
    active: window.active,
    ref: window.ref,
  }));
}

function allNodes(result: SnapshotResult): BuiltNode[] {
  const seen = new Set<string>();
  const out: BuiltNode[] = [];
  for (const window of result.windows) {
    for (const node of flatten(window.tree)) {
      if (seen.has(node.ref_id)) continue;
      seen.add(node.ref_id);
      out.push(node);
    }
  }
  return out;
}

function findAcrossWindows(result: SnapshotResult, locator: RefInfo): BuiltNode | null {
  for (const window of result.windows) {
    const hit = findNodeByLocator(window.tree, result.refs, locator);
    if (hit) return hit;
  }
  return null;
}

function nodeView(node: BuiltNode, refs: Record<string, RefInfo>) {
  const key = refKey(node.ref_id);
  const info = refs[key];
  return {
    ref: node.ref_id,
    role: node.role,
    name: node.name ?? "",
    resource_id: node.resource_id ?? "",
    value: node.value ?? "",
    bounds: node.bounds,
    actions: node.actions ?? [],
    flags: node.flags ?? [],
    window: info?.window ?? null,
    clickable: info?.clickable ?? false,
    editable: info?.editable ?? false,
    scrollable: info?.scrollable ?? false,
  };
}

interface FindQuery {
  text?: string;
  id?: string;
  desc?: string;
  cls?: string;
  clickable?: boolean;
}

function matchesQuery(node: BuiltNode, refs: Record<string, RefInfo>, query: FindQuery): boolean {
  const key = refKey(node.ref_id);
  const info = refs[key];
  if (!info) return false;
  if (query.clickable && !(info.clickable || info.editable || info.scrollable)) return false;
  if (query.text !== undefined) {
    const needle = query.text.toLowerCase();
    const hay = `${info.text}\n${info.desc}\n${node.name ?? ""}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  if (query.id !== undefined) {
    const rid = info.rid;
    const short = rid.includes(":id/") ? rid.slice(rid.indexOf(":id/") + 4) : rid;
    if (!(rid === query.id || short === query.id || rid.endsWith(`:id/${query.id}`) || short.includes(query.id))) {
      return false;
    }
  }
  if (query.desc !== undefined && !info.desc.toLowerCase().includes(query.desc.toLowerCase())) return false;
  if (query.cls !== undefined && !info.cls.toLowerCase().includes(query.cls.toLowerCase())) return false;
  return true;
}

function rankMatches(nodes: BuiltNode[], refs: Record<string, RefInfo>, query: FindQuery): BuiltNode[] {
  const hits = nodes.filter((node) => matchesQuery(node, refs, query));
  const exact = hits.filter((node) => {
    const info = refs[refKey(node.ref_id)];
    if (!info) return false;
    if (query.text !== undefined && (info.text === query.text || info.desc === query.text)) return true;
    if (query.id !== undefined) {
      const short = info.rid.includes(":id/") ? info.rid.slice(info.rid.indexOf(":id/") + 4) : info.rid;
      return info.rid === query.id || short === query.id;
    }
    if (query.desc !== undefined && info.desc === query.desc) return true;
    return false;
  });
  return exact.length ? exact : hits;
}

function refInfo(ref: string): RefInfo {
  const state = requireState();
  return resolveRef(ref, state).info;
}

function tapRef(ref: string): RefInfo {
  const info = refInfo(ref);
  dev.inputTap(info.center[0], info.center[1]);
  return info;
}

async function cmdStatus(): Promise<CommandResult> {
  const size = dev.screenSize();
  const focus = dev.currentFocus();
  const state = readState();
  const data = {
    platform: "android",
    android: dev.getprop("ro.build.version.release"),
    sdk: dev.getprop("ro.build.version.sdk"),
    abi: dev.getprop("ro.product.cpu.abi"),
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    root: dev.IS_ROOT,
    uiautomator: dev.systemAvailable("uiautomator"),
    screen: size.width && size.height ? `${size.width}x${size.height}` : "",
    awake: dev.isAwake(),
    keyguard: dev.isKeyguardShowing(),
    current_app: focus.package,
    current_activity: focus.activity,
    snapshot: state
      ? {
          id: state.snapshotId,
          age_ms: Date.now() - state.createdAt,
          app: state.app,
          refs: Object.keys(state.refs).length,
          windows: state.windows.length,
        }
      : null,
    run_dir: dev.RUN_DIR,
  };
  return { command: "status", data };
}

async function cmdSnapshot(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, {
    booleans: ["interactive", "skeleton", "compressed", "focused", "all-windows", "json", "pretty", "flat"],
    aliases: { i: "interactive", w: "window" },
  });
  const flags = parsed.flags;
  const compressed = flagBool(flags, "compressed");
  const dump = dev.dumpHierarchy({ windows: !flagBool(flags, "focused"), compressed });
  const windowFlag = flagString(flags, "window");
  const showFlag = flagString(flags, "show");
  if (showFlag !== undefined && showFlag !== "name" && showFlag !== "id" && showFlag !== "both") {
    throw usage(`--show expects name, id, or both, got ${showFlag}`);
  }
  const result = buildSnapshot(dump.xml, {
    screen: screenString(),
    interactiveOnly: flagBool(flags, "interactive"),
    skeleton: flagBool(flags, "skeleton"),
    maxDepth: flagNumber(flags, "max-depth", 2),
    includeAllWindows: flagBool(flags, "all-windows"),
    appFilter: flagString(flags, "app"),
    windowIndex: windowFlag !== undefined ? Number(windowFlag) : undefined,
    show: showFlag as "name" | "id" | "both" | undefined,
  });

  const appFilter = flagString(flags, "app");
  if (appFilter && !result.windows.some((window) => window.package === appFilter)) {
    throw notFound(`window for package ${appFilter}`, { windows: summarizeWindows(result) });
  }

  const rootRef = flagString(flags, "root");
  if (rootRef) {
    const previous = readState();
    if (!previous) throw usage("--root needs a previous snapshot", "run snapshot once before drilling in");
    const { info } = resolveRef(rootRef, previous);
    const match = findAcrossWindows(result, info);
    if (!match) throw notFound(`root ${rootRef} in the new snapshot`, { snapshot_id: result.snapshotId });
    result.tree = match;
  }

  writeState(result);
  const focused = result.windows.find((window) => window.focused);
  const flat = flagBool(flags, "flat");
  const data: Record<string, unknown> = {
    package: result.package,
    screen: result.screen,
    rotation: result.rotation,
    snapshot_id: result.snapshotId,
    fingerprint: result.fingerprint,
    window_count: result.windows.length,
    focused_window: focused ? focused.index : null,
    windows: summarizeWindows(result),
    ref_count: result.nodeCount,
    complete: true,
  };
  if (flat) {
    data.elements = allNodes(result)
      .filter((node) => node.role !== "window")
      .map((node) => {
        const copy = { ...node };
        delete copy.children;
        return copy;
      });
  } else {
    data.tree = result.tree;
  }
  return { command: "snapshot", data };
}

async function cmdFind(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, {
    booleans: ["interactive", "compressed", "all-windows", "clickable", "json"],
    aliases: {},
  });
  const flags = parsed.flags;
  const query: FindQuery = {
    text: flagString(flags, "text"),
    id: flagString(flags, "id"),
    desc: flagString(flags, "desc"),
    cls: flagString(flags, "class"),
    clickable: flagBool(flags, "clickable"),
  };
  if (query.text === undefined && query.id === undefined && query.desc === undefined && query.cls === undefined) {
    throw usage("find needs --text, --id, --desc, or --class");
  }
  const dump = dev.dumpHierarchy({ windows: true, compressed: flagBool(flags, "compressed") });
  const result = buildSnapshot(dump.xml, {
    screen: screenString(),
    interactiveOnly: flagBool(flags, "interactive"),
    includeAllWindows: flagBool(flags, "all-windows"),
  });
  writeState(result);

  const nodes = allNodes(result);
  const hits = rankMatches(nodes, result.refs, query).slice(0, 50);
  if (!hits.length) {
    throw notFound("element matching query", { query, snapshot_id: result.snapshotId });
  }
  return {
    command: "find",
    data: {
      snapshot_id: result.snapshotId,
      count: hits.length,
      matches: hits.map((node) => nodeView(node, result.refs)),
    },
  };
}

async function cmdClick(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, {
    booleans: ["double", "long", "verify", "json"],
    aliases: {},
  });
  const flags = parsed.flags;
  let ref = flagString(flags, "ref");
  const positional = parsed.positional;

  let x: number | undefined;
  let y: number | undefined;
  if (!ref && positional.length >= 2) {
    x = Number(positional[0]);
    y = Number(positional[1]);
  } else if (!ref && positional.length === 1) {
    ref = positional[0];
  }
  if (ref) {
    const info = refInfo(ref);
    x = info.center[0];
    y = info.center[1];
  }
  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw usage("click needs a ref or x y", "example: droid-grasp click e4");
  }

  let action = "click";
  if (flagBool(flags, "long")) {
    action = "long-click";
    dev.inputLongPress(x, y, flagNumber(flags, "duration", 800));
  } else if (flagBool(flags, "double")) {
    action = "double-click";
    dev.inputTap(x, y);
    await sleep(90);
    dev.inputTap(x, y);
  } else {
    dev.inputTap(x, y);
  }

  let changed: boolean | undefined;
  if (flagBool(flags, "verify")) {
    const state = requireState();
    await sleep(350);
    const dump = dev.dumpHierarchy({ windows: true });
    const after = buildSnapshot(dump.xml, { screen: screenString() });
    changed = after.fingerprint !== state.fingerprint;
  }

  return {
    command: "click",
    data: {
      action,
      ref: ref ?? null,
      x,
      y,
      changed,
      disposition: { delivery: "delivered_unverified", retry: "unsafe" },
    },
  };
}

async function cmdType(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, {
    booleans: ["submit", "force", "json"],
    aliases: {},
  });
  const flags = parsed.flags;
  let text = parsed.positional.join(" ");
  if (!text && typeof flags.text === "string") text = flags.text;
  const ref = flagString(flags, "ref");
  const submit = flagBool(flags, "submit");

  if (!text && !submit && !ref) {
    throw usage("type needs text, --ref, or --submit");
  }

  let info: RefInfo | null = null;
  if (ref) info = tapRef(ref);
  if (text) dev.inputText(text, flagBool(flags, "force"));
  if (submit) dev.inputKey("enter");

  return {
    command: "type",
    data: {
      typed: text.length,
      ref: ref ?? null,
      focused_bounds: info ? info.bounds : null,
      submitted: submit,
      disposition: { delivery: "delivered_unverified", retry: "unsafe" },
    },
  };
}

async function cmdSetValue(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, {
    booleans: ["submit", "force", "json"],
    aliases: {},
  });
  const flags = parsed.flags;
  let ref = flagString(flags, "ref");
  let text = parsed.positional.join(" ");
  if (!ref && parsed.positional.length >= 2) {
    ref = parsed.positional[0];
    text = parsed.positional.slice(1).join(" ");
  }
  if (!ref) throw usage("set-value needs a ref", "example: droid-grasp set-value e4 hello");
  const info = tapRef(ref);
  if (text) dev.inputText(text, flagBool(flags, "force"));
  if (flagBool(flags, "submit")) dev.inputKey("enter");
  return {
    command: "set-value",
    data: {
      ref,
      typed: text.length,
      bounds: info.bounds,
      note: "taps the field then types; it does not clear existing text",
      disposition: { delivery: "delivered_unverified", retry: "unsafe" },
    },
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function swipeWithin(
  bounds: [number, number, number, number],
  direction: string,
  distance: number,
  duration: number,
): { from: [number, number]; to: [number, number] } {
  const [left, top, right, bottom] = bounds;
  const cx = Math.round((left + right) / 2);
  const cy = Math.round((top + bottom) / 2);
  const halfW = Math.round((right - left) / 2);
  const halfH = Math.round((bottom - top) / 2);
  const dx = direction === "left" || direction === "right" ? distance : 0;
  const dy = direction === "up" || direction === "down" ? distance : 0;
  const from: [number, number] = [
    clamp(cx + (direction === "right" ? -dx / 2 : direction === "left" ? dx / 2 : 0), left, right),
    clamp(cy + (direction === "down" ? -dy / 2 : direction === "up" ? dy / 2 : 0), top, bottom),
  ];
  const to: [number, number] = [
    clamp(cx + (direction === "right" ? dx / 2 : direction === "left" ? -dx / 2 : 0), left, right),
    clamp(cy + (direction === "down" ? dy / 2 : direction === "up" ? -dy / 2 : 0), top, bottom),
  ];
  if (distance <= 0) {
    return { from, to };
  }
  void halfW;
  void halfH;
  dev.inputSwipe(from[0], from[1], to[0], to[1], duration);
  return { from, to };
}

async function cmdSwipe(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["json"], aliases: {} });
  const flags = parsed.flags;
  const positional = parsed.positional;
  const duration = flagNumber(flags, "duration", 300);

  if (positional.length >= 4) {
    const [x1, y1, x2, y2] = positional.slice(0, 4).map(Number);
    if ([x1, y1, x2, y2].some((value) => !Number.isFinite(value))) {
      throw usage("swipe coordinates must be numbers");
    }
    dev.inputSwipe(x1, y1, x2, y2, duration);
    return { command: "swipe", data: { from: [x1, y1], to: [x2, y2], duration } };
  }

  const direction = (positional[0] ?? "").toLowerCase();
  if (!["up", "down", "left", "right"].includes(direction)) {
    throw usage("swipe needs a direction or x1 y1 x2 y2", "directions: up, down, left, right");
  }
  const size = dev.screenSize();
  const from = flagString(flags, "from");
  let bounds: [number, number, number, number] = [0, 0, size.width, size.height];
  if (from) {
    const state = requireState();
    const { info } = resolveRef(from, state);
    bounds = info.bounds;
  }
  const distanceFlag = flagNumber(flags, "distance", 0.4);
  const axis = direction === "up" || direction === "down" ? bounds[3] - bounds[1] : bounds[2] - bounds[0];
  const distance = distanceFlag > 1 ? distanceFlag : Math.round(axis * distanceFlag);
  const result = swipeWithin(bounds, direction, distance, duration);
  return { command: "swipe", data: { direction, from: result.from, to: result.to, duration } };
}

async function cmdScroll(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["json"], aliases: {} });
  const flags = parsed.flags;
  const positional = parsed.positional;
  let ref: string | undefined;
  let direction: string;
  if (positional.length >= 2) {
    ref = positional[0];
    direction = positional[1].toLowerCase();
  } else {
    direction = (positional[0] ?? "").toLowerCase();
  }
  if (!["up", "down", "left", "right"].includes(direction)) {
    throw usage("scroll needs a direction", "directions: up, down, left, right");
  }
  const times = flagNumber(flags, "times", 1);
  const duration = flagNumber(flags, "duration", 300);
  const size = dev.screenSize();
  let bounds: [number, number, number, number] = [0, 0, size.width, size.height];
  if (ref) {
    const state = requireState();
    const { info } = resolveRef(ref, state);
    bounds = info.bounds;
  }
  const axis = direction === "up" || direction === "down" ? bounds[3] - bounds[1] : bounds[2] - bounds[0];
  const distance = Math.round(axis * 0.6);
  const moves = [];
  for (let i = 0; i < Math.max(1, times); i++) {
    moves.push(swipeWithin(bounds, direction, distance, duration));
    if (i + 1 < times) await sleep(250);
  }
  return { command: "scroll", data: { direction, times: moves.length, bounds, moves } };
}

async function cmdPress(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["json"], aliases: {} });
  const flags = parsed.flags;
  const key = flagString(flags, "key") ?? parsed.positional[0];
  if (!key) throw usage("press needs a key", "examples: back, home, recents, enter, delete");
  const times = flagNumber(flags, "times", 1);
  dev.inputKey(key, times);
  return { command: "press", data: { key, times: Math.max(1, times) } };
}

async function cmdLaunch(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["wait", "json"], aliases: {} });
  const flags = parsed.flags;
  const pkg = flagString(flags, "package") ?? parsed.positional[0];
  const activity = flagString(flags, "activity");
  const uri = flagString(flags, "uri");

  if (activity) {
    dev.startActivity(activity);
    return { command: "launch", data: { activity } };
  }
  if (uri) {
    dev.openUri(uri);
    return { command: "launch", data: { uri } };
  }
  if (!pkg) throw usage("launch needs a package", "example: droid-grasp launch com.android.settings");
  const launched = dev.launchPackage(pkg);

  let foreground = false;
  if (flagBool(flags, "wait")) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const focus = dev.currentFocus();
      if (focus.package === pkg) {
        foreground = true;
        break;
      }
      await sleep(400);
    }
  }
  return { command: "launch", data: { package: pkg, component: launched.component, foreground } };
}

async function cmdListApps(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["third-party", "json"], aliases: {} });
  const packages = dev.listPackages(flagBool(parsed.flags, "third-party"));
  return { command: "list-apps", data: { count: packages.length, packages } };
}

async function cmdListWindows(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["compressed", "all-windows", "json"], aliases: {} });
  const dump = dev.dumpHierarchy({ windows: true, compressed: flagBool(parsed.flags, "compressed") });
  const result = buildSnapshot(dump.xml, {
    screen: screenString(),
    includeAllWindows: flagBool(parsed.flags, "all-windows"),
  });
  const focus = dev.currentFocus();
  return {
    command: "list-windows",
    data: {
      current_app: focus.package,
      current_activity: focus.activity,
      windows: summarizeWindows(result),
    },
  };
}

async function cmdCurrentApp(): Promise<CommandResult> {
  const focus = dev.currentFocus();
  return {
    command: "current-app",
    data: { package: focus.package, activity: focus.activity, window: focus.window },
  };
}

async function cmdScreenshot(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["json"], aliases: { o: "output" } });
  const flags = parsed.flags;
  const output = flagString(flags, "output");
  const path = output
    ? resolvePath(process.cwd(), output)
    : join(dev.RUN_DIR, `screenshot-${Date.now()}.png`);
  const result = dev.screenshot(path);
  return { command: "screenshot", data: { path: result.path, bytes: result.bytes } };
}

async function cmdWait(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, {
    booleans: ["gone", "all-windows", "json"],
    aliases: {},
  });
  const flags = parsed.flags;
  const query: FindQuery = {
    text: flagString(flags, "text"),
    id: flagString(flags, "id"),
    desc: flagString(flags, "desc"),
    cls: flagString(flags, "class"),
  };
  const ref = flagString(flags, "ref");
  if (!ref && query.text === undefined && query.id === undefined && query.desc === undefined) {
    throw usage("wait needs --text, --id, --desc, or --ref");
  }
  const timeoutMs = flagNumber(flags, "timeout", 10) * 1000;
  const interval = Math.max(300, flagNumber(flags, "interval", 500));
  const gone = flagBool(flags, "gone");
  const start = Date.now();
  let locator: RefInfo | null = null;
  if (ref) {
    const state = requireState();
    locator = resolveRef(ref, state).info;
  }

  let last: SnapshotResult | null = null;
  while (Date.now() - start <= timeoutMs) {
    const dump = dev.dumpHierarchy({ windows: true });
    const result = buildSnapshot(dump.xml, {
      screen: screenString(),
      includeAllWindows: flagBool(flags, "all-windows"),
    });
    last = result;
    let hit: BuiltNode | null = null;
    if (locator) {
      hit = findAcrossWindows(result, locator);
    } else {
      const hits = rankMatches(allNodes(result), result.refs, query);
      hit = hits[0] ?? null;
    }
    const present = Boolean(hit);
    if (gone ? !present : present) {
      writeState(result);
      return {
        command: "wait",
        data: {
          found: !gone,
          gone,
          elapsed_ms: Date.now() - start,
          element: hit ? nodeView(hit, result.refs) : null,
          snapshot_id: result.snapshotId,
        },
      };
    }
    await sleep(interval);
  }

  throw notFound(`wait condition after ${timeoutMs}ms`, {
    ref: ref ?? null,
    query,
    snapshot_id: last?.snapshotId ?? null,
  });
}

async function cmdBatch(): Promise<CommandResult> {
  let raw = "";
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    throw usage("batch reads commands from stdin");
  }
  if (!raw.trim()) throw usage("batch input is empty");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw usage(`batch input is not valid JSON: ${(error as Error).message}`);
  }
  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { commands?: unknown[] }).commands)
      ? (parsed as { commands: unknown[] }).commands
      : null;
  if (!items) throw usage("batch expects an array or {\"commands\": [...]}");

  const results = [];
  for (const item of items) {
    let command = "";
    let args: string[] = [];
    if (Array.isArray(item)) {
      command = String(item[0] ?? "");
      args = item.slice(1).map((value) => String(value));
    } else if (item && typeof item === "object") {
      const record = item as { command?: unknown; cmd?: unknown; args?: unknown };
      command = String(record.command ?? record.cmd ?? "");
      const rawArgs = record.args;
      if (Array.isArray(rawArgs)) args = rawArgs.map((value) => String(value));
    }
    if (!command) {
      results.push(fail("batch", usage("each batch item needs a command")));
      continue;
    }
    if (command === "batch" || command === "mcp") {
      results.push(fail(command, usage(`${command} cannot run inside batch`)));
      continue;
    }
    try {
      const result = await runCommand(command, args);
      results.push({ version: VERSION, ok: true, command: result.command, data: result.data });
    } catch (error) {
      results.push(fail(command, asAppError(error)));
    }
  }
  return { command: "batch", data: { count: results.length, results } };
}

async function cmdSkills(argv: string[]): Promise<CommandResult> {
  const parsed = parseArgs(argv, { booleans: ["json"], aliases: {} });
  const sub = parsed.positional[0] ?? "list";
  const name = parsed.positional[1] ?? "droid-grasp";
  const skillPath = join(dev.PROJECT_ROOT, "skills/droid-grasp/SKILL.md");
  if (sub === "list") {
    return { command: "skills", data: { skills: [{ name: "droid-grasp", path: skillPath }] } };
  }
  if (sub !== "get") throw usage(`unknown skills subcommand "${sub}"`, "use: skills list | skills get droid-grasp");
  if (name !== "droid-grasp" && name !== "all") {
    throw notFound(`skill "${name}"`, { available: ["droid-grasp"] });
  }
  let content: string;
  try {
    content = readFileSync(skillPath, "utf8");
  } catch {
    throw notFound("skill file", { path: skillPath });
  }
  return { command: "skills", data: { name: "droid-grasp", path: skillPath, content } };
}

async function cmdVersion(): Promise<CommandResult> {
  return {
    command: "version",
    data: {
      name: "droid-grasp",
      version: VERSION,
      node: process.version,
      root: dev.IS_ROOT,
      run_dir: dev.RUN_DIR,
    },
  };
}

const HELP = `droid-grasp ${VERSION} — on-device Android UI automation for agents

Usage: droid-grasp <command> [options]

Observe
  status                         device, root, screen, current app, snapshot age
  snapshot [-i] [--skeleton] [--root REF] [--app PKG] [--window N] [--show name|id|both] [--flat]
  find --text T | --id ID | --desc D | --class C [--clickable]
  screenshot [-o PATH]            avoid; only if the user explicitly asks
  list-windows [--all-windows]
  list-apps [--third-party]
  current-app

Act
  click REF | X Y [--double] [--long] [--verify]
  type "TEXT" [--ref REF] [--submit] [--force]
  set-value REF "TEXT" [--submit]
  swipe up|down|left|right [--from REF] [--distance N] [--duration MS]
  swipe X1 Y1 X2 Y2 [--duration MS]
  scroll [REF] up|down|left|right [--times N]
  press KEY [--times N]
  launch PKG [--wait] | --activity COMPONENT | --uri URI

Flow
  wait --text T | --id ID | --desc D | --ref REF [--gone] [--timeout S]
  batch                          JSON commands from stdin

Agent
  mcp                            MCP server over stdio
  skills get droid-grasp         the agent guide
  version

Global
  --pretty                       human-readable output where supported
`;

async function cmdHelp(): Promise<CommandResult> {
  return { command: "help", data: { text: HELP } };
}

export async function runCommand(command: string, argv: string[]): Promise<CommandResult> {
  switch (command) {
    case "status":
      return cmdStatus();
    case "snapshot":
      return cmdSnapshot(argv);
    case "find":
      return cmdFind(argv);
    case "click":
    case "tap":
      return cmdClick(argv);
    case "type":
      return cmdType(argv);
    case "set-value":
    case "set_value":
      return cmdSetValue(argv);
    case "swipe":
      return cmdSwipe(argv);
    case "scroll":
      return cmdScroll(argv);
    case "press":
    case "key":
      return cmdPress(argv);
    case "launch":
      return cmdLaunch(argv);
    case "list-apps":
    case "apps":
      return cmdListApps(argv);
    case "list-windows":
    case "windows":
      return cmdListWindows(argv);
    case "current-app":
      return cmdCurrentApp();
    case "screenshot":
      return cmdScreenshot(argv);
    case "wait":
      return cmdWait(argv);
    case "batch":
      return cmdBatch();
    case "skills":
      return cmdSkills(argv);
    case "version":
    case "--version":
    case "-v":
      return cmdVersion();
    case "help":
    case "--help":
    case "-h":
      return cmdHelp();
    case "mcp":
      throw unsupported("mcp is served by the CLI entrypoint", "run: droid-grasp mcp");
    default:
      throw usage(`unknown command "${command}"`, "run `droid-grasp help`");
  }
}

export function prettySnapshot(data: unknown): string {
  const record = data as {
    snapshot_id?: string;
    package?: string;
    screen?: string;
    window_count?: number;
    windows?: Array<{ index: number; title: string; type: string; focused: boolean; package: string }>;
    tree?: BuiltNode;
    elements?: BuiltNode[];
  };
  const lines: string[] = [];
  lines.push(
    `snapshot ${record.snapshot_id ?? ""} package=${record.package ?? ""} screen=${record.screen ?? ""} windows=${record.window_count ?? 0}`,
  );
  for (const window of record.windows ?? []) {
    lines.push(`window ${window.index} "${window.title}" ${window.type} ${window.focused ? "focused " : ""}${window.package}`);
  }
  const describe = (node: BuiltNode) => {
    const name = node.name ? ` "${node.name}"` : "";
    const rid = node.resource_id ? ` id=${node.resource_id}` : "";
    const flags = node.flags?.length ? ` [${node.flags.join(",")}]` : "";
    const collapsed = node.child_count ? ` (+${node.child_count})` : "";
    const cx = Math.round((node.bounds[0] + node.bounds[2]) / 2);
    const cy = Math.round((node.bounds[1] + node.bounds[3]) / 2);
    return `${node.ref_id} [${node.role}]${name}${rid} (${cx},${cy})${flags}${collapsed}`;
  };
  if (record.elements) {
    for (const node of record.elements) lines.push(describe(node));
  } else if (record.tree) {
    const walk = (node: BuiltNode, depth: number) => {
      lines.push(`${"  ".repeat(depth)}${describe(node)}`);
      for (const child of node.children ?? []) walk(child, depth + 1);
    };
    walk(record.tree, 0);
  }
  return lines.join("\n");
}
