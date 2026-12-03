import { createInterface } from "node:readline";
import { runCommand } from "./commands.ts";
import { ok, fail, VERSION } from "./envelope.ts";
import { asAppError } from "./errors.ts";

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const TOOLS: ToolDefinition[] = [
  {
    name: "android_status",
    description: "Report root, uiautomator, screen, current app, and snapshot age.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "android_snapshot",
    description:
      "Read the Android accessibility tree as JSON. Interactive/labeled elements by default; every actionable element gets a short ref like e4. Pass full:true for the full tree. Take a new snapshot after the UI changes.",
    inputSchema: {
      type: "object",
      properties: {
        interactive: { type: "boolean", description: "Force interactive/labeled elements (default unless full is true)." },
        full: { type: "boolean", description: "Full tree instead of the interactive/labeled default." },
        flat: { type: "boolean", description: "Flat element list instead of a nested tree." },
        skeleton: { type: "boolean", description: "Shallow map; drill in with root." },
        compressed: { type: "boolean", description: "Smaller dump, fewer layout nodes." },
        focused: { type: "boolean", description: "Only the focused window (no --windows)." },
        all_windows: { type: "boolean", description: "Include system UI windows." },
        app: { type: "string", description: "Filter to one package." },
        window: { type: "number", description: "Return this window index as the tree." },
        root: { type: "string", description: "Ref from a previous snapshot to drill into." },
        max_depth: { type: "number", description: "Skeleton depth (default 2)." },
        show: {
          type: "string",
          enum: ["name", "id", "both"],
          description: "Show element names, resource ids, or both (default both).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "android_find",
    description: "Find elements by text, resource id, content description, or class. Returns refs.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        id: { type: "string" },
        desc: { type: "string" },
        class: { type: "string" },
        clickable: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "android_click",
    description: "Tap an element by ref, or tap coordinates. Use long or double for those gestures.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        long: { type: "boolean" },
        double: { type: "boolean" },
        verify: { type: "boolean" },
        duration: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "android_type",
    description: "Type ASCII text into the focused field, optionally tapping a ref first. Non-ASCII needs force.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        ref: { type: "string" },
        submit: { type: "boolean" },
        force: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "android_set_value",
    description: "Tap a field and type into it. Does not clear existing text.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        text: { type: "string" },
        submit: { type: "boolean" },
      },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "android_swipe",
    description: "Swipe by direction from the screen or a ref, or between two points.",
    inputSchema: {
      type: "object",
      properties: {
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        from: { type: "string" },
        distance: { type: "number" },
        duration: { type: "number" },
        x1: { type: "number" },
        y1: { type: "number" },
        x2: { type: "number" },
        y2: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "android_scroll",
    description: "Scroll inside a ref (or the screen) up, down, left, or right.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        times: { type: "number" },
        duration: { type: "number" },
      },
      required: ["direction"],
      additionalProperties: false,
    },
  },
  {
    name: "android_press",
    description: "Press a key: back, home, recents, enter, delete, tab, escape, volume_up, power, and more.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string" },
        times: { type: "number" },
      },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "android_launch",
    description: "Launch a package, an explicit activity, or a URI.",
    inputSchema: {
      type: "object",
      properties: {
        package: { type: "string" },
        activity: { type: "string" },
        uri: { type: "string" },
        wait: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "android_list_apps",
    description: "List installed packages.",
    inputSchema: {
      type: "object",
      properties: { third_party: { type: "boolean" } },
      additionalProperties: false,
    },
  },
  {
    name: "android_list_windows",
    description: "List windows with package, title, bounds, and focus state.",
    inputSchema: {
      type: "object",
      properties: { all_windows: { type: "boolean" } },
      additionalProperties: false,
    },
  },
  {
    name: "android_current_app",
    description: "Return the package and activity that currently has focus.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "android_screenshot",
    description: "Do not call unless the user explicitly requests it. PNG analysis costs many image tokens; use android_snapshot or android_find instead.",
    inputSchema: {
      type: "object",
      properties: { output: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "android_wait",
    description: "Wait until an element appears or disappears.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        id: { type: "string" },
        desc: { type: "string" },
        ref: { type: "string" },
        gone: { type: "boolean" },
        timeout: { type: "number" },
        interval: { type: "number" },
      },
      additionalProperties: false,
    },
  },
];

interface ToolCall {
  command: string;
  argv: string[];
}

function buildCall(name: string, args: Record<string, unknown>): ToolCall {
  const argv: string[] = [];
  const bool = (flag: string) => {
    if (args[flag] === true) argv.push(`--${flag.replace(/_/g, "-")}`);
  };
  const str = (flag: string) => {
    const value = args[flag];
    if (typeof value === "string" && value !== "") argv.push(`--${flag.replace(/_/g, "-")}`, value);
  };
  const num = (flag: string) => {
    const value = args[flag];
    if (typeof value === "number" && Number.isFinite(value)) argv.push(`--${flag.replace(/_/g, "-")}`, String(value));
  };

  switch (name) {
    case "android_status":
      return { command: "status", argv };
    case "android_snapshot": {
      bool("skeleton");
      bool("compressed");
      bool("focused");
      bool("all_windows");
      str("app");
      str("root");
      num("window");
      num("max_depth");
      str("show");
      bool("flat");
      if (args.full !== true && args.interactive !== false) argv.push("--interactive");
      return { command: "snapshot", argv };
    }
    case "android_find": {
      str("text");
      str("id");
      str("desc");
      str("class");
      bool("clickable");
      return { command: "find", argv };
    }
    case "android_click": {
      str("ref");
      if (args.ref === undefined) {
        num("x");
        num("y");
      }
      bool("long");
      bool("double");
      bool("verify");
      num("duration");
      return { command: "click", argv };
    }
    case "android_type": {
      const text = typeof args.text === "string" ? args.text : "";
      if (text) argv.push(text);
      str("ref");
      bool("submit");
      bool("force");
      return { command: "type", argv };
    }
    case "android_set_value": {
      str("ref");
      const text = typeof args.text === "string" ? args.text : "";
      if (text) argv.push(text);
      bool("submit");
      return { command: "set-value", argv };
    }
    case "android_swipe": {
      if (args.x1 !== undefined) {
        num("x1");
        num("y1");
        num("x2");
        num("y2");
      } else {
        const direction = typeof args.direction === "string" ? args.direction : "";
        if (direction) argv.push(direction);
        str("from");
        num("distance");
      }
      num("duration");
      return { command: "swipe", argv };
    }
    case "android_scroll": {
      str("ref");
      const direction = typeof args.direction === "string" ? args.direction : "";
      if (direction) argv.push(direction);
      num("times");
      num("duration");
      return { command: "scroll", argv };
    }
    case "android_press": {
      const key = typeof args.key === "string" ? args.key : "";
      if (key) argv.push(key);
      num("times");
      return { command: "press", argv };
    }
    case "android_launch": {
      const pkg = typeof args.package === "string" ? args.package : "";
      if (pkg) argv.push(pkg);
      str("activity");
      str("uri");
      bool("wait");
      return { command: "launch", argv };
    }
    case "android_list_apps": {
      bool("third_party");
      return { command: "list-apps", argv };
    }
    case "android_list_windows": {
      bool("all_windows");
      return { command: "list-windows", argv };
    }
    case "android_current_app":
      return { command: "current-app", argv };
    case "android_screenshot": {
      str("output");
      return { command: "screenshot", argv };
    }
    case "android_wait": {
      str("text");
      str("id");
      str("desc");
      str("ref");
      bool("gone");
      num("timeout");
      num("interval");
      return { command: "wait", argv };
    }
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message: Record<string, unknown>): Promise<void> {
  const id = message.id;
  const method = message.method;
  const params = (message.params ?? {}) as Record<string, unknown>;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "droid-grasp", version: VERSION },
        instructions:
          "Drive this Android device with the accessibility tree. Call android_snapshot first, act on refs, then snapshot again to verify. Refs are snapshot-scoped; a new snapshot invalidates old refs.",
      },
    });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }
  if (method === "shutdown") {
    send({ jsonrpc: "2.0", id, result: null });
    return;
  }
  if (method === "exit") {
    process.exit(0);
  }
  if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    return;
  }
  if (method === "tools/call") {
    const name = typeof params.name === "string" ? params.name : "";
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    let command = name;
    try {
      const call = buildCall(name, args);
      command = call.command;
      const result = await runCommand(call.command, call.argv);
      const envelope = ok(result.command, result.data);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(envelope) }],
          structuredContent: envelope,
        },
      });
    } catch (error) {
      const err = asAppError(error);
      const envelope = fail(command, err);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(envelope) }],
          structuredContent: envelope,
          isError: true,
        },
      });
    }
    return;
  }

  send({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `method not found: ${String(method)}` },
  });
}

export async function serveMcp(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue.then(async () => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(trimmed) as Record<string, unknown>;
      } catch (error) {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `parse error: ${(error as Error).message}` } });
        return;
      }
      try {
        await handle(message);
      } catch (error) {
        send({
          jsonrpc: "2.0",
          id: message.id ?? null,
          error: { code: -32603, message: (error as Error).message },
        });
      }
    });
  });
  await new Promise<void>((resolve) => rl.on("close", () => resolve()));
  await queue;
}
