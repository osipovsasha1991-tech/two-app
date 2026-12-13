// Capacitor 9.2 needs a directory link named capacitor-ios for SwiftPM.
// A Windows junction needs no Developer Mode. Limit this CLI process's
// workaround to that one generated link, never replace an existing folder.
if (process.platform === "win32") {
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = path.resolve(__dirname, "../ios/App/CapApp-SPM/symlinks");
  const link = path.join(dir, "capacitor-ios");
  const ios = path.resolve(__dirname, "../node_modules/@capacitor/ios");
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.lstatSync(link, { throwIfNoEntry: false })) fs.symlinkSync(ios, link, "junction");
  if (!fs.lstatSync(link).isSymbolicLink() || fs.realpathSync(link) !== fs.realpathSync(ios)) {
    throw new Error("Unexpected SwiftPM link target.");
  }
  // The CLI compares raw relative link text, while junctions report absolute paths.
  // Return our verified link to both the plugin and the app manifest generators.
  const spm = require("@capacitor/cli/dist/util/capacitor-package.js");
  if (spm.SOURCE_PACKAGE_IDENTITY !== "capacitor-ios") throw new Error("Check Capacitor CLI version.");
  spm.resolveCapacitorPackagePath = async () => link;
}
