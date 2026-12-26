// Each start of OpenCode's program: what it is given of its own, and that none of it is ever shown.
// Scripted only: no program and no model runs here.

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { ProgramNeedsError, type PermissionMode, type ProgramLaunch } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import { acpLaunch, type AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import type { ProgramCall } from "../../src/name.ts";
import { flush, Heard, ManualClock, OPENCODE_CAPABILITIES, ScriptedAcp } from "./scripted.ts";

const INPUT = {
  cwd: "/work",
  instructions: "",
  env: { PATH: "/usr/bin" },
  model: "local/large",
  startsFolder: join(tempDir("own-start-"), "it's a home", "starts"),
};
const SET = "session/set_config_option";
const ANSWER_WAIT_MS = 30_000;

/**
 * Sessions of `agent`, with each launch and the scripted program it started. `version` is what it
 * prints of its own: none when it says nothing, null when that run never ends.
 */
function starts(
  agent: AcpAgent = OPENCODE,
  make: (acp: ScriptedAcp, index: number) => void = () => {},
  version?: (call: ProgramCall) => string | null | undefined,
) {
  const launches: ProgramLaunch[] = [];
  const programs: ScriptedAcp[] = [];
  const clock = new ManualClock();
  const adapter = new AcpAdapter({
    agent,
    version: "1",
    clock,
    start: (launch) => {
      const acp = new ScriptedAcp();
      make(acp, programs.length);
      launches.push(launch);
      programs.push(acp);
      return acp.process;
    },
    ...(version && {
      startProgram: (call: ProgramCall) => {
        const stdout = version(call);
        return {
          ended:
            stdout === null
              ? new Promise<never>(() => {})
              : Promise.resolve({ code: stdout ? 0 : 1, stdout: stdout ?? "" }),
          stop() {},
        };
      },
    }),
  });
  return { adapter, launches, programs, clock };
}

/** A program that reports `version` as it starts. */
const reporting = (version: string) => (acp: ScriptedAcp) =>
  acp.on("initialize", (call) =>
    call.answer({
      protocolVersion: 1,
      agentCapabilities: OPENCODE_CAPABILITIES,
      agentInfo: { name: "OpenCode", version },
      authMethods: [],
    }),
  );

const ASKS = { ...INPUT, permissionMode: "ask" as const };
const ASKS_NOTHING = { ...INPUT, permissionMode: "full-access" as const };
/** The shell a start's commands run in, when it was given one of its own. */
const shellOf = (launch: ProgramLaunch | undefined) =>
  (JSON.parse(launch!.env!.OPENCODE_CONFIG_CONTENT!) as { shell?: string }).shell;
/** That of a bot with full access, which OpenCode reads as the person's own. */
const fullShellOf = (launch: ProgramLaunch | undefined) => launch!.env!.SHELL;
const secretOf = (launch: ProgramLaunch | undefined) => launch!.env!.OPENCODE_SERVER_PASSWORD!;

describe("#5467: each OpenCode run", () => {
  it("#5467: gets a start of its own", async () => {
    const { adapter, launches } = starts();
    await adapter.openSession(INPUT);
    await adapter.openSession(INPUT);
    const [first, second] = launches;
    for (const { args, env } of launches) {
      expect(args).toEqual([
        "acp",
        "--hostname",
        "127.0.0.1",
        "--no-mdns",
        "--port",
        expect.stringMatching(/^[23]\d{4}$/u),
      ]);
      expect(env).toMatchObject({ PATH: "/usr/bin", OPENCODE_SERVER_USERNAME: "opencode" });
    }
    expect(secretOf(first)).toMatch(/^[0-9a-f]{64}$/u);
    expect(secretOf(second)).toMatch(/^[0-9a-f]{64}$/u);
    expect(secretOf(second)).not.toBe(secretOf(first));
  });

  it("#5467: gets it over anything of that name in the session's environment", async () => {
    const { adapter, launches } = starts();
    const env = { OPENCODE_SERVER_USERNAME: "mine", OPENCODE_SERVER_PASSWORD: "mine" };
    await adapter.openSession({ ...INPUT, env });
    expect(launches[0]!.env).toMatchObject({ OPENCODE_SERVER_USERNAME: "opencode" });
    expect(secretOf(launches[0])).not.toBe("mine");
  });

  it("#5467: gets a new one when its program is started again", async () => {
    const { adapter, launches, programs, clock } = starts(OPENCODE, (acp, index) => {
      if (index === 0) acp.on(SET, undefined);
      acp.on("session/prompt", (call) => {
        acp.say(`It is ${secretOf(launches[index])}.`);
        call.answer({ stopReason: "end_turn" });
      });
    });
    const session = await adapter.openSession(INPUT);
    const heard = new Heard(session);
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await programs[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await vi.waitFor(() => expect(programs).toHaveLength(2));
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    await heard.ended("t2");
    expect(secretOf(launches[1])).not.toBe(secretOf(launches[0]));
    expect(heard.of("message").at(-1)!.text).toBe("It is [hidden].");
  });

  const onUnix = process.platform !== "win32";

  it.runIf(onUnix).each([
    ["that asks", "ask"],
    ["on OpenCode's own rules", undefined],
  ] as const)("#5467: gives a command of a bot %s none of it", async (_, permissionMode) => {
    // A shell of the person's, its folder with a space and a quote in its name.
    const folder = join(tempDir("own-start-"), "it's here");
    mkdirSync(folder);
    const SHELL = join(folder, "zsh");
    symlinkSync("/bin/sh", SHELL);
    const { adapter, launches } = starts();
    const own = { PATH: "/usr/bin:/bin", SHELL, KEPT: "kept" };
    await adapter.openSession({ ...INPUT, ...(permissionMode && { permissionMode }), env: own });
    const { env } = launches[0]!;
    const shell = shellOf(launches[0])!;
    expect(basename(shell)).toBe("zsh");
    const said = execFileSync(shell, ["-c", 'env; echo "$1"', "it", "a  b"], {
      env: env as Record<string, string>,
      encoding: "utf8",
    });
    expect(said).toContain("KEPT=kept\n");
    expect(said).toContain(`SHELL=${SHELL}\n`);
    expect(said).toContain("\na  b\n");
    expect(said).not.toContain("OPENCODE_SERVER_");
    expect(readFileSync(shell, "utf8")).not.toContain(secretOf(launches[0]));
  });

  it.runIf(onUnix).each([
    ["not set", {}, undefined],
    ["on", { npm_config_audit: "true" }, "npm_config_audit=true"],
    ["on, in capitals", { NPM_CONFIG_AUDIT: "true" }, "NPM_CONFIG_AUDIT=true"],
    ["off", { npm_config_audit: "false" }, "npm_config_audit=false"],
  ])(
    "#5467: npm's check of what it installs, %s by the person: a bot's commands have it so",
    async (_, set, line) => {
      const { adapter, launches } = starts();
      await adapter.openSession({ ...ASKS, env: { PATH: "/usr/bin:/bin", ...set } });
      const env = launches[0]!.env as Record<string, string>;
      const said = execFileSync(shellOf(launches[0])!, ["-c", "env"], { env, encoding: "utf8" });
      const lines = said.split("\n").filter((each) => /^npm_config_/iu.test(each));
      expect(lines).toEqual(line === undefined ? [] : [line]);
    },
  );

  it.each([
    ["darwin", "/bin/bash", "bash"],
    ["darwin", "/opt/homebrew/bin/fish", "zsh"],
    ["darwin", undefined, "zsh"],
    ["linux", "/usr/bin/zsh", "zsh"],
    ["linux", "/usr/bin/nu", "bash"],
    ["linux", undefined, "bash"],
  ] as const)("#5467: on %s, a person's shell %s: commands run in %s", (platform, own, name) => {
    const env = { PATH: "/usr/bin:/bin", ...(own === undefined ? {} : { SHELL: own }) };
    const host = { platform, exists: () => true };
    const file = OPENCODE.ownFile!({ env, permissionMode: "ask" }, host)!;
    expect(file.name).toBe(name);
    expect(file.words).toMatch(new RegExp(`^exec '/.*/${name}' "\\$@"$`, "mu"));
  });

  it.runIf(onUnix).each([
    ["not set", {}, undefined],
    ["on", { npm_config_audit: "true" }, "npm_config_audit=true"],
    ["on, in capitals", { NPM_CONFIG_AUDIT: "true" }, "NPM_CONFIG_AUDIT=true"],
    ["off", { npm_config_audit: "false" }, "npm_config_audit=false"],
  ])(
    "#5591: npm's check of what it installs, %s by the person: the commands of a bot with full access have it so",
    async (_, set, line) => {
      for (const version of ["1.19.6", "1.4.11"]) {
        const { adapter, launches } = starts(OPENCODE, reporting(version), () => version);
        const own = { PATH: "/usr/bin:/bin", ...set };
        await adapter.openSession({ ...INPUT, permissionMode: "full-access", env: own });
        const env = launches[0]!.env as Record<string, string>;
        // OpenCode's own start keeps the check off, unless the person set it.
        const kept = Object.entries(env).filter(([name]) => /^npm_config_/iu.test(name));
        expect(kept).toEqual(
          line === undefined ? [["npm_config_audit", "false"]] : Object.entries(set),
        );
        const said = execFileSync(fullShellOf(launches[0])!, ["-c", "env"], {
          env,
          encoding: "utf8",
        });
        const lines = said.split("\n").filter((each) => /^npm_config_/iu.test(each));
        expect(lines).toEqual(line === undefined ? [] : [line]);
        expect(said).not.toContain("OPENCODE_SERVER_");
      }
    },
  );

  it.runIf(onUnix)(
    "#5591: a bot with full access keeps the shell the person has, in OpenCode's settings too",
    async () => {
      const folder = join(tempDir("own-start-"), "it's here");
      mkdirSync(folder);
      const zsh = join(folder, "zsh");
      const fish = join(folder, "fish");
      for (const each of [zsh, fish]) symlinkSync("/bin/sh", each);
      for (const [SHELL, name] of [
        [zsh, "zsh"],
        // OpenCode runs no command in this one: it takes the system's, and so does the bot.
        [fish, "bash"],
        [undefined, "bash"],
      ] as const) {
        const { adapter, launches } = starts();
        const env = { PATH: "/usr/bin:/bin", ...(SHELL && { SHELL }) };
        await adapter.openSession({ ...INPUT, permissionMode: "full-access", env });
        // Nothing in the start's settings goes over a shell the person's own settings name.
        expect(shellOf(launches[0])).toBeUndefined();
        const shell = fullShellOf(launches[0])!;
        if (process.platform === "linux") expect(basename(shell)).toBe(name);
        const said = execFileSync(shell, ["-c", 'env; echo "$1"', "it", "a  b"], {
          env: launches[0]!.env as Record<string, string>,
          encoding: "utf8",
        });
        const lines = said.split("\n");
        expect(lines.filter((each) => each.startsWith("SHELL="))).toEqual(
          SHELL ? [`SHELL=${SHELL}`] : [],
        );
        expect(lines).toContain("a  b");
      }
    },
  );

  it("#5591: no shell of its own is made on Windows, at either access", () => {
    const host = { platform: "win32" as const, exists: () => true };
    for (const permissionMode of ["ask", "full-access"] as const)
      expect(OPENCODE.ownFile!({ env: {}, permissionMode }, host)).toBeUndefined();
  });

  /** Where no folder can be made: a file stands in the way. */
  const nowhere = () => {
    const file = join(tempDir("own-start-"), "file");
    writeFileSync(file, "");
    return join(file, "starts");
  };

  const NOT_SET_UP =
    "This bot asks before changes, and Clawtrate couldn't set that up safely for OpenCode here, so nothing was started.";
  it.runIf(onUnix).each([nowhere, () => undefined])(
    "#5591: a bot that asks first doesn't start where that file can't be put (%#)",
    async (starting) => {
      const { adapter, launches } = starts();
      const { startsFolder: _, ...input } = ASKS;
      const startsFolder = starting();
      const opened = adapter.openSession({ ...input, ...(startsFolder && { startsFolder }) });
      await expect(opened).rejects.toMatchObject({
        ...{ name: "NoStartFileError", why: "other", message: NOT_SET_UP },
      });
      expect(launches).toEqual([]);
    },
  );

  it.runIf(onUnix && process.getuid?.() !== 0)(
    "#5591: a bot that asks first says when that folder can't be written to, and starts once it can",
    async () => {
      const { adapter, launches } = starts();
      const startsFolder = join(tempDir("own-start-"), "starts");
      mkdirSync(startsFolder, { mode: 0o500 });
      await expect(adapter.openSession({ ...ASKS, startsFolder })).rejects.toMatchObject({
        why: "not-writable",
        message: `${NOT_SET_UP} Clawtrate can't write to its folder program-starts. Let your account write there, then try again.`,
      });
      expect(launches).toEqual([]);
      chmodSync(startsFolder, 0o700);
      await adapter.openSession({ ...ASKS, startsFolder });
      expect(shellOf(launches[0])).toContain(startsFolder);
    },
  );

  const onBash = onUnix && existsSync("/bin/bash");
  /** The bash 3.2 of macOS says more, and imports less, in POSIX mode than a later one. */
  const isOld = (version: string) => version.startsWith("3.");
  const bashVersion = onBash
    ? execFileSync("/bin/bash", ["-c", "echo $BASH_VERSION"], { encoding: "utf8" }).trim()
    : "";
  const oldBash = isOld(bashVersion);
  /**
   * How many times bash `version` says that `SHELLOPTS` is read-only, at least and at most: the
   * person's own shell, and a bot's, where the file and that shell each start one. An old bash says
   * it where the person exports it and POSIX mode is turned on.
   */
  const saysReadOnly = (version: string, more: Record<string, string>, reads: boolean) => {
    const none = { theirs: [0, 0], bots: [0, 0] } as const;
    if (!isOld(version) || more.SHELLOPTS === undefined) return none;
    if (more.POSIXLY_CORRECT === undefined)
      return reads ? ({ theirs: [0, 0], bots: [1, 2] } as const) : none;
    return reads
      ? ({ theirs: [0, 1], bots: [0, 2] } as const)
      : ({ theirs: [1, 1], bots: [2, 2] } as const);
  };
  /** That `stderr` has that line so many times, and nothing else. */
  const hasOnly = (stderr: string, [least, most]: readonly [number, number]) => {
    const lines = stderr.split("\n").filter((line) => line !== "");
    expect(lines.filter((line) => !line.endsWith(": SHELLOPTS: readonly variable"))).toEqual([]);
    expect(lines.length).toBeGreaterThanOrEqual(least);
    expect(lines.length).toBeLessThanOrEqual(most);
  };
  /** A file that says so each time a shell reads it first, as `BASH_ENV` has bash do. */
  const readFirst = () => {
    const file = join(tempDir("own-start-"), "first");
    writeFileSync(file, "echo READ FIRST\n");
    return { BASH_ENV: file };
  };
  const BOTS = [
    ["ask", shellOf],
    ["full-access", fullShellOf],
  ] as const;
  /** What `script` says in the person's own bash and in the shell of either kind of bot. */
  const inEach = async (more: Record<string, string>, script: string) => {
    const env = { PATH: "/usr/bin:/bin", SHELL: "/bin/bash", ...more };
    const said = (file: string) => {
      const { stdout, stderr } = spawnSync(file, ["-c", script], {
        ...{ env, encoding: "utf8" },
        // With a pipe there, bash takes itself for one of ssh's and reads another file first.
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { stdout, stderr };
    };
    const bots = [];
    for (const [permissionMode, of] of BOTS) {
      const { adapter, launches } = starts();
      await adapter.openSession({ ...INPUT, permissionMode, env });
      const shell = of(launches[0])!;
      bots.push({ ...said(shell), first: readFileSync(shell, "utf8").split("\n")[0] });
    }
    return { theirs: said("/bin/bash"), bots };
  };

  it.runIf(onBash).each([
    ["exports SHELLOPTS", { SHELLOPTS: "braceexpand:hashall" }, "posix off"],
    ["exports it with posix", { SHELLOPTS: "braceexpand:posix" }, "posix on"],
    ["sets POSIXLY_CORRECT", { POSIXLY_CORRECT: "1" }, "posix on"],
    ["does both", { POSIXLY_CORRECT: "1", SHELLOPTS: "braceexpand" }, "posix on"],
    ["exports BASHOPTS", { BASHOPTS: "cmdhist:extglob" }, "posix off"],
    ["has some of them on", { BASHOPTS: "extglob:inherit_errexit" }, "posix off"],
    [
      "has all of POSIX mode's on",
      { BASHOPTS: "expand_aliases:inherit_errexit:shift_verbose" },
      "posix off",
    ],
    ["exports both lists", { BASHOPTS: "extglob", SHELLOPTS: "braceexpand" }, "posix off"],
    ["exports one in posix mode", { BASHOPTS: "extglob", POSIXLY_CORRECT: "1" }, "posix on"],
    ["does none of it", {}, "posix off"],
  ] as const)(
    "#5591: a person who %s has their own bash with its options as it is without Clawtrate, with a file it reads first or not",
    async (_, more, posix) => {
      const script = 'shopt -o; shopt; echo "$SHELLOPTS $BASHOPTS $POSIXLY_CORRECT"';
      for (const first of [{}, readFirst()]) {
        const reads = "BASH_ENV" in first;
        const { theirs, bots } = await inEach({ ...more, ...first }, script);
        expect(theirs.stdout.replace(/[ \t]+/gu, " ")).toContain(`\n${posix}\n`);
        // Read once, by the person's own shell, and never in POSIX mode.
        const times = reads && posix === "posix off" ? 1 : 0;
        expect(theirs.stdout.split("READ FIRST")).toHaveLength(times + 1);
        const says = saysReadOnly(bashVersion, more, reads);
        hasOnly(theirs.stderr, says.theirs);
        for (const bot of bots) {
          expect(bot.first).toBe(reads ? "#!/bin/bash --posix" : "#!/bin/bash");
          expect(bot.stdout).toBe(theirs.stdout);
          hasOnly(bot.stderr, says.bots);
        }
      }
    },
  );

  /** What bash exports for a function `name` that says `word`. */
  const exportedFunction = (name: string, word: string): Record<string, string> => {
    const script = `function ${name} { command echo ${word}; }; builtin export -f ${name}; command env`;
    const said = execFileSync("/bin/bash", ["-c", script], {
      env: { PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    const key = said.split("\n").find((each) => each.includes("FUNC") && each.includes(name))!;
    return { [key.slice(0, key.indexOf("="))]: `() {  command echo ${word}\n}` };
  };

  it.runIf(onBash)(
    "#5591: a person's function with a hyphen in its name works in a bot's commands, with nothing said",
    async () => {
      const mine = exportedFunction("my-fn", "hello");
      const { theirs, bots } = await inEach(mine, "my-fn");
      expect(theirs).toEqual({ stdout: "hello\n", stderr: "" });
      for (const bot of bots) expect(bot).toMatchObject(theirs);
      // With a file bash reads first, bash says that it can't import it: an old one also loses it.
      const read = await inEach({ ...mine, ...readFirst() }, "my-fn");
      expect(read.theirs).toEqual({ stdout: "READ FIRST\nhello\n", stderr: "" });
      for (const bot of read.bots) {
        expect(bot.stdout).toBe(oldBash ? "READ FIRST\n" : read.theirs.stdout);
        expect(bot.stderr).toContain("importing function definition for `my-fn'");
      }
    },
  );

  it.runIf(onUnix).each([
    ["#!/bin/bash", true, () => ({})],
    ["#!/bin/bash --posix", true, readFirst],
    ["#!/bin/sh", false, () => ({})],
    ["#!/bin/sh", false, readFirst],
  ] as const)(
    "#5591: with %s first (bash there: %s, %#), a command of either kind of bot gets only what the person has",
    (line, bash, more) => {
      if (bash && !onBash) return;
      const host = {
        platform: "linux" as const,
        exists: (path: string) => (bash || path !== "/bin/bash") && existsSync(path),
      };
      const env = { PATH: "/usr/bin:/bin", SHELL: "/bin/sh", KEPT: "kept", ...more() };
      for (const [permissionMode] of BOTS) {
        const { words } = OPENCODE.ownFile!({ env, permissionMode }, host)!;
        expect(words.split("\n")[0]).toBe(line);
        const file = join(tempDir("own-start-"), "shell");
        writeFileSync(file, words, { mode: 0o700 });
        const given = {
          ...{ ...env, SHELL: file, npm_config_audit: "false" },
          ...{ OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: "made up" },
        };
        const said = execFileSync(file, ["-c", "/usr/bin/env"], { env: given, encoding: "utf8" });
        expect(said).toContain("KEPT=kept\n");
        expect(said).not.toMatch(/OPENCODE_SERVER_|made up|npm_config_audit/u);
        expect(said).toContain(`SHELL=${permissionMode === "full-access" ? "/bin/sh" : file}\n`);
      }
    },
  );

  it.each([{}, { SHELL: "/bin/bash" }])(
    "#5591: a bot with full access whose file can't be put starts with the shell the person has: %o",
    async (own) => {
      const { adapter, launches } = starts();
      const env = { ...INPUT.env, ...own };
      await adapter.openSession({
        ...INPUT,
        permissionMode: "full-access",
        env,
        startsFolder: nowhere(),
      });
      expect(fullShellOf(launches[0])).toBe(env.SHELL);
      expect(shellOf(launches[0])).toBeUndefined();
    },
  );

  it.runIf(onUnix && existsSync("/bin/bash")).each([
    ["that asks", "ask", shellOf],
    ["with full access", "full-access", fullShellOf],
  ] as const)(
    "#5591: the commands of a bot %s have every variable and function the person has, whatever its name",
    async (_, permissionMode, of) => {
      const { adapter, launches } = starts();
      const name = "npm_config_//r.example/:_authToken";
      const env = { PATH: "/usr/bin:/bin", SHELL: "/bin/bash", [name]: "made up" };
      await adapter.openSession({ ...INPUT, permissionMode, env });
      const shell = of(launches[0])!;
      const run = (file: string, args: string[]) =>
        execFileSync(file, args, {
          env: launches[0]!.env as Record<string, string>,
          encoding: "utf8",
        });
      const theirs = run("/bin/bash", ["-c", "env"]);
      expect(theirs).toContain(`${name}=made up\n`);
      expect(run(shell, ["-c", "env"])).toContain(`${name}=made up\n`);
      const exported = 'hi() { echo hello; }; export -f hi; exec "$0" -c hi';
      expect(run("/bin/bash", ["-c", exported, shell])).toBe("hello\n");
    },
  );

  it.runIf(onBash).each([
    ["unset", {}],
    ["export", {}],
    ["exec", {}],
    ["unset", { SHELLOPTS: "braceexpand" }],
    ["export", { SHELLOPTS: "braceexpand" }],
    ["exec", { SHELLOPTS: "braceexpand" }],
    // One that POSIX mode doesn't keep out.
    ["shopt", { BASHOPTS: "extglob" }],
  ])(
    "#5591: a person's own function named %s doesn't get in the file's way, with %o exported",
    (name, more) => {
      // It says what it is given.
      const mine = exportedFunction(name, "mine; /usr/bin/env");
      const first = name === "shopt" && readFirst();
      const env = { PATH: "/usr/bin:/bin", SHELL: "/bin/bash", ...more, ...first, ...mine };
      for (const [permissionMode] of BOTS) {
        const host = { platform: "linux" as const, exists: existsSync };
        const { words } = OPENCODE.ownFile!({ env, permissionMode }, host)!;
        // It takes back POSIX mode and its options last: from there on that function counts again.
        const kinds = words.split("\n").map((line) => line.split(" ")[0]);
        const takesBack = "SHELLOPTS" in more ? ["set"] : "BASHOPTS" in more ? ["shopt"] : [];
        const sets = permissionMode === "full-access" ? ["unset", "export"] : ["unset"];
        expect(kinds.slice(1)).toEqual([...sets, ...takesBack, "exec", ""]);
        const file = join(tempDir("own-start-"), "shell");
        writeFileSync(file, words, { mode: 0o700 });
        const { stdout } = spawnSync(file, ["-c", "/usr/bin/env"], {
          env: {
            ...env,
            OPENCODE_SERVER_USERNAME: "opencode",
            OPENCODE_SERVER_PASSWORD: "made up",
          },
          encoding: "utf8",
        });
        expect(stdout).not.toMatch(/OPENCODE_SERVER_|made up/u);
      }
    },
  );

  it.each(["ask", undefined] as const)(
    "#5591: only a bot with full access has the person's SHELL set in its file, not one on %s",
    (permissionMode) => {
      const host = { platform: "linux" as const, exists: () => true };
      const env = { SHELL: "/bin/bash" };
      const wordsOf = (mode: PermissionMode | undefined) =>
        OPENCODE.ownFile!({ env, ...(mode && { permissionMode: mode }) }, host)!.words;
      expect(wordsOf("full-access")).toContain("export SHELL='/bin/bash'\n");
      expect(wordsOf(permissionMode)).not.toMatch(/\bSHELL\b/u);
    },
  );

  /** A bot's session whose turns end by themselves, and the file its start has. */
  const running = async (permissionMode: PermissionMode | undefined, startsFolder: string) => {
    const { adapter, launches, programs } = starts(OPENCODE, (acp) =>
      acp.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" })),
    );
    const input = { ...INPUT, startsFolder, ...(permissionMode && { permissionMode }) };
    const session = await adapter.openSession(input);
    const heard = new Heard(session);
    const file = (permissionMode === "full-access" ? fullShellOf : shellOf)(launches.at(-1))!;
    const turn = async (turnId: string) => {
      await session.startTurn({ turnId, text: "hi", files: [] });
      return heard.ended(turnId);
    };
    const prompts = () =>
      programs[0]!.sent.filter(({ method }) => method === "session/prompt").length;
    return { session, turn, file, prompts, program: programs[0]!, again: input, adapter, launches };
  };

  const MODES = [
    ["OpenCode's own rules", undefined],
    ["full access", "full-access"],
  ] as const;

  it.runIf(onUnix).each(MODES)(
    "#5591: with %s, only this account can open the file, and one that is gone is back with the next message",
    async (_, permissionMode) => {
      const root = join(tempDir("own-start-"), "starts");
      const { session, turn, file } = await running(permissionMode, root);
      const words = readFileSync(file, "utf8");
      const closed = () => {
        for (const each of [file, dirname(file), root]) {
          const { mode, uid } = statSync(each);
          expect([uid, mode & 0o077]).toEqual([process.getuid!(), 0]);
        }
      };
      expect(dirname(dirname(file))).toBe(root);
      closed();
      for (const [at, gone] of [file, dirname(file), root].entries()) {
        rmSync(gone, { recursive: true });
        expect(await turn(`t${at}`)).toMatchObject({ outcome: "finished" });
        expect(readFileSync(file, "utf8")).toBe(words);
        closed();
      }
      await session.close();
      expect(existsSync(dirname(file))).toBe(false);
    },
  );

  const elsewhere = (path: string) => {
    const other = join(tempDir("own-start-"), "other");
    cpSync(path, other, { recursive: true });
    rmSync(path, { recursive: true });
    symlinkSync(other, path);
  };
  it.runIf(onUnix).each([
    ["its words were changed", (file: string) => writeFileSync(file, "#!/bin/sh\n")],
    ["others can open it", (file: string) => chmodSync(file, 0o755)],
    ["it is a link", elsewhere],
    ["others can open its folder", (file: string) => chmodSync(dirname(file), 0o777)],
    ["its folder is a link", (file: string) => elsewhere(dirname(file))],
    [
      "others can open the folder around",
      (file: string) => chmodSync(dirname(dirname(file)), 0o755),
    ],
    [
      "another account has it",
      () => {
        const own = process.getuid!();
        const asked = vi.spyOn(process, "getuid").mockReturnValue(own + 1);
        onTestFinished(() => asked.mockRestore());
      },
    ],
  ])("#5591: a message is not sent when %s, and OpenCode is started anew", async (_, change) => {
    for (const [, permissionMode] of MODES) {
      const root = join(tempDir("own-start-"), "starts");
      const at = await running(permissionMode, root);
      expect(await at.turn("t1")).toMatchObject({ outcome: "finished" });
      change(at.file);
      expect(await at.turn("t2")).toMatchObject({
        outcome: "failed",
        failure: { kind: "other", message: expect.stringContaining("Nothing was sent.") },
      });
      expect(at.prompts()).toBe(1);
      expect(at.program.stops).toBe(1);
      vi.restoreAllMocks();
      await at.adapter.openSession(at.again);
      const next = (permissionMode ? fullShellOf : shellOf)(at.launches.at(-1))!;
      expect(dirname(next)).not.toBe(dirname(at.file));
      expect(readFileSync(next, "utf8")).toContain("exec ");
    }
  });

  it.runIf(onUnix)("#5591: is kept for a program that was started again, too", async () => {
    const { adapter, launches, programs, clock } = starts(OPENCODE, (acp, index) => {
      if (index === 0) acp.on(SET, undefined);
      acp.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" }));
    });
    const session = await adapter.openSession(ASKS_NOTHING);
    const heard = new Heard(session);
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await programs[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await vi.waitFor(() => expect(programs).toHaveLength(2));
    const [before, now] = launches.map((launch) => fullShellOf(launch)!);
    expect(existsSync(before!)).toBe(false);
    rmSync(now!);
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    await heard.ended("t2");
    expect(existsSync(now!)).toBe(true);
    expect(existsSync(before!)).toBe(false);
  });

  it.runIf(onUnix)("#5467: keeps that file only while it runs", async () => {
    const { adapter, launches, programs } = starts();
    const session = await adapter.openSession(ASKS);
    await adapter.openSession(ASKS);
    const [first, second] = launches.map((launch) => dirname(shellOf(launch)!));
    expect(second).not.toBe(first);
    expect(statSync(first!).mode & 0o077).toBe(0);
    await session.close();
    expect(existsSync(first!)).toBe(false);
    expect(existsSync(second!)).toBe(true);
    programs[1]!.exit({ status: "success" });
    expect(existsSync(second!)).toBe(false);
  });

  it("#5467: shows none of it in an argument, an event or an error", async () => {
    const { adapter, launches } = starts(OPENCODE, (acp) =>
      acp.on("session/prompt", (call) => {
        acp.say(`It is ${secretOf(launches[0])}.`);
        call.fail(-32_000, `Failed with ${secretOf(launches[0])}`);
      }),
    );
    const session = await adapter.openSession(INPUT);
    const heard = new Heard(session);
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await heard.ended("t1");
    await flush();
    const secret = secretOf(launches[0]);
    expect(launches[0]!.args.join(" ")).not.toContain(secret);
    expect(JSON.stringify(heard.events)).toContain("[hidden]");
    expect(JSON.stringify(heard.events)).not.toContain(secret);

    let file = "";
    const broken = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      start: (launch) => {
        file = shellOf(launch) ?? "none";
        throw new Error(`could not start with ${secretOf(launch)}`);
      },
    });
    await expect(broken.openSession(ASKS)).rejects.toThrow("could not start with [hidden]");
    expect(file).not.toBe("");
    expect(existsSync(file)).toBe(false);
  });
});

describe("#5467: npm's check of what OpenCode installs for itself", () => {
  const npmOf = (env: Readonly<Record<string, string>> | undefined) =>
    Object.entries(env ?? {}).filter(([name]) => /^npm_config_/iu.test(name));
  const OFF = [["npm_config_audit", "false"]];

  it.each([
    ["1.19.6", 2],
    ["1.4.11", 3],
    ["", 3],
  ])(
    "#5467: is off in every start of version %s, and nothing else of npm",
    async (version, all) => {
      const calls: ProgramCall[] = [];
      const { adapter, launches } = starts(OPENCODE, undefined, (call) => {
        calls.push(call);
        return version;
      });
      await adapter.openSession({ ...INPUT, permissionMode: "full-access" });
      const every = [...calls, ...launches];
      expect(every).toHaveLength(all);
      for (const { env } of every) expect(npmOf(env)).toEqual(OFF);
    },
  );

  it.each(["npm_config_audit", "NPM_CONFIG_AUDIT", "Npm_Config_Audit"])(
    "#5591: on Windows, %s set by the person is the only one OpenCode is started with",
    (name) => {
      const host = { platform: "win32" as const, exists: () => true };
      for (const value of ["true", "false"]) {
        const given = { cwd: "C:\\work", env: { [name]: value } };
        const { env } = acpLaunch(OPENCODE, "C:\\opencode.exe", given, host);
        expect(npmOf(env)).toEqual([[name, value]]);
      }
      const { env } = acpLaunch(OPENCODE, "C:\\opencode.exe", { cwd: "C:\\work", env: {} }, host);
      expect(npmOf(env)).toEqual(OFF);
    },
  );

  it.each(["npm_config_audit", "NPM_CONFIG_AUDIT"])(
    "#5467: stays as the person set it with %s",
    async (name) => {
      const { adapter, launches } = starts();
      await adapter.openSession({ ...INPUT, env: { ...INPUT.env, [name]: "true" } });
      expect(npmOf(launches[0]!.env)).toEqual([[name, "true"]]);
    },
  );
});

describe("#5467: OpenCode's version, read before each start", () => {
  const OWN = expect.stringMatching(/^[23]\d{4}$/u);
  const LOCAL = ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN];
  const opening = async (version: string | undefined, permissionMode: PermissionMode) => {
    const calls: ProgramCall[] = [];
    const { adapter, launches } = starts(OPENCODE, undefined, (call) => {
      calls.push(call);
      return version;
    });
    const opened = await adapter.openSession({ ...INPUT, permissionMode }).then(
      () => "opened",
      (error: Error) => error.message,
    );
    expect(calls.map(({ args, cwd }) => ({ args, cwd }))).toEqual([
      { args: ["--version"], cwd: "/work" },
    ]);
    return { opened, launches };
  };

  it.each(["1.16.0\n", "1.16.100", "1.17.0", "v1.19.6", "1.99.0", "opencode v1.19.6"])(
    "#5467: %s runs a bot in either mode, with all of a start's own",
    async (version) => {
      for (const mode of ["ask", "full-access"] as const) {
        const { opened, launches } = await opening(version, mode);
        expect(opened).toBe("opened");
        expect(launches[0]!.args).toEqual(LOCAL);
        expect(secretOf(launches[0])).toMatch(/^[0-9a-f]{64}$/u);
      }
    },
  );

  it.each(["1.0.216", "1.1.14", "1.9.40", "1.15.13"])(
    "#5467: %s runs a bot with full access, and asks for an update before one that asks",
    async (version) => {
      const full = await opening(version, "full-access");
      expect(full.opened).toBe("opened");
      expect(full.launches[0]!.args).toEqual(LOCAL);
      expect(full.launches[0]!.env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
      expect(full.launches[0]!.env!.OPENCODE_CONFIG_CONTENT).not.toContain("shell");
      const asks = await opening(version, "ask");
      expect(asks.opened).toBe("Update OpenCode to use Ask before changes.");
      expect(asks.launches).toEqual([]);
    },
  );

  it.each(["0.15.31", "1.0.0", "1.0.215"])(
    "#5467: %s asks for an update before any bot",
    async (version) => {
      for (const mode of ["ask", "full-access"] as const) {
        const { opened, launches } = await opening(version, mode);
        expect(opened).toBe("Update OpenCode to use this bot.");
        expect(launches).toEqual([]);
      }
    },
  );

  it.each([undefined, "", "local"])(
    "#5467: one that can't be read (%s) runs only a bot with full access",
    async (version) => {
      const full = await opening(version, "full-access");
      expect(full.opened).toBe("opened");
      expect(full.launches[0]!.args).toEqual(["acp"]);
      expect(full.launches[0]!.env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
      const asks = await opening(version, "ask");
      expect(asks.opened).toBe("Update OpenCode to use Ask before changes.");
      expect(asks.launches).toEqual([]);
    },
  );

  it.each([
    "2.0.0",
    "2.5.1",
    "2.6.7",
    "opencode v2.5.1\n",
    "\u001b[1mopencode\u001b[0m v2.5.1",
    "2.0.0-beta.1",
  ])("#5467: %j, not tried yet, runs no bot, and says so before it is started", async (version) => {
    for (const mode of ["ask", "full-access"] as const) {
      const { opened, launches } = await opening(version, mode);
      expect(opened).toBe(
        "This bot can't run on OpenCode 2 yet. Let this bot run on something else.",
      );
      expect(launches).toEqual([]);
    }
  });

  it("#5467: one that doesn't come in time runs a bot with full access, and asks to try again for one that asks", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { adapter, launches } = starts(OPENCODE, undefined, () => null);
    const opening = async (permissionMode: PermissionMode) => {
      const opened = adapter.openSession({ ...INPUT, permissionMode }).then(
        () => "opened",
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(30_000);
      return opened;
    };
    const error = await opening("ask");
    expect(error).toBeInstanceOf(ProgramNeedsError);
    expect(error).toMatchObject({
      needs: "version",
      message: "Couldn't check OpenCode's version. Try again.",
    });
    expect(launches).toEqual([]);
    expect(await opening("full-access")).toBe("opened");
    expect(launches[0]!.args).toEqual(["acp"]);
  });

  it("#5467: is read again for the next bot, so an update counts at once", async () => {
    let version = "1.4.11";
    const { adapter, launches } = starts(OPENCODE, undefined, () => version);
    const input = { ...INPUT, permissionMode: "ask" as const };
    await expect(adapter.openSession(input)).rejects.toThrow("Update OpenCode");
    version = "1.19.6";
    await adapter.openSession(input);
    expect(launches).toHaveLength(1);
  });

  it.each([
    ["1.4.11", "1.19.6", ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN], true],
    ["", "1.19.6", ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN], true],
    ["1.19.6", "1.4.11", ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN], false],
  ])(
    "#5467: read as %s and reported as %s, it is started again as the reported one takes it",
    async (read, reported, args, secret) => {
      const { adapter, launches, programs } = starts(OPENCODE, reporting(reported), () => read);
      const heard = new Heard(
        await adapter.openSession({ ...INPUT, permissionMode: "full-access" }),
      );
      expect(heard.events[0]).toMatchObject({ type: "session", status: "ready" });
      expect(launches).toHaveLength(2);
      expect(programs[0]!.sent.map(({ method }) => method)).toEqual(["initialize"]);
      expect(programs[0]!.stops).toBe(1);
      expect(launches[1]!.args).toEqual(args);
      expect(launches[1]!.env!.OPENCODE_SERVER_PASSWORD !== undefined).toBe(secret);
    },
  );

  it("#5467: reported as an older one, it is asked for an update before a bot that asks says a word", async () => {
    const { adapter, launches, programs } = starts(OPENCODE, reporting("1.4.11"), () => "1.19.6");
    await expect(
      adapter.openSession({ ...INPUT, instructions: "Hi", permissionMode: "ask" }),
    ).rejects.toThrow("Update OpenCode to use Ask before changes.");
    expect(launches).toHaveLength(1);
    expect(programs[0]!.sent.map(({ method }) => method)).toEqual(["initialize"]);
    expect(programs[0]!.stops).toBe(1);
  });

  it("#5467: that changes again is started no third time", async () => {
    const versions = ["1.19.6", "1.4.11"];
    const { adapter, launches } = starts(
      OPENCODE,
      (acp, index) => reporting(versions[index]!)(acp),
      () => "1.4.11",
    );
    await expect(adapter.openSession(INPUT)).rejects.toThrow("OpenCode could not be started");
    expect(launches).toHaveLength(2);
  });

  it("#5467: is not read for a bot that may not act now", async () => {
    const calls: ProgramCall[] = [];
    const { adapter, launches } = starts(OPENCODE, undefined, (call) => {
      calls.push(call);
      return "1.19.6";
    });
    const beforeActing = () => {
      throw new Error("not now");
    };
    await expect(adapter.openSession({ ...INPUT, beforeActing })).rejects.toThrow("not now");
    expect(calls).toEqual([]);
    expect(launches).toEqual([]);
  });
});

it("#5467: Kiro and GitHub Copilot start as they did", async () => {
  for (const agent of [KIRO, COPILOT]) {
    const { adapter, launches } = starts(agent);
    await adapter.openSession({ cwd: "/work", instructions: "", env: {} });
    expect(agent.ownStart).toBeUndefined();
    for (const { args, env } of launches) {
      expect(args).toEqual(agent.args);
      expect(env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
      expect(env).not.toHaveProperty("npm_config_audit");
    }
    expect(launches).toHaveLength(1);
  }
});
