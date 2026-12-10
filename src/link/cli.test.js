import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { invocationSkipsKey, normalizeArgv, parseArgs, run } from "./cli.js";
import { KEY_ARGV_HINT } from "./key.js";
import { linkChildArgs, linkChildEnv, spawnBackground } from "./proc.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin/tfn-link.js");

test("parseArgs reads link flags", () => {
  const parsed = parseArgs([
    "link",
    "--key",
    "tfn_live_abc",
    "--relay-url",
    "http://relay.test",
    "--toc-url",
    "http://toc.test",
    "--debug",
    "--foreground",
  ]);
  assert.equal(parsed.command, "link");
  assert.equal(parsed.options.key, "tfn_live_abc");
  assert.equal(parsed.options.relayUrl, "http://relay.test");
  assert.equal(parsed.options.tocUrl, "http://toc.test");
  assert.equal(parsed.options.debug, true);
  assert.equal(parsed.options.foreground, true);
});

test("a bare key is the link command (main CLI hook and tfn-link --key)", () => {
  const parsed = parseArgs(["--key", "tfn_live_from_hook", "-u", "http://relay.test"]);
  assert.equal(parsed.command, "link");
  assert.equal(parsed.options.key, "tfn_live_from_hook");
  assert.equal(parsed.options.relayUrl, "http://relay.test");
  assert.equal(parsed.options.tocUrl, "http://127.0.0.1:8765");
  assert.equal(parsed.options.foreground, undefined);
});

test("normalizeArgv keeps status and stop, and prepends link for flags", () => {
  assert.deepEqual(normalizeArgv(["status"]), ["status"]);
  assert.deepEqual(normalizeArgv(["stop"]), ["stop"]);
  assert.deepEqual(normalizeArgv(["--help"]), ["--help"]);
  assert.deepEqual(normalizeArgv(["--key", "tfn_live_x"]), ["link", "--key", "tfn_live_x"]);
  assert.equal(parseArgs(["status"]).command, "status");
  assert.equal(parseArgs(["stop"]).command, "stop");
});

test("link does not require --key", () => {
  const parsed = parseArgs(["link", "--relay-url", "http://relay.test"]);
  assert.equal(parsed.command, "link");
  assert.equal(parsed.options.key, undefined);
  assert.equal(parsed.options.relayUrl, "http://relay.test");
  const bare = parseArgs(["--relay-url", "http://relay.test"]);
  assert.equal(bare.command, "link");
  assert.equal(bare.options.key, undefined);
});

test("the bin help names tfn-link, status, and stop", () => {
  const help = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /tfn-link/);
  assert.match(help.stdout, /status/);
  assert.match(help.stdout, /stop/);
  assert.equal(help.stdout.includes("\u2014"), false);
});

test("status reports stopped when nothing is running", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-"));
  const result = spawnSync(process.execPath, [bin, "status"], {
    encoding: "utf8",
    env: { ...process.env, TFN_LINK_HOME: home },
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /tfn-link: stopped/);
});

test("stop signals the recorded pid", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-stop-"));
  const launched = spawnSync(
    process.execPath,
    [
      "-e",
      'const {spawn}=require("child_process"); const child=spawn("sleep",["30"],{detached:true,stdio:"ignore"}); child.unref(); console.log(child.pid);',
    ],
    { encoding: "utf8" }
  );
  assert.equal(launched.status, 0, launched.stderr);
  const pid = Number(launched.stdout.trim());
  assert.ok(pid > 0);
  writeFileSync(
    path.join(home, "status.json"),
    JSON.stringify({ pid, phase: "connected", connected: true })
  );
  const result = spawnSync(process.execPath, [bin, "stop"], {
    encoding: "utf8",
    env: { ...process.env, TFN_LINK_HOME: home },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`stopped \\(pid ${pid}\\)`));
  assert.throws(() => process.kill(pid, 0));
});

const siteKey24 = `tfn_${"b".repeat(24)}`;
const siteKey36 = `tfn_${"a".repeat(36)}`;

function writeExe(dir, name, body) {
  const file = path.join(dir, name);
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
}

