# droid-grasp

Android UI automation for agents, on the device itself. It reads the accessibility
tree with `uiautomator`, returns JSON with a short ref (`e7`) for every actionable
element, and acts with `input`. Root only; no APK, no adb, no wireless debugging.

```bash
./bin/droid-grasp status
./bin/droid-grasp snapshot -i --pretty
./bin/droid-grasp click e7
./bin/droid-grasp snapshot -i
./bin/droid-grasp snapshot -i --flat
./bin/droid-grasp snapshot --show name   # or: id, both
```

## Why

`uiautomator` and `input` already ship on every Android device. What is missing is
a workflow: compact JSON, snapshot-scoped refs, stale-ref errors, multi-window
handling, and an MCP server. `droid-grasp` is that front-end.

## Multi-window

`snapshot` dumps with `--windows` by default, so permission dialogs, split-screen
panes, and popovers are included. Each window carries `package`, `title`, `type`,
`focused`, and `active`. System UI windows are filtered unless `--all-windows`.
`--flat` returns a flat `elements` list instead of a nested `tree`; `--show both`
omits obfuscated resource ids (`--show id` keeps them).

## Limits

- `input text` is ASCII-only.
- Taps inject real input; do not drive a phone someone is using.
- Canvas-only UIs have no accessibility tree; do not screenshot unless the user explicitly asks (PNG analysis is token-expensive).
- `set-value` taps and types; it does not clear the field.

## Agent integration

```json
{ "mcpServers": { "droid-grasp": { "command": "droid-grasp", "args": ["mcp"] } } }
```

MCP `android_snapshot` defaults to interactive/labeled elements; pass `full: true`
for the full tree and `flat: true` for a flat list.

Or load the guide:

```bash
./bin/droid-grasp skills get droid-grasp
```

## Test

```bash
npm test
```
