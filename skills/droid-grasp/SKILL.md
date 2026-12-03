---
name: droid-grasp
description: "Drive the local Android device through its accessibility tree with the droid-grasp CLI. Use for on-device GUI tasks: read the screen, tap or type, launch apps, handle dialogs and split-screen, and verify the result. Requires root or an already-granted su."
---

# droid-grasp

`droid-grasp` is an Android UI-automation CLI for the device it runs on. It reads the
accessibility tree with `uiautomator`, returns JSON, and injects real input with
`input`. There is no model inside: you run the loop.

## First run

```bash
droid-grasp status
```

Check `root`, `uiautomator`, `screen`, `awake`, `keyguard`, and `current_app`.
If `root` is false, every device command will fail; run from a root shell or grant su.

## The loop

```bash
droid-grasp snapshot -i                 # 1. observe: interactive + labeled nodes
droid-grasp click e7                    # 2. act on a ref
droid-grasp snapshot -i                 # 3. verify: take a new snapshot
```

A successful click only means Android accepted the event. It does not prove the UI
changed. Always read again.

## Refs

- A ref looks like `e7`; the snapshot's `snapshot_id` scopes it. The long form
  `@s1abcde:e7` is still accepted.
- Refs belong to one snapshot. After any action that changes the UI, take a new
  snapshot. Acting on an old ref returns `STALE_REF` (exit 3).
- `snapshot --root e7` drills into a region from the previous snapshot.

## Windows, dialogs, split-screen

`snapshot` uses `uiautomator dump --windows` by default. It returns every window,
including permission dialogs and split-screen panes, and marks each with `focused`,
`active`, `package`, `title`, and `type`. The `tree` field is the focused window;
`windows` lists the rest.

- `snapshot --all-windows` also includes `com.android.systemui` windows (status bar,
  navigation bar, power menu).
- `snapshot --window 3` returns window index 3 as the tree.
- `snapshot --app com.android.settings` filters to one package.
- `snapshot --focused` falls back to the single focused-window dump.

## Commands

| Need | Command |
|---|---|
| Read screen | `snapshot [-i] [--skeleton] [--root REF] [--app PKG] [--window N] [--show name\|id\|both] [--flat]` |
| Find | `find --text T`, `--id ID`, `--desc D`, `--class C`, `--clickable` |
| Tap | `click REF` or `click X Y`; `--long`, `--double`, `--verify` |
| Type | `type "text" [--ref REF] [--submit]` |
| Replace field | `set-value REF "text"` (taps then types; does not clear) |
| Swipe | `swipe up\|down\|left\|right [--from REF] [--distance N]` |
| Scroll | `scroll [REF] up\|down\|left\|right [--times N]` |
| Keys | `press back\|home\|recents\|enter\|delete\|tab\|escape\|volume_up\|power` |
| Apps | `launch PKG [--wait]`, `list-apps`, `current-app`, `list-windows` |
| Wait | `wait --text T \| --id ID \| --ref REF [--gone] [--timeout S]` |
| Evidence (avoid) | `screenshot [-o PATH]` — only if the user explicitly asks |
| Batch | `batch` with JSON on stdin |
| MCP | `droid-grasp mcp` (stdio) |

`--show` picks element names, resource ids, or both (default `both`). `both` omits
obfuscated ids such as `0_resource_name_obfuscated`; use `id` to include every id.
`--flat` returns a flat `elements` list (no nested `tree`), which is usually smaller
for agents that only need actionable nodes.

## Safety and limits

- **Never call `screenshot` unless the user explicitly asks.** PNG analysis costs many image tokens, time, and reasoning; the accessibility tree is the cheap path. Use `snapshot`/`find` instead.
- **This injects real input.** Unlike a headless accessibility API, taps and swipes
  go to whatever is on screen. Do not run actions while a human is actively using
  the phone unless they asked for it.
- `input text` is **ASCII-only**. Non-ASCII returns `UNSUPPORTED`; `--force` tries
  anyway. For Unicode, an AccessibilityService backend is the future path.
- `snapshot` only sees what apps expose to accessibility. Canvas-only UIs and some
  games show an empty tree; do not screenshot by default — ask the user first.
- The screen may be off or locked. `status` reports `awake` and `keyguard`; press
  `wakeup` and dismiss the keyguard before acting.
- `uiautomator` fails if another UiAutomation client is attached (for example a
  running instrumentation test).
- Screenshots and snapshots contain private screen content. Keep them out of logs. Screenshots are also token-expensive; prefer the tree.

## Retry rules

Retry only when `error.disposition.retry` is `safe` (for example `NOT_FOUND` or
`DEVICE`). `STALE_REF`, `AMBIGUOUS_TARGET`, `POLICY`, and `UNSUPPORTED` need a
different action, not a retry.

## MCP

```json
{
  "mcpServers": {
    "droid-grasp": { "command": "droid-grasp", "args": ["mcp"] }
  }
}
```

Tools are named `android_snapshot`, `android_click`, `android_type`, and so on.
`android_snapshot` returns interactive/labeled elements by default; pass `full: true`
for the full tree and `flat: true` for a flat list. Refs are short (`e7`).
