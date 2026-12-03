import { AppError } from "./errors.ts";

export const VERSION = "0.1.0";

export interface Envelope {
  version: string;
  ok: boolean;
  command: string;
  data?: unknown;
  error?: {
    code: string;
    message: string;
    hint?: string;
    details?: unknown;
    disposition: { retry: "safe" | "unsafe" };
  };
}

export function ok(command: string, data: unknown): Envelope {
  return { version: VERSION, ok: true, command, data };
}

export function fail(command: string, err: AppError): Envelope {
  return {
    version: VERSION,
    ok: false,
    command,
    error: {
      code: err.code,
      message: err.message,
      hint: err.hint,
      details: err.details,
      disposition: { retry: err.retry },
    },
  };
}
