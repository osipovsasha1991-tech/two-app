import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import xcode from "xcode";
import plist from "plist";
import { parse } from "yaml";
import { notificationRoute, localRoute } from "../src/routes.ts";
import { widgetDates } from "../src/widgets.ts";

const read = path => readFileSync(path, "utf8");

test("3.3.3 routes and APNs only open validated space views", () => {
  const id = "46b3786c-e91d-4c25-a359-342cb398d99e";
  for (const route of [
    "/space?tab=profile&settings=1",
    "/space?tab=collection&module=trips&trip=" + id,
    "/space?tab=collection&module=finance",
    "/space?tab=calendar&createEvent=1",
    "/space?tab=memories&albumTab=shared&album=" + id + "&photo=" + id,
  ]) {
    assert.equal(notificationRoute(route), route);
    assert.equal(localRoute(route), route);
  }
  for (const path of [null, {}, "/space?tab=profile&settings=0", "/space?tab=collection&module=admin",
    "/auth", "/setup", "/space?tab=memories&albumTab=unknown", "/space?tab=home&photo=" + id,
    "/space?next=%2Fauth", "/space?tab=profile&tab=collection", "https://only-two.ru/space",
    "/api/auth/logout", "/join/" + "a".repeat(64)]) assert.equal(notificationRoute(path), null);
});

test("widget snapshot excludes private, hidden, past, automatic and personal details", () => {
  const milestone = { kind: "relationship_start", eventDate: "2021-12-15", sensitive: false, showOnHome: true };
  const shared = { title: "hidden", scope: "couple", visibility: "partner", occurrenceStart: "2026-12-14T11:00:00Z" };
  const past = { ...shared, occurrenceStart: "2026-12-11T00:00:00Z" };
  const earlier = { ...shared, occurrenceStart: "2026-12-14T10:00:00Z" };
  const now = new Date(2026, 11, 12, 12);
  const hidden = [
    { ...milestone, showOnHome: false }, { ...milestone, sensitive: true },
    { ...milestone, kind: "first_sex" }, { ...milestone, eventDate: "2025-02-29" },
  ];
  const filtered = [past, { ...earlier, scope: "personal" }, { ...earlier, visibility: "private" }, { ...earlier, automatic: true }];
  assert.deepEqual(widgetDates(hidden, filtered, now), {});
  assert.deepEqual(widgetDates([...hidden, milestone], [...filtered, shared], now), {
    start: +new Date(2021, 11, 15) / 1000, anniversary: +new Date(2026, 11, 15) / 1000,
    event: Date.parse(shared.occurrenceStart) / 1000,
  });
  assert.deepEqual(widgetDates([{ ...milestone, kind: "wedding", eventDate: "2024-02-29" }], [], now),
    { anniversary: +new Date(2028, 1, 29) / 1000 });
});

test("widget target is embedded, shares only a date model, and signs with the same app group", () => {
  const project = xcode.project("ios/App/App.xcodeproj/project.pbxproj");
  project.parseSync();
  const objects = project.hash.project.objects;
  const [id, widgets] = Object.entries(objects.PBXNativeTarget).find(([, target]) => target.name === "TwoWidgets");
  const app = project.getFirstTarget().firstTarget;
  assert.equal(objects.PBXTargetDependency[app.dependencies[0].value].target, id);
  const phase = app.buildPhases.map(ref => objects.PBXCopyFilesBuildPhase[ref.value]).find(Boolean);
  assert.equal(Number(phase.dstSubfolderSpec), 13);
  assert.equal(objects.PBXBuildFile[phase.files[0].value].fileRef, widgets.productReference);
  const sources = target => target.buildPhases.map(ref => objects.PBXSourcesBuildPhase[ref.value])
    .find(Boolean).files.map(ref => objects.PBXFileReference[objects.PBXBuildFile[ref.value].fileRef].path);
  const model = "Shared/Sources/TwoData/WidgetSnapshot.swift";
  assert.deepEqual(sources(widgets).sort(), [model, "Widgets/TwoWidgets.swift"]);
  assert.ok(sources(app).includes(model));
  for (const name of ["App", "Widgets"]) {
    const entitlements = plist.parse(read("ios/App/" + name + "/" + name + ".entitlements"));
    assert.deepEqual(entitlements["com.apple.security.application-groups"], ["group.ru.only-two.app"]);
    if (name === "App") {
      assert.deepEqual(entitlements["com.apple.developer.associated-domains"], ["applinks:$(TWO_LINK_HOST)"]);
      assert.equal(entitlements["aps-environment"], "$(TWO_PUSH_ENV)");
    }
  }
  const extension = plist.parse(read("ios/App/Widgets/Info.plist"));
  assert.equal(extension.NSExtension.NSExtensionPointIdentifier, "com.apple.widgetkit-extension");
  const code = read("ios/App/Widgets/TwoWidgets.swift");
  assert.match(code, /\.privacySensitive\(\)/);
  assert.doesNotMatch(code, /accessory|URLSession|Keychain/);
  assert.equal(code.split("TwoWidget(type:").length - 1, 3);
});

test("manual CI has no signing, publication or credentials and runs Swift tests", () => {
  const source = read("../.github/workflows/ios-simulator.yml");
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(workflow.jobs.simulator["runs-on"], "xcode-27");
  for (const term of ["npm run ios:sync", "xcrun swift test", "xcodebuild -project",
    "CODE_SIGNING_ALLOWED=NO", "TwoWidgets.appex", "actions/upload-artifact", "if: always()"]) {
    assert.ok(source.includes(term), term);
  }
  assert.doesNotMatch(source, /secrets\.|allowProvisioningUpdates|testflight|exportArchive/i);
  assert.ok(read("ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme").includes('BuildableName="App.app"'));
});

test("image uploader limits bridge messages, supports five MIME types and never retries a failed POST", async () => {
  const { createImageUploader } = await import("../src/upload.ts");
  const calls = [];
  let failed = false;
  const upload = createImageUploader({
    addListener: async () => ({ remove: async () => {} }),
    transfer: async message => {
      calls.push(message.action);
      if (message.action === "append") assert.ok(Buffer.from(message.data, "base64").length <= 512 * 1024);
      if (message.action === "send" && failed) throw new Error();
    },
  });
  const image = mime => new File([new Uint8Array(600000)], "local." + mime, { type: "image/" + mime });
  const target = "https://s3.twcstorage.ru/bucket/";
  const options = { onProgress() {} };
  for (const invalid of ["https://s3.twcstorage.ru.example.invalid/bucket/", "http://s3.twcstorage.ru/bucket/",
    "https://user@s3.twcstorage.ru/bucket/"]) await assert.rejects(upload(invalid, {}, image("png"), options));
  assert.deepEqual(calls, []);
  for (const type of ["jpeg", "png", "webp", "heic", "heif"]) {
    await upload(target, { "Content-Type": "image/" + type }, image(type), options);
    assert.deepEqual(calls.splice(0), ["start", "append", "append", "send"]);
  }
  failed = true;
  await assert.rejects(upload(target, {}, image("png"), options));
  assert.deepEqual(calls, ["start", "append", "append", "send", "cancel"]);
});