test("status, stop, help, and version never take the key path", () => {
  for (const argv of [
    ["status"],
    ["stop"],
    ["--help"],
    ["-h"],
    ["--version"],
    ["-V"],
    ["link", "--help"],
    ["link", "-h"],
  ]) {
    assert.equal(invocationSkipsKey(argv), true, argv.join(" "));
  }
  assert.equal(invocationSkipsKey(["link"]), false);
  assert.equal(invocationSkipsKey(["link", "--foreground"]), false);
  assert.equal(invocationSkipsKey(["--key", siteKey36]), false);
});

test("spawned background env has no TFN_LINK_KEY and the key is one stdin line", async () => {
  const options = {
    key: siteKey36,
    relayUrl: "http://relay.test",
    tocUrl: "http://toc.test",
    debug: true,
  };
  const args = linkChildArgs(options);
  assert.deepEqual(args, ["--relay-url", "http://relay.test", "--toc-url", "http://toc.test", "--debug"]);
  assert.equal(args.includes("--key"), false);
  assert.equal(args.includes(siteKey36), false);

  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-spawn-"));
  const parentEnv = { PATH: "/usr/bin", TFN_LINK_KEY: siteKey36, TFN_LINK_HOME: home };
  const stripped = linkChildEnv(parentEnv, home);
  assert.equal(Object.hasOwn(stripped, "TFN_LINK_KEY"), false);
  assert.equal(stripped.TFN_LINK_HOME, home);

  const written = [];
  let spawned;
  await assert.rejects(
    () =>
      spawnBackground({
        options,
        env: parentEnv,
        waitMs: 200,
        spawnImpl(exe, argv, opts) {
          spawned = { exe, argv, env: opts.env, stdio: opts.stdio };
          return {
            pid: null,
            unref() {},
            stdin: {
              write(chunk) {
                written.push(String(chunk));
              },
              end() {
                written.push("END");
              },
            },
          };
        },
      }),
    /exited before it connected/
  );
  assert.equal(Object.hasOwn(spawned.env, "TFN_LINK_KEY"), false);
  assert.equal(spawned.env.PATH, "/usr/bin");
  assert.equal(spawned.env.TFN_LINK_HOME, home);
  assert.equal(spawned.stdio[0], "pipe");
  assert.equal(spawned.argv.includes("--key"), false);
  assert.equal(spawned.argv.includes(siteKey36), false);
  assert.deepEqual(written, [`${siteKey36}\n`, "END"]);
});

test("cli.js does not hard-code a second runner version", () => {
  const src = readFileSync(path.join(repoRoot, "src/link/cli.js"), "utf8");
  assert.equal(src.includes('VERSION = "'), false);
  assert.match(src, /RUNNER_VERSION/);
});

test("--version and -V print the package.json version and do not read stdin", () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  for (const flag of ["--version", "-V"]) {
    const result = spawnSync(process.execPath, [bin, flag], {
      encoding: "utf8",
      input: "tfn_should_not_be_read\n",
      env: { ...process.env, TFN_LINK_KEY: "" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), pkg.version);
    assert.doesNotMatch(result.stderr, /tfn_should_not_be_read/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /No pairing key/);
  }
});

