/* global process */
// Loaded with Electron's `-r` while used code is recorded. Pages report through their console.
import { appendFileSync } from "node:fs";
import { app } from "electron";

const prefix = "[cake.used]";
const file = process.env.CAKE_USED_CODE_FILE;
if (file)
  app.on("web-contents-created", (_event, contents) => {
    contents.on("console-message", ({ message }) => {
      if (message.startsWith(prefix))
        appendFileSync(file, `${message.slice(prefix.length).split(" ").join("\n")}\n`);
    });
  });
