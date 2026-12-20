// Node 24. This runs trusted code, NOT a sandbox.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

async function load(path) {
  const source = await readFile(path, "utf8");
  const code = stripTypeScriptTypes(source);
  const { default: agent } = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
  assert.match(agent.id, /^[a-z][a-z0-9._-]{0,127}$/);
  assert.notEqual(agent.id, "pi");
  assert.match(agent.name, /\S/);
  assert.ok(agent.open instanceof Function, "Expected an open function");
  console.log(agent.id, createHash("sha256").update(source).digest("hex"), path.toString());
  return agent;
}

async function exercise(directory) {
  process.env.CAKE_SCRIPTED_DIRECTORY = directory;
  process.env.CAKE_ECHO_DIRECTORY = directory;
  for (const name of ["minimal", "scripted", "queued"]) {
    const agent = await load(new URL(name + ".ts", import.meta.url));
    const events = [];
    const sessionId = randomUUID();
    const request = {
      sessionId,
      workingDirectory: directory,
      model: (await agent.models?.catalog())?.defaults,
    };
    const nativeRef = agent.create ? await agent.create(request) : sessionId;
    const open = () =>
      agent.open({
        ...request,
        nativeRef,
        integrationId: agent.id,
        host: {
          async resources() {
            return { instructions: "Offline test" };
          },
        },
        emit: (event) => events.push(event),
      });
    const turnId = randomUUID();
    let session = await open();
    try {
      if (name === "queued") {
        await session.submit({ delivery: "follow-up", turnId, text: "first" });
        await session.queue.edit(turnId, "revised");
        assert.equal((await session.queue.list())[0].text, "revised");
        await session.queue.steer(turnId);
        assert.equal((await session.queue.list()).length, 0);
        assert.equal(events.at(-1).result, "revised");
      } else {
        const text = name === "scripted" ? "Hold this turn" : "hello";
        const input = { delivery: "prompt", turnId, text };
        await session.submit(input);
        await new Promise((resolve) => setImmediate(resolve));
        await session.submit(input);
        const state = await session.snapshot();
        assert.equal(state.messages.length, 2);
        assert.equal(
          state.messages[1].text,
          name === "scripted" ? "Partial scripted response" : "Echo: hello",
        );
        await session.close();
        session = await open();
        assert.deepEqual((await session.snapshot()).messages, state.messages);
        if (name === "scripted") {
          await session.stop();
          assert.equal(await session.receipt(turnId), "canceled");
        }
      }
      const settled = events.filter((e) => e.type === "settled");
      assert.equal(settled.length, 1);
      assert.equal(settled[0].turnId, turnId);
      assert.equal(settled[0].outcome, name === "scripted" ? "aborted" : "complete");
    } finally {
      await session.close();
      await agent.dispose?.();
    }
  }
}

if (process.argv[2]) {
  await load(resolve(process.argv[2]));
  console.log("Export checked only; test the agent lifecycle separately.");
} else {
  const directory = await mkdtemp(join(tmpdir(), "cake-examples-"));
  try {
    await exercise(directory);
    console.log("Three offline examples passed.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