test("help does not read stdin or require a key", () => {
  for (const args of [["--help"], ["-h"], ["link", "--help"]]) {
    const result = spawnSync(process.execPath, [bin, ...args], {
      encoding: "utf8",
      input: "tfn_should_not_be_read\n",
      env: { ...process.env, TFN_LINK_KEY: "" },
    });
    assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr}`);
    assert.match(result.stdout, /tfn-link/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /No pairing key/);
    assert.equal(result.stdout.includes("\u2014"), false);
  }
  const linkHelp = spawnSync(process.execPath, [bin, "link", "--help"], { encoding: "utf8" });
  assert.match(linkHelp.stdout, /TFN_LINK_KEY/);
  assert.match(linkHelp.stdout, /stdin/);
  assert.equal(linkHelp.stdout.includes("tfn_live_"), false);
});

test("status and stop never read stdin", async () => {
  let reads = 0;
  const readStdin = async () => {
    reads += 1;
    return "tfn_secret";
  };
  await run(["status"], { readStdin, onStatus() {} });
  await run(["stop"], { readStdin, onStop() {} });
  assert.equal(reads, 0);
});

test("stop does not require a key when stdin has a line", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-stop-stdin-"));
  const result = spawnSync(process.execPath, [bin, "stop"], {
    encoding: "utf8",
    input: "tfn_should_not_be_read\n",
    env: { ...process.env, TFN_LINK_HOME: home, TFN_LINK_KEY: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /stopped/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /tfn_should_not_be_read/);
});

test("link without a key exits non-zero and names TFN_LINK_KEY and stdin", () => {
  for (const input of ["\n", "   \n", ""]) {
    const result = spawnSync(process.execPath, [bin, "link"], {
      encoding: "utf8",
      input,
      env: { ...process.env, TFN_LINK_KEY: "" },
      timeout: 10000,
    });
    assert.notEqual(result.status, 0, input);
    const text = `${result.stdout}\n${result.stderr}`;
    assert.match(text, /TFN_LINK_KEY/);
    assert.match(text, /stdin/);
  }
});

test("TFN_LINK_KEY wins and stdin is not read", async () => {
  let reads = 0;
  let seen;
  await run(["link", "--foreground"], {
    env: { TFN_LINK_KEY: siteKey36 },
    stdin: { isTTY: false },
    readStdin: async () => {
      reads += 1;
      return "tfn_fromstdin";
    },
    onLink(options) {
      seen = options;
    },
  });
  assert.equal(reads, 0);
  assert.equal(seen.key, siteKey36);
  assert.equal(seen.keySource, "env");
});

test("an empty TFN_LINK_KEY reads one trimmed stdin line", async () => {
  let seen;
  await run(["link"], {
    env: { TFN_LINK_KEY: "" },
    stdin: { isTTY: false },
    readStdin: async () => `  ${siteKey24}\r`,
    onLink(options) {
      seen = options;
    },
  });
  assert.equal(seen.key, siteKey24);
  assert.equal(seen.keySource, "stdin");
});

test("a TTY without TFN_LINK_KEY does not read stdin", async () => {
  let reads = 0;
  await assert.rejects(
    () =>
      run(["link"], {
        env: {},
        stdin: { isTTY: true },
        readStdin: async () => {
          reads += 1;
          return siteKey36;
        },
        onLink() {
          throw new Error("linked");
        },
      }),
    (error) => {
      assert.match(error.message, /TFN_LINK_KEY/);
      assert.match(error.message, /stdin/);
      assert.equal(error.exitCode, 1);
      return true;
    }
  );
  assert.equal(reads, 0);
});

test("a blank stdin line is not a key", async () => {
  await assert.rejects(
    () =>
      run(["link"], {
        env: { TFN_LINK_KEY: "" },
        stdin: { isTTY: false },
        readStdin: async () => "   \r",
        onLink() {
          throw new Error("linked");
        },
      }),
    (error) => {
      assert.match(error.message, /TFN_LINK_KEY/);
      assert.match(error.message, /stdin/);
      assert.equal(error.exitCode, 1);
      return true;
    }
  );
});

test("--key is the first source and prints the process-list hint", async () => {
  const warnings = [];
  let seen;
  await run(["--key", siteKey36], {
    env: {},
    stdin: { isTTY: true },
    warn: (message) => warnings.push(message),
    onLink(options) {
      seen = options;
    },
  });
  assert.equal(seen.key, siteKey36);
  assert.equal(seen.keySource, "argv");
  assert.deepEqual(warnings, [KEY_ARGV_HINT]);
  assert.equal(warnings.join("\n").includes("deprecated"), false);
  assert.equal(warnings.join("\n").includes(siteKey36), false);
});

test("--key wins over TFN_LINK_KEY and stdin", async () => {
  const warnings = [];
  let reads = 0;
  let seen;
  await run(["link", "--key", siteKey24], {
    env: { TFN_LINK_KEY: siteKey36 },
    stdin: { isTTY: false },
    readStdin: async () => {
      reads += 1;
      return "tfn_from_stdin";
    },
    warn: (message) => warnings.push(message),
    onLink(options) {
      seen = options;
    },
  });
  assert.equal(reads, 0);
  assert.equal(seen.key, siteKey24);
  assert.equal(seen.keySource, "argv");
  assert.deepEqual(warnings, [KEY_ARGV_HINT]);
});

test("a non-site key warns and is still accepted", async () => {
  const warnings = [];
  let seen;
  await run(["link", "--key", "tfn_live_abc"], {
    env: {},
    stdin: { isTTY: true },
    warn: (message) => warnings.push(message),
    onLink(options) {
      seen = options;
    },
  });
  assert.equal(seen.key, "tfn_live_abc");
  assert.equal(seen.keySource, "argv");
  assert.equal(warnings[0], KEY_ARGV_HINT);
  assert.match(warnings.join("\n"), /24 or 36 hex/);
  assert.equal(warnings.join("\n").includes("deprecated"), false);
  assert.equal(warnings.join("\n").includes("tfn_live_abc"), false);
});

test("status prints the runner version and the install VERSION", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-st-"));
  const root = mkdtempSync(path.join(tmpdir(), "tfn-root-"));
  writeFileSync(path.join(root, "VERSION"), "v0.3.3\n");
  const scripts = path.join(root, "scripts");
  mkdirSync(scripts);
  writeExe(scripts, "tfn", "#!/bin/sh\n# Task Force Null unified CLI\n# toc --web\n");
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const result = spawnSync(process.execPath, [bin, "status"], {
    encoding: "utf8",
    input: "tfn_should_not_be_read\n",
    env: { ...process.env, TFN_LINK_HOME: home, PATH: scripts, TFN_LINK_KEY: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /tfn-link: stopped/);
  assert.match(result.stdout, new RegExp(`runner_version: ${pkg.version}`));
  assert.match(result.stdout, /version: v0\.3\.3/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /tfn_should_not_be_read/);
});

test("status prints version null when the install VERSION file is missing", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tfn-link-st-none-"));
  const empty = mkdtempSync(path.join(tmpdir(), "tfn-link-path-"));
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const result = spawnSync(process.execPath, [bin, "status"], {
    encoding: "utf8",
    input: "",
    env: { ...process.env, TFN_LINK_HOME: home, PATH: empty, TFN_LINK_KEY: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`runner_version: ${pkg.version}`));
  assert.match(result.stdout, /version: null/);
});

test("link.sh --key wins, prints the hint, and stays off the node argv", () => {
  const binDir = mkdtempSync(path.join(tmpdir(), "tfn-link-sh-"));
  const record = path.join(binDir, "record");
  writeExe(
    binDir,
    "node",
    `#!/bin/sh
if [ "$1" = "-p" ]; then
  echo 22
  exit 0
fi
printf '%s\\n' "$@" > '${record}.argv'
if [ -n "\${TFN_LINK_KEY+x}" ]; then
  printf '%s' "$TFN_LINK_KEY" > '${record}.key'
else
  printf '%s' unset > '${record}.key'
fi
exit 0
`
  );
  const script = path.join(repoRoot, "scripts/link.sh");
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  delete env.TFN_LINK_KEY;
  const deprecated = spawnSync("bash", [script, "--key", "tfn_fromflag", "--debug"], {
    encoding: "utf8",
    env,
  });
  assert.equal(deprecated.status, 0, deprecated.stderr);
  assert.match(deprecated.stderr, /hint: set TFN_LINK_KEY instead of --key; command-line keys are visible in the process list/);
  assert.doesNotMatch(deprecated.stderr, /deprecated/);
  const argv = readFileSync(`${record}.argv`, "utf8");
  assert.match(argv, /(?:^|\n)link\n/);
  assert.match(argv, /--debug/);
  assert.equal(argv.includes("--key"), false);
  assert.equal(argv.includes("tfn_fromflag"), false);
  assert.equal(readFileSync(`${record}.key`, "utf8"), "tfn_fromflag");

  const winner = spawnSync("bash", [script, "--key", "tfn_fromflag"], {
    encoding: "utf8",
    env: { ...env, TFN_LINK_KEY: "tfn_fromenv" },
  });
  assert.equal(winner.status, 0, winner.stderr);
  assert.match(winner.stderr, /hint: set TFN_LINK_KEY instead of --key/);
  assert.equal(readFileSync(`${record}.key`, "utf8"), "tfn_fromflag");
  assert.equal(readFileSync(`${record}.argv`, "utf8").includes("--key"), false);
  assert.equal(readFileSync(`${record}.argv`, "utf8").includes("tfn_fromflag"), false);
});
