import test from "node:test";
import assert from "node:assert/strict";
import { decodeEntities, parseXml } from "../src/xml.ts";
import {
  buildSnapshot,
  flatten,
  resolveRef,
  stateFromResult,
} from "../src/snapshot.ts";
import { AppError } from "../src/errors.ts";

const single = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.settings" content-desc="" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="Network &amp; internet" resource-id="com.android.settings:id/title" class="android.widget.TextView" package="com.android.settings" content-desc="" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[0,100][1080,200]" />
    <node index="1" text="" resource-id="com.android.settings:id/search" class="android.widget.EditText" package="com.android.settings" content-desc="Search settings" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[100,300][980,400]" />
    <node index="2" text="" resource-id="" class="android.widget.Switch" package="com.android.settings" content-desc="Wi-Fi" clickable="true" enabled="true" focusable="true" checkable="true" checked="true" scrollable="false" long-clickable="false" selected="false" bounds="[900,500][1040,600]" />
  </node>
</hierarchy>`;

const windows = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<displays>
  <display id="0">
    <window index="0" title="" bounds="[0,0][1080,80]" active="false" focused="false" accessibility-focused="false" id="1" layer="1" type="TYPE_SYSTEM">
      <hierarchy rotation="0">
        <node index="0" text="12:00" resource-id="" class="android.widget.TextView" package="com.android.systemui" content-desc="" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[0,0][1080,80]" />
      </hierarchy>
    </window>
    <window index="1" title="Settings" bounds="[0,0][1080,2400]" active="true" focused="true" accessibility-focused="true" id="2" layer="0" type="TYPE_APPLICATION">
      <hierarchy rotation="0">
        <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.settings" content-desc="" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[0,0][1080,2400]">
          <node index="0" text="Wi-Fi" resource-id="com.android.settings:id/title" class="android.widget.TextView" package="com.android.settings" content-desc="" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[0,100][1080,200]" />
        </node>
      </hierarchy>
    </window>
    <window index="2" title="Permission" bounds="[100,800][980,1600]" active="true" focused="false" accessibility-focused="true" id="3" layer="2" type="TYPE_APPLICATION">
      <hierarchy rotation="0">
        <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.permissioncontroller" content-desc="" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[100,800][980,1600]">
          <node index="0" text="Allow" resource-id="com.android.permissioncontroller:id/permission_allow_button" class="android.widget.Button" package="com.android.permissioncontroller" content-desc="" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[500,1400][900,1500]" />
        </node>
      </hierarchy>
    </window>
  </display>
</displays>`;

test("decodes XML entities", () => {
  assert.equal(decodeEntities("a &amp; b &#65; &#x42; &quot;q&quot;"), 'a & b A B "q"');
});

test("parses quoted attribute containing a greater-than sign", () => {
  const root = parseXml('<x a="1 > 0"><y/></x>');
  const x = root.children[0];
  assert.equal(x.attrs.a, "1 > 0");
  assert.equal(x.children[0].name, "y");
});

test("builds a single-window snapshot with refs", () => {
  const result = buildSnapshot(single, { screen: "1080x2400", snapshotId: "stest01" });
  assert.equal(result.windows.length, 1);
  assert.equal(result.tree?.role, "window");
  const nodes = flatten(result.tree);
  const texts = nodes.map((node) => node.name).filter(Boolean);
  assert.ok(texts.includes("Network & internet"));
  assert.ok(texts.includes("Wi-Fi"));
  const switchNode = nodes.find((node) => node.role === "switch");
  assert.ok(switchNode);
  assert.equal(switchNode?.flags?.includes("checked"), true);
  assert.match(switchNode?.ref_id ?? "", /^e\d+$/);
});

