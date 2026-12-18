import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../server.mjs";

test("server argument parsing defaults to the configured store root", () => {
  assert.equal(parseArgs([]), undefined);
  assert.equal(
    parseArgs(["--workspace-root", "/tmp/workspaces"]),
    "/tmp/workspaces",
  );
});

test("server argument parsing rejects unknown, duplicate, missing, and relative values", () => {
  for (const args of [
    ["--unknown"],
    ["--workspace-root", "/tmp/one", "--workspace-root", "/tmp/two"],
    ["--workspace-root"],
    ["--workspace-root", "--unknown"],
    ["--workspace-root", "relative/path"],
  ]) {
    assert.throws(() => parseArgs(args), /argument|path|once/);
  }
});
