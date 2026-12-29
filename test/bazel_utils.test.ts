import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import * as assert from "assert";
import * as sinon from "sinon";
import * as vscode from "vscode";
import * as logger from "../src/extension/logger";
import {
  getBuildFileLineWithSourceFilePath,
  getTargetNameAtBuildFileLocation,
  getBazelWorkspaceFolder,
  getBazelWorkspaceRelativePath,
  locateFile,
  notifyIfUnsupported,
  resolveActiveBazelRoot,
  canonicalizeLabel,
} from "../src/bazel/bazel_utils";

const workspacePath = path.join(
  __dirname,
  "..",
  "..",
  "test",
  "bazel_workspace",
);
const packagePath = path.join(workspacePath, "pkg2", "sub-pkg");
describe("Bazel Utils: getBuildFileLineWithSourceFilePath", () => {
  interface TestCase {
    name: string;
    buildFilePath: string;
    sourceFilePath: string;
    expectedLineNumber: number | undefined;
  }
  const testCases: TestCase[] = [
    {
      name: "should find file in package root",
      buildFilePath: path.join(packagePath, "BUILD"),
      sourceFilePath: path.join(packagePath, "mydata.txt"),
      expectedLineNumber: 8, // Zero-indexed
    },
    {
      name: "should find file in a packages subfolder",
      buildFilePath: path.join(packagePath, "BUILD"),
      sourceFilePath: path.join(packagePath, "subfolder", "foobar.txt"),
      expectedLineNumber: 4, // Zero-indexed
    },
    {
      name: "should return undefined if no match found",
      buildFilePath: path.join(packagePath, "BUILD"),
      sourceFilePath: path.join(packagePath, "does_not_exist.txt"),
      expectedLineNumber: undefined,
    },
  ];

  testCases.forEach(
    ({ name, buildFilePath, sourceFilePath, expectedLineNumber }) => {
      it(name, () => {
        const result = getBuildFileLineWithSourceFilePath(
          buildFilePath,
          sourceFilePath,
        );
        assert.strictEqual(result, expectedLineNumber);
      });
    },
  );
});

describe("Bazel Utils: getTargetNameAtBuildFileLocation", () => {
  interface TestCase {
    name: string;
    buildFilePath: string;
    lineToMatch: string;
    expectedlineNumber: number;
    expectedTargetName: string | undefined;
  }
  const testCases: TestCase[] = [
    {
      name: "should find target name when on target name attribute",
      buildFilePath: path.join(packagePath, "BUILD"),
      lineToMatch: '    name = "foobar",',
      expectedlineNumber: 3, // Zero-indexed
      expectedTargetName: "foobar",
    },
    {
      name: "should find target name when on other attribute",
      buildFilePath: path.join(packagePath, "BUILD"),
      lineToMatch: '    srcs = ["subfolder/foobar.txt"],',
      expectedlineNumber: 4, // Zero-indexed
      expectedTargetName: "foobar",
    },
    {
      name: "should find target name when on opening parenthesis",
      buildFilePath: path.join(packagePath, "BUILD"),
      lineToMatch: "filegroup(",
      expectedlineNumber: 2, // Zero-indexed
      expectedTargetName: "foobar",
    },
    {
      name: "should find target name when on closing parenthesis",
      buildFilePath: path.join(packagePath, "BUILD"),
      lineToMatch: ")",
      expectedlineNumber: 11, // Zero-indexed
      expectedTargetName: "foobar",
    },
    {
      name: "should find target name when inside glob paranthesis",
      buildFilePath: path.join(packagePath, "BUILD"),
      lineToMatch: '            "mydata.txt",',
      expectedlineNumber: 8, // Zero-indexed
      expectedTargetName: "foobar",
    },
    {
      name: "should return undefined if outside target definition",
      buildFilePath: path.join(packagePath, "BUILD"),
      lineToMatch: "# Empty line",
      expectedlineNumber: 1, // Zero-indexed
      expectedTargetName: undefined,
    },
    {
      name: "should return undefined if at end of file",
      buildFilePath: path.join(packagePath, "BUILD"),
      lineToMatch: "# EOF",
      expectedlineNumber: 12, // Zero-indexed
      expectedTargetName: undefined,
    },
  ];

  testCases.forEach(
    ({
      name,
      buildFilePath,
      lineToMatch,
      expectedlineNumber,
      expectedTargetName,
    }) => {
      it(name, () => {
        const buildFileContent = fs
          .readFileSync(buildFilePath, "utf8")
          .trim()
          .replace(/\r\n|\r/g, "\n")
          .split("\n");
        const lineNumber = buildFileContent.indexOf(lineToMatch);
        assert.strictEqual(lineNumber, expectedlineNumber);
        const result = getTargetNameAtBuildFileLocation(
          buildFilePath,
          lineNumber,
        );
        assert.strictEqual(result, expectedTargetName);
      });
    },
  );
});

