// Packages a staged extension directory into a .vsix with vsce.
//
// Usage: package_vsix.js <staging dir> <output .vsix>
//
// Bazel leaves its outputs read-only and executable (mode 0555), and vsce
// copies each file's mode into the archive. Package from a scratch copy with
// ordinary modes instead, so the .vsix matches what `npm run package`
// produces from a source checkout.

const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const [stagingDir, outFile] = process.argv.slice(2).map((p) => path.resolve(p));

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vsix-"));
const extensionDir = path.join(scratch, "extension");
copyTree(stagingDir, extensionDir);

const result = spawnSync(
  process.execPath,
  [
    require.resolve("@vscode/vsce/vsce"),
    "package",
    "--no-dependencies",
    "--out",
    outFile,
  ],
  { cwd: extensionDir, stdio: "inherit" },
);
fs.rmSync(scratch, { recursive: true, force: true });
if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);

// Copies a directory, following symlinks, and gives the copies ordinary modes.
// Not fs.cpSync: on some Node.js versions it keeps symlinks despite
// `dereference: true`, and they lead into Bazel's read-only inputs.
function copyTree(from, to) {
  fs.mkdirSync(to);
  fs.chmodSync(to, 0o755);
  for (const name of fs.readdirSync(from)) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    if (fs.statSync(source).isDirectory()) {
      copyTree(source, target);
    } else {
      fs.copyFileSync(source, target);
      fs.chmodSync(target, 0o644);
    }
  }
}
