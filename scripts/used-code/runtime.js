// Runs inside every program of a build that records used code: Node, windows, workers and pages.
// It writes down each function at its first call, at once, because tests kill programs.
if (!globalThis.__cakeUsed) {
  const seen = new Set();
  // Destructured, because Vite replaces `process.env` in a page, which has no process.
  const { process: host } = globalThis;
  const file = host?.env?.CAKE_USED_CODE_FILE;
  const fs = host?.getBuiltinModule?.("node:fs");
  let waiting = [];
  const send = () => {
    const names = waiting;
    waiting = [];
    // A page cannot write files. Whoever started it listens: see recorder.mjs.
    console.debug(`[cake.used]${names.join(" ")}`);
  };
  globalThis.__cakeUsed = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    if (fs) {
      if (file) fs.appendFileSync(file, `${name}\n`);
    } else if (waiting.push(name) === 1) queueMicrotask(send);
  };
}
