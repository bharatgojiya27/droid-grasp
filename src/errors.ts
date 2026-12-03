export type Retry = "safe" | "unsafe";

export interface ErrorOptions {
  exit?: number;
  retry?: Retry;
  hint?: string;
  details?: unknown;
}

export class AppError extends Error {
  code: string;
  exit: number;
  retry: Retry;
  hint?: string;
  details?: unknown;

  constructor(code: string, message: string, opts: ErrorOptions = {}) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.exit = opts.exit ?? 8;
    this.retry = opts.retry ?? "unsafe";
    this.hint = opts.hint;
    this.details = opts.details;
  }
}

export function usage(message: string, hint?: string): AppError {
  return new AppError("USAGE", message, { exit: 2, retry: "unsafe", hint });
}

export function stale(ref: string): AppError {
  return new AppError("STALE_REF", `ref ${ref} does not belong to the current snapshot`, {
    exit: 3,
    retry: "unsafe",
    hint: "run snapshot again and use the new refs",
  });
}

export function notFound(what: string, details?: unknown): AppError {
  return new AppError("NOT_FOUND", `${what} not found`, {
    exit: 4,
    retry: "safe",
    details,
    hint: "take a fresh snapshot; the UI may have changed",
  });
}

export function ambiguous(what: string, details?: unknown): AppError {
  return new AppError("AMBIGUOUS_TARGET", `${what} is ambiguous`, {
    exit: 7,
    retry: "unsafe",
    details,
    hint: "narrow the selector or pass a ref from a snapshot",
  });
}

export function policy(message: string, hint?: string): AppError {
  return new AppError("POLICY", message, { exit: 5, retry: "unsafe", hint });
}

export function unsupported(message: string, hint?: string): AppError {
  return new AppError("UNSUPPORTED", message, { exit: 6, retry: "unsafe", hint });
}

export function device(message: string, details?: unknown): AppError {
  return new AppError("DEVICE", message, { exit: 8, retry: "safe", details });
}

export function asAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new AppError("INTERNAL", message, { exit: 8, retry: "unsafe" });
}
