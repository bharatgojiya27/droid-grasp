import { usage } from "./errors.ts";

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export interface ArgSpec {
  booleans?: string[];
  aliases?: Record<string, string>;
}

export function parseArgs(argv: string[], spec: ArgSpec = {}): ParsedArgs {
  const booleans = new Set(spec.booleans ?? []);
  const aliases = spec.aliases ?? {};
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  let i = 0;
  let endOfFlags = false;
  while (i < argv.length) {
    const token = argv[i];
    if (endOfFlags) {
      positional.push(token);
      i++;
      continue;
    }
    if (token === "--") {
      endOfFlags = true;
      i++;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const rawKey = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      const key = aliases[rawKey] ?? rawKey;
      if (eq >= 0) {
        flags[key] = token.slice(eq + 1);
        i++;
        continue;
      }
      if (booleans.has(key)) {
        flags[key] = true;
        i++;
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags[key] = next;
        i += 2;
      } else {
        flags[key] = true;
        i++;
      }
      continue;
    }
    if (token.startsWith("-") && token.length > 1 && token !== "-") {
      const short = token.slice(1);
      const key = aliases[short] ?? short;
      if (booleans.has(key)) {
        flags[key] = true;
        i++;
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags[key] = next;
        i += 2;
      } else {
        flags[key] = true;
        i++;
      }
      continue;
    }
    positional.push(token);
    i++;
  }

  return { positional, flags };
}

export function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === "string" ? value : undefined;
}

export function flagBool(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true || flags[key] === "true";
}

export function flagNumber(flags: Record<string, string | boolean>, key: string, fallback: number): number {
  const value = flags[key];
  if (typeof value !== "string") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw usage(`--${key} expects a number, got ${value}`);
  return parsed;
}