test("show selects names, ids, or both", () => {
  const names = buildSnapshot(single, { screen: "1080x2400", snapshotId: "stest07", show: "name" });
  const nameNodes = flatten(names.tree).filter((node) => node.role !== "window");
  assert.ok(nameNodes.some((node) => node.name === "Network & internet"));
  assert.ok(nameNodes.every((node) => node.resource_id === undefined));

  const ids = buildSnapshot(single, { screen: "1080x2400", snapshotId: "stest08", show: "id" });
  const idNodes = flatten(ids.tree).filter((node) => node.role !== "window");
  assert.ok(idNodes.some((node) => node.resource_id === "com.android.settings:id/title"));
  assert.ok(idNodes.every((node) => node.name === undefined));

  const both = buildSnapshot(single, { screen: "1080x2400", snapshotId: "stest09", show: "both" });
  const bothNodes = flatten(both.tree).filter((node) => node.role !== "window");
  assert.ok(
    bothNodes.some(
      (node) => node.name === "Network & internet" && node.resource_id === "com.android.settings:id/title",
    ),
  );
});

test("multi-window dump includes dialogs and filters system UI", () => {
  const result = buildSnapshot(windows, { screen: "1080x2400", snapshotId: "stest02" });
  assert.equal(result.windows.length, 2);
  assert.equal(result.tree?.name, "Settings");
  const all = result.windows.flatMap((window) => flatten(window.tree));
  assert.ok(all.some((node) => node.name === "Allow"));
  assert.ok(!all.some((node) => node.name === "12:00"));
});

test("includeAllWindows keeps system UI", () => {
  const result = buildSnapshot(windows, {
    screen: "1080x2400",
    snapshotId: "stest03",
    includeAllWindows: true,
  });
  assert.equal(result.windows.length, 3);
});

test("app filter selects one package", () => {
  const result = buildSnapshot(windows, {
    screen: "1080x2400",
    snapshotId: "stest04",
    appFilter: "com.android.permissioncontroller",
  });
  assert.equal(result.windows.length, 1);
  assert.equal(result.package, "com.android.permissioncontroller");
});

test("skeleton collapses regions with child_count", () => {
  const result = buildSnapshot(single, {
    screen: "1080x2400",
    snapshotId: "stest05",
    skeleton: true,
    maxDepth: 0,
  });
  const root = result.tree?.children?.[0];
  assert.ok(root);
  assert.equal(root?.child_count, 3);
  assert.equal(root?.children, undefined);
});

test("refs are short and snapshot-scoped; stale refs throw", () => {
  const result = buildSnapshot(windows, { screen: "1080x2400", snapshotId: "stest06" });
  const state = stateFromResult(result);
  const short = resolveRef("e1", state);
  assert.equal(short.info.role, "window");
  assert.equal(resolveRef("@e1", state).key, "e1");
  assert.equal(resolveRef("@stest06:e1", state).info.role, "window");
  assert.throws(
    () => resolveRef("@sother:e1", state),
    (error: unknown) => error instanceof AppError && error.code === "STALE_REF",
  );
  assert.throws(
    () => resolveRef("e999", state),
    (error: unknown) => error instanceof AppError && error.code === "STALE_REF",
  );
});

test("both omits obfuscated resource ids; id keeps them", () => {
  const xml = single.replace(
    "com.android.settings:id/title",
    "com.android.settings:id/0_resource_name_obfuscated",
  );
  const both = buildSnapshot(xml, { screen: "1080x2400", snapshotId: "stest10", show: "both" });
  assert.ok(
    flatten(both.tree).every(
      (node) => node.resource_id !== "com.android.settings:id/0_resource_name_obfuscated",
    ),
  );
  const ids = buildSnapshot(xml, { screen: "1080x2400", snapshotId: "stest11", show: "id" });
  assert.ok(
    flatten(ids.tree).some(
      (node) => node.resource_id === "com.android.settings:id/0_resource_name_obfuscated",
    ),
  );
});

test("unlabeled clickable containers get one short descendant label", () => {
  const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.LinearLayout" package="com.test" content-desc="" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="First label" resource-id="" class="android.widget.TextView" package="com.test" content-desc="" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[0,0][540,100]" />
    <node index="1" text="Second label" resource-id="" class="android.widget.TextView" package="com.test" content-desc="" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" checkable="false" checked="false" selected="false" bounds="[540,0][1080,100]" />
  </node>
</hierarchy>`;
  const result = buildSnapshot(xml, { screen: "1080x2400", snapshotId: "stest12" });
  const container = flatten(result.tree).find((node) => node.children?.length === 2);
  assert.equal(container?.name, "First label");
});
