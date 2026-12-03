import { runCommand, prettySnapshot } from "./commands.ts";
import { serveMcp } from "./mcp.ts";
import { ok, fail } from "./envelope.ts";
import { asAppError } from "./errors.ts";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0] ?? "help";
  const rest = argv.slice(1);

  if (command === "mcp") {
    await serveMcp();
    return;
  }

  try {
    const result = await runCommand(command, rest);
    const envelope = ok(result.command, result.data);
    const data = result.data as { content?: string; text?: string };
    if (result.command === "skills" && data.content && !rest.includes("--json")) {
      process.stdout.write(`${data.content}\n`);
      return;
    }
    if (result.command === "help" && data.text) {
      process.stdout.write(`${data.text}\n`);
      return;
    }
    if (rest.includes("--pretty") && result.command === "snapshot") {
      process.stdout.write(`${prettySnapshot(result.data)}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify(envelope)}\n`);
  } catch (error) {
    const err = asAppError(error);
    process.stdout.write(`${JSON.stringify(fail(command, err))}\n`);
    process.exitCode = err.exit;
  }
}

main();
