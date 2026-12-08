import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const layout = await readFile(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");

test("the root layout does not fetch external fonts during a build", () => {
  assert.doesNotMatch(layout, /next\/font\/google/u);
  assert.match(styles, /font-family:\s*Arial,\s*Helvetica,\s*sans-serif/u);
});
