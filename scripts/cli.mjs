#!/usr/bin/env node
// CLI entry point for `@akichase/my-pi-preset`.
// No arguments: interactive wizard (scripts/install.mjs).
// Any arguments: non-interactive reconciliation (scripts/sync.mjs).
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF_PATH = fileURLToPath(import.meta.url);
const SCRIPTS_DIR = dirname(SELF_PATH);
const PACKAGE_ROOT = resolve(SCRIPTS_DIR, "..");

function isExecutable(filePath) {
  if (!filePath || !existsSync(filePath)) return false;
  if (process.platform === "win32") return true;
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolvePiBin(env = process.env) {
  const fromEnv = env.PI_BIN?.trim();
  if (fromEnv) return fromEnv;

  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  const managedNames = process.platform === "win32" ? ["pi.cmd", "pi.exe", "pi"] : ["pi"];
  for (const name of managedNames) {
    const candidate = join(agentDir, "bin", name);
    if (isExecutable(candidate)) return candidate;
  }

  const pathEntries = (env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    for (const name of managedNames) {
      const candidate = join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

function signalExitCode(signal) {
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  return 1;
}

export async function runCli(
  argv = process.argv.slice(2),
  {
    env = process.env,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    scriptsDir = SCRIPTS_DIR,
    manifest = join(PACKAGE_ROOT, "pi-preset.json"),
  } = {},
) {
  const interactive = argv.length === 0;
  if (interactive && (!stdin?.isTTY || !stdout?.isTTY)) {
    stderr.write(
      "[install] Interactive installation needs a terminal. Run this command in an interactive shell, or pass sync options to run non-interactively.\n",
    );
    return 1;
  }

  const helpOnly = !interactive && argv.includes("--help");
  const piBin = helpOnly ? undefined : resolvePiBin(env);
  if (!helpOnly && !piBin) {
    stderr.write("[install] 'pi' is not on PATH. Install Pi first: https://pi.dev\n");
    return 1;
  }

  const childEnv = { ...env };
  if (piBin) {
    const piDir = dirname(piBin);
    childEnv.PI_BIN = piBin;
    childEnv.PATH = env.PATH ? `${piDir}${delimiter}${env.PATH}` : piDir;
    stderr.write(`[install] using pi at ${piBin}\n`);
  }

  const targetScript = join(scriptsDir, interactive ? "install.mjs" : "sync.mjs");
  const childArgs = interactive
    ? [targetScript, "--manifest", manifest]
    : [targetScript, "--manifest", manifest, ...argv];

  return await new Promise((resolveExit) => {
    const child = spawn(process.execPath, childArgs, {
      env: childEnv,
      stdio: "inherit",
    });

    const onSigterm = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if already exited.
      }
    };
    const onSigint = () => {
      // Forward SIGINT only if child did not receive it from the controlling terminal.
      if (!interactive) {
        try {
          child.kill("SIGINT");
        } catch {
          // Ignore if already exited.
        }
      }
    };
    process.on("SIGTERM", onSigterm);
    process.on("SIGINT", onSigint);

    const cleanup = () => {
      process.off("SIGTERM", onSigterm);
      process.off("SIGINT", onSigint);
    };

    child.on("error", (error) => {
      cleanup();
      stderr.write(`[install] failed to launch ${targetScript}: ${error.message}\n`);
      resolveExit(1);
    });

    child.on("close", (code, signal) => {
      cleanup();
      if (signal) {
        resolveExit(signalExitCode(signal));
        return;
      }
      resolveExit(code ?? 1);
    });
  });
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(SELF_PATH);
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  runCli().then((code) => {
    process.exitCode = code;
  });
}