describe("Bazel Utils: getBazelWorkspaceFolder", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(async () => {
    sandbox.restore();
    // Reset workspacePath configuration after each test
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", undefined, vscode.ConfigurationTarget.Workspace);
  });

  it("auto-detects when workspacePath is not configured", () => {
    const filePath = path.join(workspacePath, "pkg1", "main.py");
    const result = getBazelWorkspaceFolder(filePath);
    assert.strictEqual(result, workspacePath);
  });

  it("auto-detects from a nested subdirectory", () => {
    const filePath = path.join(workspacePath, "pkg2", "sub-pkg", "mydata.txt");
    const result = getBazelWorkspaceFolder(filePath);
    assert.strictEqual(result, workspacePath);
  });

  it("should return undefined for files outside any workspace", () => {
    // Use a path that definitely doesn't have a workspace file
    const filePath = "/tmp/no_workspace_here/somefile.txt";
    const result = getBazelWorkspaceFolder(filePath);
    assert.strictEqual(result, undefined);
  });

  it("should use configured absolute workspacePath when set", async () => {
    // Configure an absolute path to the workspace
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", workspacePath, vscode.ConfigurationTarget.Workspace);

    // Even if we query from a nested module, it should use configured path
    const nestedFilePath = path.join(workspacePath, "nested_module", "BUILD");
    const result = getBazelWorkspaceFolder(nestedFilePath);
    assert.strictEqual(result, workspacePath);
  });

  it("should use configured relative workspacePath when set", async () => {
    // Configure a relative path (relative to VS Code workspace folder)
    // The test workspace is opened at test/bazel_workspace
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", ".", vscode.ConfigurationTarget.Workspace);

    const filePath = path.join(workspacePath, "pkg1", "main.py");
    const result = getBazelWorkspaceFolder(filePath);
    // Should resolve to the workspace folder
    assert.ok(result !== undefined);
  });

  it("falls back when configured workspacePath does not exist", async () => {
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update(
        "path",
        "/nonexistent/path/to/workspace",
        vscode.ConfigurationTarget.Workspace,
      );

    const filePath = path.join(workspacePath, "pkg1", "main.py");
    const result = getBazelWorkspaceFolder(filePath);
    // Should fall back to auto-detection since configured path doesn't exist
    assert.strictEqual(result, workspacePath);
  });

  it("rejects and logs a configured directory without a marker", async () => {
    const markerlessPath = path.join(workspacePath, "non-pkg");
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", markerlessPath, vscode.ConfigurationTarget.Workspace);
    const logError = sandbox.stub(logger, "logError");

    const result = getBazelWorkspaceFolder(
      path.join(markerlessPath, "bar.txt"),
    );

    assert.strictEqual(result, workspacePath);
    assert.strictEqual(logError.callCount, 1);
    assert.strictEqual(
      logError.firstCall.args[0],
      "Configured Bazel workspace path has no workspace marker file",
    );
    assert.ok(logError.firstCall.args.includes(`Path: ${markerlessPath}`));
  });

  it("prefers workspacePath over a nested MODULE.bazel", async () => {
    // This tests the main use case: a subdirectory has its own MODULE.bazel,
    // but the user wants to use the parent workspace.
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", workspacePath, vscode.ConfigurationTarget.Workspace);

    // Query from a file inside nested_module which has its own MODULE.bazel
    const nestedFilePath = path.join(workspacePath, "nested_module", "BUILD");
    const result = getBazelWorkspaceFolder(nestedFilePath);

    // Should return the configured workspace, not the nested one
    assert.strictEqual(result, workspacePath);
  });

  it("does not claim files unrelated to configured workspacePath", async () => {
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", workspacePath, vscode.ConfigurationTarget.Workspace);

    // Somewhere with no workspace marker in any ancestor. This repository
    // itself is a Bazel workspace, so a sibling of the test fixture would
    // resolve to it.
    const unrelatedFile = path.join(
      os.tmpdir(),
      "vscode-bazel-other-workspace",
      "BUILD",
    );
    assert.strictEqual(getBazelWorkspaceFolder(unrelatedFile), undefined);
  });
});

