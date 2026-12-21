import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  collectBrainFiles,
  isBrainPath,
  isOperatorMemoryPath,
  isWikiPath,
  memoryAnswer,
  OPERATOR_SLUGS,
  operatorMemoryPath,
  resolveInside,
} from "./files.js";

test("brain allowlist rejects wiki, memory, and dotdot paths", () => {
  assert.equal(isBrainPath("brain/doctrine.md"), true);
  assert.equal(isBrainPath("brain/aar-log.md"), true);
  assert.equal(isBrainPath("brain/playbooks/intel.md"), true);
  assert.equal(isBrainPath("missions/web/board.md"), true);
  assert.equal(isBrainPath("wiki/decisions/keep-local.md"), false);
  assert.equal(isBrainPath("wiki/activity/bot.md"), false);
  assert.equal(isBrainPath("memory/operators/command.md"), false);
  assert.equal(isBrainPath("brain/../doctrine.md"), false);
  assert.equal(isBrainPath("../brain/doctrine.md"), false);
  assert.equal(isBrainPath("/brain/doctrine.md"), false);
  assert.equal(isBrainPath("brain\\doctrine.md"), false);
  assert.equal(isBrainPath("missions/web/intel.md"), false);
  assert.equal(isBrainPath("missions/web/mission.md"), false);
  assert.equal(isBrainPath("brain/notes.json"), false);
});

test("operator memory is the six squad files and wiki rejects dotdot", () => {
  assert.deepEqual(OPERATOR_SLUGS.map(operatorMemoryPath), [
    "memory/operators/command.md",
    "memory/operators/lead.md",
    "memory/operators/recon.md",
    "memory/operators/builder.md",
    "memory/operators/medic-qa.md",
    "memory/operators/comms.md",
  ]);
  for (const rel of OPERATOR_SLUGS.map(operatorMemoryPath)) {
    assert.equal(isOperatorMemoryPath(rel), true);
    assert.equal(isBrainPath(rel), false);
  }
  assert.equal(isOperatorMemoryPath("memory/operators/other.md"), false);
  assert.equal(isOperatorMemoryPath("memory/../operators/lead.md"), false);
  assert.equal(isWikiPath("wiki/decisions/keep-local.md"), true);
  assert.equal(isWikiPath("wiki/activity/bot.md"), true);
  assert.equal(isWikiPath("wiki/../secret.md"), false);
  assert.equal(isWikiPath("/etc/passwd"), false);
  assert.equal(isWikiPath("wiki/notes.json"), false);
});

test("collected brain files stay inside the allowlist", () => {
  const root = mkdtempSync(path.join(tmpdir(), "tfn-link-files-"));
  mkdirSync(path.join(root, "brain", "playbooks"), { recursive: true });
  mkdirSync(path.join(root, "missions", "web"), { recursive: true });
  mkdirSync(path.join(root, "wiki", "decisions"), { recursive: true });
  mkdirSync(path.join(root, "memory", "operators"), { recursive: true });
  writeFileSync(path.join(root, "brain", "doctrine.md"), "doctrine");
  writeFileSync(path.join(root, "brain", "playbooks", "intel.md"), "playbook");
  writeFileSync(path.join(root, "missions", "web", "board.md"), "board");
  writeFileSync(path.join(root, "missions", "web", "intel.md"), "intel");
  writeFileSync(path.join(root, "wiki", "decisions", "keep-local.md"), "wiki");
  writeFileSync(path.join(root, "memory", "operators", "command.md"), "memory");
  writeFileSync(path.join(root, "brain", "notes.json"), "{}");
  symlinkSync("/etc/passwd", path.join(root, "brain", "leak.md"));

  const files = collectBrainFiles(root);
  assert.deepEqual(files.map((file) => file.path), [
    "brain/doctrine.md",
    "brain/playbooks/intel.md",
    "missions/web/board.md",
  ]);
  assert.equal(resolveInside(root, "../etc/passwd"), null);
  assert.equal(resolveInside(root, "/etc/passwd"), null);
  assert.deepEqual(memoryAnswer(root, { kind: "file", scope: "wiki", path: "wiki/../secret.md" }), {
    missing: true,
  });
  assert.deepEqual(memoryAnswer(root, { kind: "file", scope: "operators", path: "memory/operators/lead.md" }), {
    missing: true,
  });
  assert.deepEqual(memoryAnswer(root, { kind: "file", scope: "wiki", path: "wiki/decisions/keep-local.md" }), {
    content: "wiki",
  });
});
