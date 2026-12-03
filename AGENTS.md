# droid-grasp

## Purpose

On-device Android UI-automation CLI for AI agents. Reads the accessibility tree with
`uiautomator` and acts with `input`, returning one JSON envelope per command.
Designed as the Android counterpart to vercel-labs/agent-desktop: snapshot with
refs, act on refs, verify, plus an MCP server and a skill.

## Status

v0.1.0. Root backend, no APK, no adb. Multi-window dumps (`--windows`) are the
default so dialogs and split-screen are visible.

## How to run / test

```bash
cd ~/WORKSPACE/droid-grasp
./bin/droid-grasp status
./bin/droid-grasp snapshot -i --pretty
./bin/droid-grasp snapshot --json | head -c 400
npm test
```

`node` 22.6+ is required; this device runs Node 24 with native TypeScript type
stripping, so there is no build step.

## Conventions

- One JSON envelope per command: `{version, ok, command, data|error}`.
- Refs are short (`e<n>`) and snapshot-scoped; long form `@s<snapshotId>:e<n>` is
  still accepted. Stale refs exit 3.
- `snapshot --show both` omits obfuscated resource ids; `--show id` keeps them.
- `snapshot --flat` returns a flat `elements` list; the default is a nested `tree`.
- MCP `android_snapshot` defaults to interactive/labeled elements; `full: true` gives
  the full tree, `flat: true` gives the flat list.
- Errors carry `error.disposition.retry` (`safe` / `unsafe`).
- Device access goes through `src/device.ts`; tree building through
  `src/snapshot.ts`. Keep the backend interface clean so an AccessibilityService
  backend can be added later.
- Do not print logs to stdout in `mcp` mode; stdout is the JSON-RPC channel.
- Never call `screenshot` unless the user explicitly asks. PNG analysis is token-expensive; prefer `snapshot`/`find`.

## Next steps

1. `set-value`/`clear` that actually clears a field (needs a select-all gesture or
   an AccessibilityService backend).
2. Unicode text input.
3. AccessibilityService backend behind the same CLI contract.
4. `skills install` to copy the skill into `~/.agents/skills/`.
5. Optional `--verify` default for actions, with a structural diff.

## Gotchas

- `uiautomator dump --windows` is accepted but undocumented; fall back to a normal
  dump if it fails.
- `uiautomator dump` only sees the focused window in the non-`--windows` mode.
- `input text` is ASCII-only; spaces are sent as `%s`.
- `com.android.systemui` windows are filtered unless `--all-windows`.
- If another UiAutomation client is attached, dumps fail.
- `.run/` holds `ui.xml` and `state.json` (private screen content). Keep it out of
  git and logs.
- Root-created files under `$HOME` need `chown` to the app uid and `restorecon`
  when creating new ones outside this project.