describe("Bazel Utils: workspace model", () => {
  const nestedModulePath = path.join(workspacePath, "nested_module");

  function testWorkspaceFolder(): vscode.WorkspaceFolder {
    const folder = vscode.workspace.getWorkspaceFolder(
      vscode.Uri.file(workspacePath),
    );
    assert.ok(folder);
    return folder;
  }

  async function pin(configuredPath: string | undefined): Promise<void> {
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", configuredPath, vscode.ConfigurationTarget.Workspace);
  }

  afterEach(async () => {
    await pin(undefined);
  });

  it("ignores a nested marker file without a pin", () => {
    assert.strictEqual(
      getBazelWorkspaceFolder(path.join(nestedModulePath, "BUILD")),
      workspacePath,
    );
    assert.deepStrictEqual(resolveActiveBazelRoot(testWorkspaceFolder()), {
      path: workspacePath,
      pinned: false,
    });
  });

  it("applies a pin to the whole folder", async () => {
    await pin("nested_module");

    assert.deepStrictEqual(resolveActiveBazelRoot(testWorkspaceFolder()), {
      path: nestedModulePath,
      pinned: true,
    });
    assert.strictEqual(
      getBazelWorkspaceFolder(path.join(nestedModulePath, "BUILD")),
      nestedModulePath,
    );
    // Outside the pinned root: no fallback to the nearest marker file.
    const outsideFile = path.join(workspacePath, "pkg1", "BUILD");
    assert.strictEqual(getBazelWorkspaceFolder(outsideFile), undefined);
  });
});

describe("Bazel Utils: locateFile", () => {
  let sandbox: sinon.SinonSandbox;
  let temporaryDirectories: string[];
  const nestedModulePath = path.join(workspacePath, "nested_module");
  const rootBuildFile = path.join(workspacePath, "pkg1", "BUILD");

  async function pin(configuredPath: string | undefined): Promise<void> {
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update("path", configuredPath, vscode.ConfigurationTarget.Workspace);
  }

  async function ignore(pathsToIgnore: string[] | undefined): Promise<void> {
    await vscode.workspace
      .getConfiguration("bazel.workspace")
      .update(
        "pathsToIgnore",
        pathsToIgnore,
        vscode.ConfigurationTarget.Workspace,
      );
  }

  /** Creates a file outside every folder, optionally in a Bazel workspace. */
  function createOutsideFile(withMarker: boolean): {
    directory: string;
    file: string;
  } {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "vscode-bazel-outside-"),
    );
    temporaryDirectories.push(directory);
    if (withMarker) {
      fs.writeFileSync(path.join(directory, "MODULE.bazel"), "");
    }
    fs.mkdirSync(path.join(directory, "lib"));
    const file = path.join(directory, "lib", "paths.bzl");
    fs.writeFileSync(file, "");
    return { directory, file };
  }

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    temporaryDirectories = [];
  });

  afterEach(async () => {
    sandbox.restore();
    await pin(undefined);
    await ignore(undefined);
    for (const directory of temporaryDirectories) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("locates a file in the active root", () => {
    const location = locateFile(rootBuildFile);

    assert.strictEqual(location.kind, "activeRoot");
    assert.deepStrictEqual(location.root, {
      path: workspacePath,
      pinned: false,
    });
    assert.strictEqual(location.folder.uri.fsPath, workspacePath);
  });

  it("locates a file in another Bazel workspace", async () => {
    await pin("nested_module");

    const location = locateFile(rootBuildFile);

    assert.strictEqual(location.kind, "inactiveWorkspace");
    assert.strictEqual(location.workspace, workspacePath);
    assert.strictEqual(location.root?.path, nestedModulePath);
    assert.strictEqual(location.folder?.uri.fsPath, workspacePath);
  });

  it("locates a file outside every folder in a Bazel workspace", () => {
    const { directory, file } = createOutsideFile(true);

    const location = locateFile(file);

    assert.strictEqual(location.kind, "inactiveWorkspace");
    assert.strictEqual(location.workspace, directory);
    assert.strictEqual(location.folder, undefined);
    assert.strictEqual(location.root, undefined);
  });

  it("locates a file outside every folder in no Bazel workspace", () => {
    const { file } = createOutsideFile(false);

    const location = locateFile(file);

    assert.strictEqual(location.kind, "noWorkspace");
    assert.strictEqual(location.folder, undefined);
    assert.strictEqual(location.root, undefined);
  });

  it("locates a file in a folder but in no Bazel workspace", async () => {
    // Simulate a VS Code folder without a marker file at or above it. It must
    // be outside the checkout, which has one at its root.
    const { directory, file } = createOutsideFile(false);
    sandbox.stub(vscode.workspace, "getWorkspaceFolder").returns({
      uri: vscode.Uri.file(directory),
      name: "test",
      index: 0,
    });
    await pin(workspacePath);

    const location = locateFile(file);

    assert.strictEqual(location.kind, "noWorkspace");
    assert.deepStrictEqual(location.root, {
      path: workspacePath,
      pinned: true,
    });
    assert.strictEqual(location.folder?.uri.fsPath, directory);
  });

  it("locates an ignored file", async () => {
    await ignore(["pkg1"]);

    assert.strictEqual(locateFile(rootBuildFile).kind, "ignored");
    assert.strictEqual(getBazelWorkspaceFolder(rootBuildFile), undefined);
  });

  describe("notifyIfUnsupported", () => {
    let showInfoMessage: sinon.SinonStub;

    beforeEach(() => {
      showInfoMessage = sandbox
        .stub(logger, "showInfoMessage")
        .resolves(undefined);
    });

    function notifiedMessage(
      fsPath: string,
      start = "This file does not belong to the active Bazel workspace",
    ): string {
      assert.strictEqual(notifyIfUnsupported(fsPath), true);
      assert.strictEqual(showInfoMessage.callCount, 1);
      const message = showInfoMessage.firstCall.args[0] as string;
      // Notifications only show their beginning until expanded.
      assert.ok(message.startsWith(start), message);
      return message;
    }

    it("stays silent for a file in the active root", () => {
      assert.strictEqual(notifyIfUnsupported(rootBuildFile), false);
      assert.strictEqual(showInfoMessage.called, false);
    });

    it("names both workspaces for another Bazel workspace", async () => {
      await pin("nested_module");

      const message = notifiedMessage(rootBuildFile);

      assert.ok(message.includes(`Bazel workspace at ${workspacePath}`));
      assert.ok(
        message.includes("does not belong to the active Bazel workspace"),
      );
      assert.ok(message.includes(nestedModulePath), message);
    });

    it("says there is no Bazel workspace", () => {
      const message = notifiedMessage(createOutsideFile(false).file);

      assert.ok(message.includes("not in any Bazel workspace"), message);
      assert.ok(message.includes("outside every VS Code"), message);
    });

    it("names the setting for an ignored file", async () => {
      await ignore(["pkg1"]);

      const message = notifiedMessage(
        rootBuildFile,
        "Bazel features are unavailable for this file",
      );

      assert.ok(message.includes("bazel.workspace.pathsToIgnore"), message);
    });
  });
});

