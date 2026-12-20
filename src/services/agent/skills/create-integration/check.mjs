// Node 24. This runs trusted code, NOT a sandbox.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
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

function prompt(turnId, displayText) {
  return {
    delivery: "prompt",
    turnId,
    displayText,
    text: displayText + "\n\n<system-reminder>Private test context</system-reminder>",
  };
}

async function report(session, history, completion, input) {
  const { turnId } = input;
  const offset = history.length;
  await session.submit(input);
  // submit resolves on acceptance. Inspect the final snapshot only after settlement.
  const timeout = setTimeout(
    () => completion.reject(new Error("Rich example did not settle")),
    5000,
  );
  const settlement = await completion.promise.finally(() => clearTimeout(timeout));
  assert.equal(settlement.turnId, turnId);
  assert.equal(settlement.outcome, "complete");
  const events = history.slice(offset);
  const running = events.find(
    (e) => e.type === "part-updated" && e.part.kind === "tool" && e.part.state === "running",
  );
  assert.ok(running, "Expected live tool activity");
  const state = await session.snapshot();
  const final = events.findLast((event) => event.type === "snapshot");
  assert.deepEqual(final.snapshot.parts, state.parts);
  assert.ok(events.indexOf(running) < events.indexOf(final));
  assert.ok(events.indexOf(final) < events.findIndex((event) => event.type === "settled"));
  assert.equal(state.streaming, false);
  assert.equal(
    state.parts.findLast((part) => part.kind === "text" && part.role === "user").text,
    "Show activity",
  );
  assert.equal(new Set(state.parts.map((part) => part.id)).size, state.parts.length);
  assert.ok(state.parts.some((part) => part.id === running.part.id && part.state === "success"));
  assert.ok(state.parts.some((part) => part.kind === "reasoning"));
  assert.ok(state.parts.some((part) => part.kind === "tool" && part.nestedCalls?.calls.length));
  assert.ok(state.parts.some((part) => part.kind === "tool" && part.diff && part.filePath));
  const image = state.parts.findLast(
    (part) => part.kind === "attachment" && part.attachmentKind === "image",
  );
  assert.equal(image.mediaType, "image/png");
  const png = Buffer.from(image.data, "base64");
  assert.equal(png.readBigUInt64BE(), 0x89504e470d0a1a0an);
  const idat = png.indexOf("IDAT");
  assert.ok(idat >= 12);
  const end = idat + 4 + png.readUInt32BE(idat - 4);
  assert.equal(crc32(png.subarray(idat, end)), png.readUInt32BE(end));
  assert.ok(
    state.parts.some(
      (part) =>
        part.kind === "text" &&
        part.role === "assistant" &&
        part.responseToTurnIds?.includes(turnId),
    ),
  );
  assert.ok(state.usage.tokens.total > 0);
  assert.deepEqual(events.findLast((event) => event.type === "usage-updated").usage, state.usage);
  assert.ok(events.some((event) => event.type === "extension-ui"));

  return state;
}

async function exercise(directory) {
  process.env.CAKE_SCRIPTED_DIRECTORY = directory;
  process.env.CAKE_ECHO_DIRECTORY = directory;
  delete process.env.CAKE_RICH_GATE;
  for (const name of ["minimal", "scripted", "queued", "rich"]) {
    const agent = await load(new URL(name + ".ts", import.meta.url));
    const events = [];
    let completion = Promise.withResolvers();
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
        emit(event) {
          events.push(event);
          if (event.type === "settled") completion.resolve(event);
        },
      });
    const turnId = randomUUID();
    let session = await open();
    try {
      if (name === "rich") {
        const first = await report(session, events, completion, {
          delivery: "prompt",
          turnId,
          text: "Show activity",
        });
        completion = Promise.withResolvers();
        const nextId = randomUUID();
        const state = await report(session, events, completion, prompt(nextId, "Show activity"));
        assert.ok(state.usage.tokens.total > first.usage.tokens.total);
        assert.ok(state.usage.cost > first.usage.cost);
        assert.deepEqual(state.parts.slice(0, first.parts.length), first.parts);
        assert.deepEqual(
          events.filter((event) => event.type === "settled").map((event) => event.turnId),
          [turnId, nextId],
        );
        await session.close();
        const binding = { sessionId, integrationId: agent.id, nativeRef };
        const cold = await agent.history.inspect(binding, directory);
        assert.deepEqual(cold.parts, state.parts);
        assert.deepEqual(cold.usage, state.usage);
        assert.deepEqual(cold.extensionUi, state.extensionUi);
        session = await open();
        const reopened = await session.snapshot();
        assert.deepEqual(reopened.parts, state.parts);
        assert.deepEqual(reopened.usage, state.usage);
        continue;
      }
      if (name === "queued") {
        await session.submit({ ...prompt(turnId, "first"), delivery: "follow-up" });
        await session.queue.edit(turnId, "revised");
        assert.equal((await session.queue.list())[0].text, "revised");
        await session.queue.steer(turnId);
        assert.equal((await session.queue.list()).length, 0);
        assert.equal(events.at(-1).result, "revised");
      } else {
        const text = name === "scripted" ? "Hold this turn" : "hello\n\nsecond line";
        const input = prompt(turnId, text);
        await session.submit(input);
        await new Promise((resolve) => setImmediate(resolve));
        await session.submit(input);
        const state = await session.snapshot();
        assert.equal(state.messages.length, 2);
        assert.equal(state.messages[0].text, text);
        assert.equal(
          state.messages[1].text,
          name === "scripted" ? "Partial scripted response" : "Echo: hello\n\nsecond line",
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
    console.log("Four offline examples passed.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
