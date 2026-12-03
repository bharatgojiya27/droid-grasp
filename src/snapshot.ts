import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseXml, findFirst, type XmlNode } from "./xml.ts";
import { RUN_DIR, ensureRunDir, screenSize } from "./device.ts";
import { stale, usage } from "./errors.ts";

export type Bounds = [number, number, number, number];
export type Center = [number, number];

export interface RefInfo {
  bounds: Bounds;
  center: Center;
  role: string;
  text: string;
  desc: string;
  rid: string;
  cls: string;
  pkg: string;
  window: number;
  clickable: boolean;
  longClickable: boolean;
  scrollable: boolean;
  checkable: boolean;
  checked: boolean;
  enabled: boolean;
  editable: boolean;
  selected: boolean;
  focused: boolean;
}

export interface BuiltNode {
  role: string;
  name?: string;
  ref_id: string;
  resource_id?: string;
  value?: string;
  bounds: Bounds;
  actions?: string[];
  flags?: string[];
  window?: number;
  child_count?: number;
  children?: BuiltNode[];
}

export interface WindowInfo {
  index: number;
  title: string;
  type: string;
  package: string;
  bounds: Bounds;
  focused: boolean;
  active: boolean;
  ref: string;
  tree: BuiltNode;
  node_count: number;
}

export interface SnapshotResult {
  snapshotId: string;
  app: string;
  package: string;
  screen: string;
  rotation: number;
  fingerprint: string;
  windows: WindowInfo[];
  tree: BuiltNode | null;
  refs: Record<string, RefInfo>;
  nodeCount: number;
}

export interface BuildOptions {
  snapshotId?: string;
  screen?: string;
  interactiveOnly?: boolean;
  skeleton?: boolean;
  show?: "name" | "id" | "both";
  maxDepth?: number;
  includeAllWindows?: boolean;
  appFilter?: string;
  windowIndex?: number;
}

export interface State {
  snapshotId: string;
  createdAt: number;
  app: string;
  package: string;
  screen: string;
  rotation: number;
  fingerprint: string;
  windows: Array<{
    index: number;
    title: string;
    type: string;
    package: string;
    bounds: Bounds;
    focused: boolean;
    active: boolean;
    ref: string;
    node_count: number;
  }>;
  refs: Record<string, RefInfo>;
}

const ROLE_MAP: Record<string, string> = {
  TextView: "text",
  EditText: "text-field",
  AutoCompleteTextView: "text-field",
  Button: "button",
  ImageButton: "button",
  ImageView: "image",
  CheckBox: "checkbox",
  RadioButton: "radio",
  Switch: "switch",
  ToggleButton: "switch",
  SeekBar: "slider",
  ProgressBar: "progress",
  Spinner: "dropdown",
  RecyclerView: "list",
  ListView: "list",
  GridView: "grid",
  ScrollView: "scroll",
  HorizontalScrollView: "scroll",
  ViewPager: "pager",
  WebView: "webview",
  FrameLayout: "container",
  LinearLayout: "container",
  RelativeLayout: "container",
  ConstraintLayout: "container",
  CoordinatorLayout: "container",
  ViewGroup: "container",
  View: "view",
  SurfaceView: "surface",
};