describe("Bazel Utils: getBazelWorkspaceRelativePath", () => {
  it("returns an empty path for the workspace root", () => {
    assert.strictEqual(
      getBazelWorkspaceRelativePath(workspacePath, workspacePath),
      "",
    );
  });

  it("returns a Bazel-compatible path for a workspace descendant", () => {
    assert.strictEqual(
      getBazelWorkspaceRelativePath(
        workspacePath,
        path.join(workspacePath, "pkg2", "sub-pkg"),
      ),
      "pkg2/sub-pkg",
    );
  });

  it("rejects a parent of the Bazel workspace", () => {
    assert.strictEqual(
      getBazelWorkspaceRelativePath(workspacePath, path.dirname(workspacePath)),
      undefined,
    );
  });

  it("rejects a sibling of the Bazel workspace", () => {
    assert.strictEqual(
      getBazelWorkspaceRelativePath(
        workspacePath,
        path.join(path.dirname(workspacePath), "other_workspace"),
      ),
      undefined,
    );
  });
});

describe("Bazel Utils: canonicalizeLabel", () => {
  it("leaves an absolute label unchanged", () => {
    assert.strictEqual(
      canonicalizeLabel("//pkg:target", "//other"),
      "//pkg:target",
    );
  });

  it("leaves a package-only label unchanged", () => {
    assert.strictEqual(canonicalizeLabel("//pkg/sub", "//other"), "//pkg/sub");
  });

  it("leaves an external repository label unchanged", () => {
    assert.strictEqual(
      canonicalizeLabel("@repo//pkg:target", "//other"),
      "@repo//pkg:target",
    );
  });

  it("resolves a same-package target label against the package", () => {
    assert.strictEqual(canonicalizeLabel(":target", "//pkg"), "//pkg:target");
  });

  it("resolves a bare file label against the package", () => {
    assert.strictEqual(
      canonicalizeLabel("client.py", "//pkg"),
      "//pkg:client.py",
    );
  });

  it("resolves a bare file label in a subdirectory against the package", () => {
    assert.strictEqual(
      canonicalizeLabel("subdir/client.py", "//pkg"),
      "//pkg:subdir/client.py",
    );
  });

  it("resolves a bare label against the root package", () => {
    assert.strictEqual(canonicalizeLabel("client.py", "//"), "//:client.py");
  });
});
