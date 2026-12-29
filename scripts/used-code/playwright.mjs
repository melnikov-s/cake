/* global process */
import childProcess from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { chromium, test } from "@playwright/test";

const directory = process.env.CAKE_USED_CODE_DIRECTORY;
const recorder = fileURLToPath(new URL("./recorder.mjs", import.meta.url));
const prefix = "[cake.used]";

/** Where every program that the running spec starts writes what it uses. */
const usedCodeFile = () => process.env.CAKE_USED_CODE_FILE;

/** What an application needs to record what its pages use. */
export function recordedLaunch() {
  if (!directory) return { args: [], env: {} };
  return { args: ["-r", recorder], env: { CAKE_USED_CODE_FILE: usedCodeFile() } };
}

if (directory) {
  // While this is recorded, every spec file has a worker of its own: see playwright.config.ts.
  test.beforeAll(({}, info) => {
    mkdirSync(directory, { recursive: true });
    process.env.CAKE_USED_CODE_FILE = join(directory, `${basename(info.file)}.used`);
  });

  // Some specs start the server with an environment of their own.
  const { spawn } = childProcess;
  childProcess.spawn = (command, args, options) =>
    spawn(
      command,
      args,
      options?.env
        ? { ...options, env: { ...options.env, CAKE_USED_CODE_FILE: usedCodeFile() } }
        : options,
    );
  syncBuiltinESMExports();

  // Some specs open Cake in a browser of their own.
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (options) => {
    const browser = await launch(options);
    const file = usedCodeFile();
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (options) => {
      const context = await newContext(options);
      context.on("console", (message) => {
        const text = message.text();
        if (text.startsWith(prefix))
          appendFileSync(file, `${text.slice(prefix.length).split(" ").join("\n")}\n`);
      });
      return context;
    };
    browser.newPage = async (options) => (await browser.newContext(options)).newPage();
    return browser;
  };
}