export function parseBounds(value: string | undefined): Bounds {
  const match = (value ?? "").match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  if (!match) return [0, 0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
}

export function centerOf(bounds: Bounds): Center {
  return [Math.round((bounds[0] + bounds[2]) / 2), Math.round((bounds[1] + bounds[3]) / 2)];
}

export function roleFor(cls: string): string {
  const short = cls.split(".").pop() ?? cls;
  return ROLE_MAP[short] ?? short.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function newSnapshotId(): string {
  return `s${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 5)}`;
}

interface NodeInfo {
  cls: string;
  pkg: string;
  text: string;
  desc: string;
  rid: string;
  bounds: Bounds;
  center: Center;
  clickable: boolean;
  longClickable: boolean;
  scrollable: boolean;
  checkable: boolean;
  checked: boolean;
  enabled: boolean;
  selected: boolean;
  focused: boolean;
  password: boolean;
  editable: boolean;
  interactive: boolean;
}

function infoOf(raw: XmlNode): NodeInfo {
  const a = raw.attrs;
  const cls = a.class ?? "";
  const bounds = parseBounds(a.bounds);
  const editable = /EditText|AutoCompleteTextView|SearchView/i.test(cls);
  const clickable = a.clickable === "true";
  const longClickable = a["long-clickable"] === "true";
  const scrollable = a.scrollable === "true";
  const checkable = a.checkable === "true";
  const interactive = clickable || longClickable || scrollable || checkable || editable || /SeekBar/i.test(cls);
  return {
    cls,
    pkg: a.package ?? "",
    text: a.text ?? "",
    desc: a["content-desc"] ?? "",
    rid: a["resource-id"] ?? "",
    bounds,
    center: centerOf(bounds),
    clickable,
    longClickable,
    scrollable,
    checkable,
    checked: a.checked === "true",
    enabled: a.enabled !== "false",
    selected: a.selected === "true",
    focused: a.focused === "true",
    password: a.password === "true",
    editable,
    interactive,
  };
}

function actionsOf(info: NodeInfo): string[] {
  const actions: string[] = [];
  if (info.clickable) actions.push("Click");
  if (info.longClickable) actions.push("LongClick");
  if (info.editable) actions.push("SetText");
  if (info.scrollable) actions.push("Scroll", "ScrollForward", "ScrollBackward");
  if (info.checkable) actions.push(info.checked ? "Uncheck" : "Check");
  return actions;
}

function flagsOf(info: NodeInfo): string[] {
  const flags: string[] = [];
  if (!info.enabled) flags.push("disabled");
  if (info.checked) flags.push("checked");
  if (info.selected) flags.push("selected");
  if (info.focused) flags.push("focused");
  if (info.password) flags.push("password");
  return flags;
}

function descendantText(raw: XmlNode, limit: number): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const walk = (node: XmlNode) => {
    if (parts.length >= limit) return;
    for (const child of node.children) {
      const text = child.attrs.text || child.attrs["content-desc"] || "";
      if (text && !seen.has(text)) {
        seen.add(text);
        parts.push(text);
        if (parts.length >= limit) return;
      }
      walk(child);
      if (parts.length >= limit) return;
    }
  };
  walk(raw);
  return parts.join(" / ").slice(0, 120);
}

function countDescendants(raw: XmlNode): number {
  let count = 0;
  const walk = (node: XmlNode) => {
    for (const child of node.children) {
      count++;
      walk(child);
    }
  };
  walk(raw);
  return count;
}

interface BuildCtx {
  refs: Record<string, RefInfo>;
  counter: number;
  window: number;
  multiWindow: boolean;
}

function nextRef(ctx: BuildCtx): string {
  ctx.counter += 1;
  return `e${ctx.counter}`;
}

function isObfuscatedId(rid: string): boolean {
  return rid.includes("0_resource_name_obfuscated");
}

export function refKey(ref: string): string {
  const idx = ref.lastIndexOf(":");
  const tail = idx >= 0 ? ref.slice(idx + 1) : ref;
  return tail.replace(/^@/, "");
}

function visit(raw: XmlNode, depth: number, out: BuiltNode[], ctx: BuildCtx, opts: BuildOptions): void {
  const info = infoOf(raw);
  const show = opts.show ?? "both";
  const ownName = info.text || info.desc;
  const fallback =
    !ownName && (info.clickable || info.longClickable || info.editable)
      ? descendantText(raw, 1).replace(/\s+/g, " ").trim().slice(0, 60)
      : "";
  const name = ownName || fallback;
  const collapsed = Boolean(opts.skeleton) && depth >= (opts.maxDepth ?? 2) && !info.interactive;
  const interesting = opts.interactiveOnly
    ? info.interactive || Boolean(info.text || info.desc)
    : info.interactive || Boolean(info.text || info.desc || info.rid);
  const keep = interesting || (collapsed && !opts.interactiveOnly);
  const children: BuiltNode[] = [];
  if (!collapsed) {
    for (const child of raw.children) visit(child, depth + 1, children, ctx, opts);
  }

  if (!keep) {
    out.push(...children);
    return;
  }

  const ref = nextRef(ctx);
  const node: BuiltNode = {
    role: roleFor(info.cls),
    ref_id: ref,
    bounds: info.bounds,
  };
  if (name && (show === "name" || show === "both")) node.name = name;
  if (info.rid && (show === "id" || (show === "both" && !isObfuscatedId(info.rid)))) {
    node.resource_id = info.rid;
  }
  if (info.editable && info.text) node.value = info.text;
  const actions = actionsOf(info);
  if (actions.length) node.actions = actions;
  const flags = flagsOf(info);
  if (flags.length) node.flags = flags;
  if (ctx.multiWindow) node.window = ctx.window;
  if (collapsed) node.child_count = countDescendants(raw);
  if (children.length) node.children = children;

  ctx.refs[refKey(ref)] = {
    bounds: info.bounds,
    center: info.center,
    role: roleFor(info.cls),
    text: info.text,
    desc: info.desc,
    rid: info.rid,
    cls: info.cls,
    pkg: info.pkg,
    window: ctx.window,
    clickable: info.clickable,
    longClickable: info.longClickable,
    scrollable: info.scrollable,
    checkable: info.checkable,
    checked: info.checked,
    enabled: info.enabled,
    editable: info.editable,
    selected: info.selected,
    focused: info.focused,
  };

  out.push(node);
}

interface RawWindow {
  index: number;
  title: string;
  type: string;
  bounds: Bounds;
  focused: boolean;
  active: boolean;
  rotation: number;
  rootNode: XmlNode | undefined;
}

function windowsFromXml(root: XmlNode): RawWindow[] {
  const displays = findFirst(root, "displays");
  const windows: RawWindow[] = [];

  if (displays) {
    const display = findFirst(displays, "display") ?? displays;
    for (const window of display.children.filter((child) => child.name === "window")) {
      const hierarchy = findFirst(window, "hierarchy");
      const rootNode = hierarchy?.children.find((child) => child.name === "node");
      windows.push({
        index: Number(window.attrs.index ?? windows.length),
        title: window.attrs.title ?? "",
        type: window.attrs.type ?? "",
        bounds: parseBounds(window.attrs.bounds),
        focused: window.attrs.focused === "true",
        active: window.attrs.active === "true",
        rotation: Number(hierarchy?.attrs.rotation ?? 0),
        rootNode,
      });
    }
    return windows;
  }

  const hierarchy = findFirst(root, "hierarchy");
  const rootNode = hierarchy?.children.find((child) => child.name === "node");
  windows.push({
    index: 0,
    title: "",
    type: "TYPE_APPLICATION",
    bounds: rootNode ? parseBounds(rootNode.attrs.bounds) : [0, 0, 0, 0],
    focused: true,
    active: true,
    rotation: Number(hierarchy?.attrs.rotation ?? 0),
    rootNode,
  });
  return windows;
}

function nodePackage(raw: XmlNode | undefined): string {
  return raw?.attrs.package ?? "";
}

export function buildSnapshot(xml: string, opts: BuildOptions = {}): SnapshotResult {
  const snapshotId = opts.snapshotId ?? newSnapshotId();
  const parsed = parseXml(xml);
  const rawWindows = windowsFromXml(parsed).filter((window) => window.rootNode);

  let filtered = rawWindows;
  if (!opts.includeAllWindows) {
    const withoutSystemUi = filtered.filter((window) => nodePackage(window.rootNode) !== "com.android.systemui");
    if (withoutSystemUi.length) filtered = withoutSystemUi;
  }
  if (opts.appFilter) {
    filtered = filtered.filter((window) => nodePackage(window.rootNode) === opts.appFilter);
  }
  if (!filtered.length) filtered = rawWindows;

  const refs: Record<string, RefInfo> = {};
  const ctx: BuildCtx = {
    refs,
    counter: 0,
    window: 0,
    multiWindow: filtered.length > 1,
  };

  const windows: WindowInfo[] = [];
  for (const window of filtered) {
    ctx.window = window.index;
    const windowRef = nextRef(ctx);
    const windowNode: BuiltNode = {
      role: "window",
      ref_id: windowRef,
      bounds: window.bounds,
      window: window.index,
    };
    if (window.title) windowNode.name = window.title;
    refs[refKey(windowRef)] = {
      bounds: window.bounds,
      center: centerOf(window.bounds),
      role: "window",
      text: window.title,
      desc: "",
      rid: "",
      cls: window.type,
      pkg: nodePackage(window.rootNode),
      window: window.index,
      clickable: false,
      longClickable: false,
      scrollable: false,
      checkable: false,
      checked: false,
      enabled: true,
      editable: false,
      selected: false,
      focused: window.focused,
    };

    const children: BuiltNode[] = [];
    if (window.rootNode) visit(window.rootNode, 0, children, ctx, opts);
    if (children.length) windowNode.children = children;

    let nodeCount = 0;
    const count = (node: BuiltNode) => {
      nodeCount++;
      for (const child of node.children ?? []) count(child);
    };
    count(windowNode);

    windows.push({
      index: window.index,
      title: window.title,
      type: window.type,
      package: nodePackage(window.rootNode),
      bounds: window.bounds,
      focused: window.focused,
      active: window.active,
      ref: windowRef,
      tree: windowNode,
      node_count: nodeCount,
    });
  }

  let selected = windows.find((window) => window.focused) ?? windows.find((window) => window.active) ?? windows[0];
  if (opts.windowIndex !== undefined) {
    selected = windows.find((window) => window.index === opts.windowIndex) ?? selected;
  }
  if (!selected) {
    throw usage("snapshot contained no windows");
  }

  const screen = opts.screen || screenSizeString(windows);
  const rotation = rawWindows.find((window) => window.focused)?.rotation ?? 0;

  return {
    snapshotId,
    app: selected.package,
    package: selected.package,
    screen,
    rotation,
    fingerprint: createHash("sha1").update(xml).digest("hex").slice(0, 16),
    windows,
    tree: selected.tree,
    refs,
    nodeCount: Object.keys(refs).length,
  };
}

function screenSizeString(windows: WindowInfo[]): string {
  let width = 0;
  let height = 0;
  for (const window of windows) {
    width = Math.max(width, window.bounds[2]);
    height = Math.max(height, window.bounds[3]);
  }
  if (width && height) return `${width}x${height}`;
  const size = screenSize();
  return size.width && size.height ? `${size.width}x${size.height}` : "";
}

export function stateFromResult(result: SnapshotResult): State {
  return {
    snapshotId: result.snapshotId,
    createdAt: Date.now(),
    app: result.app,
    package: result.package,
    screen: result.screen,
    rotation: result.rotation,
    fingerprint: result.fingerprint,
    windows: result.windows.map((window) => ({
      index: window.index,
      title: window.title,
      type: window.type,
      package: window.package,
      bounds: window.bounds,
      focused: window.focused,
      active: window.active,
      ref: window.ref,
      node_count: window.node_count,
    })),
    refs: result.refs,
  };
}

export function statePath(): string {
  ensureRunDir();
  return join(RUN_DIR, "state.json");
}

export function writeState(result: SnapshotResult): State {
  const state = stateFromResult(result);
  const path = statePath();
  writeFileSync(path, JSON.stringify(state), { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* ignore */
  }
  return state;
}

export function readState(): State | null {
  const path = statePath();
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as State;
  } catch {
    return null;
  }
}

export function requireState(): State {
  const state = readState();
  if (!state) throw usage("no snapshot yet", "run `droid-grasp snapshot` first");
  return state;
}

export function resolveRef(ref: string, state: State): { key: string; info: RefInfo } {
  const full = ref.match(/^@?([a-z0-9]+):e(\d+)$/i);
  if (full) {
    if (full[1] !== state.snapshotId) throw stale(ref);
    const key = `e${full[2]}`;
    const info = state.refs[key];
    if (!info) throw stale(ref);
    return { key, info };
  }
  const bare = ref.match(/^@?e(\d+)$/i);
  if (bare) {
    const key = `e${bare[1]}`;
    const info = state.refs[key];
    if (!info) throw stale(ref);
    return { key, info };
  }
  throw usage(`invalid ref "${ref}"`, "refs look like e4 (or @s1abcde:e4)");
}

export function flatten(node: BuiltNode | null, out: BuiltNode[] = []): BuiltNode[] {
  if (!node) return out;
  out.push(node);
  for (const child of node.children ?? []) flatten(child, out);
  return out;
}

export function findNodeByLocator(
  tree: BuiltNode | null,
  refs: Record<string, RefInfo>,
  locator: RefInfo,
): BuiltNode | null {
  let best: BuiltNode | null = null;
  let bestScore = 0;
  for (const node of flatten(tree)) {
    const key = refKey(node.ref_id);
    const info = refs[key];
    if (!info) continue;
    let score = 0;
    if (locator.rid && info.rid === locator.rid) score += 6;
    if (locator.text && info.text === locator.text) score += 4;
    if (locator.desc && info.desc === locator.desc) score += 3;
    if (locator.role && info.role === locator.role) score += 1;
    if (
      info.bounds[0] === locator.bounds[0] &&
      info.bounds[1] === locator.bounds[1] &&
      info.bounds[2] === locator.bounds[2] &&
      info.bounds[3] === locator.bounds[3]
    ) {
      score += 5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = node;
    }
  }
  return bestScore > 0 ? best : null;
}
