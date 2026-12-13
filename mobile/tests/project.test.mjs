import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import plist from "plist";
import xcode from "xcode";
import { calendarDraft } from "../src/calendar.ts";

test("Xcode can be parsed, Swift sources and privacy resource belong to App", () => {
  const app = xcode.project("ios/App/App.xcodeproj/project.pbxproj");
  app.parseSync();
  assert.equal(app.getFirstTarget().firstTarget.name, "App");
  const objects = app.hash.project.objects;
  const phases = app.getFirstTarget().firstTarget.buildPhases.map(phase => phase.value);
  for (const [phase, names] of [
    ["PBXSourcesBuildPhase", ["SessionStore.swift", "ImageTransfer.swift", "TwoAPI.swift", "CapacitorView.swift"]],
    ["PBXResourcesBuildPhase", ["PrivacyInfo.xcprivacy", "public", "capacitor.config.json", "LaunchScreen.storyboard"]],
  ]) {
    const build = phases.map(ref => objects[phase][ref]).find(Boolean);
    const files = build.files.map(ref => {
      const id = objects.PBXBuildFile[ref.value].fileRef;
      return objects.PBXFileReference[id]?.path ?? objects.PBXVariantGroup[id].name;
    });
    for (const name of names) assert.ok(files.includes(name), name);
  }
});

test("Russian permission descriptions, ATS and privacy declarations", () => {
  const parse = file => plist.parse(readFileSync("ios/App/App/" + file, "utf8"));
  const info = parse("Info.plist");
  assert.equal(info.CFBundleDisplayName, "TWO");
  assert.deepEqual(info.CFBundleLocalizations, ["ru"]);
  assert.deepEqual(info.CFBundleURLTypes[0].CFBundleURLSchemes, ["two"]);
  assert.equal(info.NSAppTransportSecurity?.NSAllowsArbitraryLoads, undefined);
  for (const name of ["Camera", "PhotoLibrary", "FaceID", "CalendarsWriteOnlyAccess"]) {
    assert.match(info["NS" + name + "UsageDescription"], /[а-я]/i);
  }
  const privacy = parse("PrivacyInfo.xcprivacy");
  assert.equal(privacy.NSPrivacyTracking, false);
  assert.ok(privacy.NSPrivacyCollectedDataTypes.some(item => item.NSPrivacyCollectedDataType.endsWith("PhotosorVideos")));
  for (const item of privacy.NSPrivacyCollectedDataTypes) {
    assert.equal(item.NSPrivacyCollectedDataTypeTracking, false);
    assert.deepEqual(item.NSPrivacyCollectedDataTypePurposes, ["NSPrivacyCollectedDataTypePurposeAppFunctionality"]);
  }
});

test("calendar exports one occurrence, preserves time and handles inclusive all-day ranges", () => {
  const event = { title: "Встреча", occurrenceStart: "2026-03-28T15:00:00+03:00", allDay: false };
  const draft = calendarDraft(event);
  assert.equal(draft.startDate, Date.parse("2026-03-28T12:00:00Z"));
  assert.equal(draft.endDate - draft.startDate, 3_600_000);
  const days = calendarDraft({ ...event, allDay: true, occurrenceEnd: "2026-03-29T23:59:59.999Z" });
  assert.equal(days.endDate, new Date(2026, 2, 30).getTime());
  assert.throws(() => calendarDraft({ ...event, occurrenceStart: "invalid" }));
});
