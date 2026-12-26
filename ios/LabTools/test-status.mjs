import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "./build-status.mjs";

const app = { id:"6852394799", attributes:{ bundleId:"ru.only-two.app.lab" } };
const build = { attributes:{version:"1", expired:false, processingState:"VALID"} };
const reader = (apps, builds) => async (path, filters) => {
  if (path === "/v1/apps") {
    assert.deepEqual(filters, {bundleId:app.attributes.bundleId});
    return apps;
  }
  assert.equal(path, "/v1/builds");
  assert.deepEqual(filters, {app:app.id, version:"1", "preReleaseVersion.version":"2.0.0",
    "preReleaseVersion.platform":"IOS"});
  return builds;
};
test("an absent build alone allows the first submission", async () => {
  assert.equal(await inspect(reader([app], [])), "PENDING");
  for (const state of ["VALID","FAILED","INVALID","PROCESSING"]) {
    assert.equal(await inspect(reader([app],[{attributes:{...build.attributes, processingState:state}}])),state);
  }
  assert.equal(await inspect(reader([app],[{attributes:{...build.attributes, expired:true}}])),"EXPIRED");
});
test("never confuse TWO Lab with the original app, another build, or an ambiguous result", async () => {
  for (const apps of [[], [app,app], [{...app,id:"6849224130"}],
    [{...app,attributes:{bundleId:"ru.only-two.app.staging"}}]]) {
    await assert.rejects(inspect(reader(apps,[])), /App mismatch/);
  }
  for (const builds of [[build,build], [{attributes:{...build.attributes,version:"18"}}]]) {
    await assert.rejects(inspect(reader([app], builds)), /Build mismatch/);
  }
  await assert.rejects(inspect(reader([app],[{attributes:{...build.attributes,processingState:"UNKNOWN"}}])),
    /Unknown state/);
});
