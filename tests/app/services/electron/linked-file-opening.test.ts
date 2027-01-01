import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkedFileAddress } from "../../../../src/contracts/filesystem/linked-file-address";
import { prepareFileLocation } from "../../../../src/services/filesystem/file-location";
import {
  openInDefaultApp,
  showInFinder,
} from "../../../../src/services/electron/linked-file-opening";
import { handleLinkedFileScheme } from "../../../../src/services/electron/linked-file-protocol";
import {
  publishLinkedFile,
  serveLinkedFile,
} from "../../../../src/services/filesystem/linked-files";

const native = vi.hoisted(() => ({
  openPath: vi.fn<(path: string) => Promise<string>>(),
  showItemInFolder: vi.fn<(path: string) => void>(),
  handle: vi.fn<(scheme: string, handler: (request: Request) => Promise<Response>) => void>(),
}));
vi.mock("electron", () => ({
  shell: { openPath: native.openPath, showItemInFolder: native.showItemInFolder },
  protocol: { handle: native.handle },
}));

const pdf = "%PDF-1.7\n\0\x01\x02";
const machO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1]);
let root: string;

beforeEach(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), "cake-linked-files-")));
  native.openPath.mockReset().mockResolvedValue("");
  native.showItemInFolder.mockReset();
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** What a click on a link to the file does, from the chat's own resolution on. */
async function click(path: string) {
  const prepared = await prepareFileLocation({
    originatingDirectory: root,
    location: { kind: "working-directory", path },
  });
  if (!("token" in prepared)) throw new Error(`Cake shows ${path} itself: ${prepared.viewer}`);
  return openInDefaultApp(prepared.token);
}
const file = async (name: string, content: string | Buffer, mode = 0o644) => {
  await writeFile(join(root, name), content);
  await chmod(join(root, name), mode);
};

describe("opening a linked file outside Cake", () => {
  it("opens documents in their default app, also through a symlink", async () => {
    await file("report.pdf", pdf);
    await file("sheet.xlsx", "PK\x03\x04\0\0");
    await symlink(join(root, "report.pdf"), join(root, "latest"));
    for (const name of ["report.pdf", "sheet.xlsx", "latest"])
      expect(await click(name), name).toBe("app");
    expect(native.openPath.mock.calls).toEqual(
      ["report.pdf", "sheet.xlsx", "report.pdf"].map((name) => [join(root, name)]),
    );
    expect(native.showItemInFolder).not.toHaveBeenCalled();
  });

  it("only shows in Finder whatever could run, by its content and after symlinks", async () => {
    await file("tool", machO, 0o755);
    await file("program-named.pdf", machO);
    await file("executable.pdf", pdf, 0o755);
    await file("setup.pkg", "xar!\0\x1c\0\x01");
    await file("image.dmg", "\0\0\0\0");
    await file("page.webloc", "bplist00\0");
    await file("archive.zip", "PK\x03\x04\0\0");
    await file("macros.xlsm", "PK\x03\x04\0\0");
    await file("library.jar", "PK\x03\x04\0\0");
    await file("alias.mp4", "book\0\0\0\0mark\0\0\0\0");
    await file("unknown.xyz", "\0\x01");
    await mkdir(join(root, "Some.app"));
    await symlink(join(root, "tool"), join(root, "harmless.pdf"));
    await symlink(join(root, "Some.app"), join(root, "movie.mp4"));
    const names = [
      "tool",
      "program-named.pdf",
      "executable.pdf",
      "setup.pkg",
      "image.dmg",
      "page.webloc",
      "archive.zip",
      "macros.xlsm",
      "library.jar",
      "alias.mp4",
      "unknown.xyz",
      "Some.app",
      "harmless.pdf",
      "movie.mp4",
    ];
    for (const name of names) expect(await click(name), name).toBe("finder");
    expect(native.openPath).not.toHaveBeenCalled();
    expect(native.showItemInFolder.mock.calls.at(-2)).toEqual([join(root, "tool")]);
    expect(native.showItemInFolder.mock.calls.at(-1)).toEqual([join(root, "Some.app")]);
  });

  it.runIf(process.platform === "darwin")(
    "does not follow an app that the file itself chose",
    async () => {
      await file("report.pdf", pdf);
      execFileSync("/usr/bin/xattr", [
        "-w",
        "com.apple.LaunchServices.OpenWith",
        "x",
        join(root, "report.pdf"),
      ]);
      expect(await click("report.pdf")).toBe("finder");
      expect(native.openPath).not.toHaveBeenCalled();
    },
  );

  it("reports that no app opened it, and can still show it in Finder", async () => {
    await file("report.pdf", pdf);
    native.openPath.mockResolvedValue("No application knows how to open this file");
    await expect(click("report.pdf")).rejects.toThrow("No application knows how to open this file");
    const path = join(root, "report.pdf");
    await showInFinder(publishLinkedFile(path, await stat(path, { bigint: true })));
    expect(native.showItemInFolder).toHaveBeenCalledExactlyOnceWith(path);
  });

  it("refuses a file that was replaced after its link was resolved", async () => {
    await file("report.pdf", pdf);
    const path = join(root, "report.pdf");
    const token = publishLinkedFile(path, await stat(path, { bigint: true }));
    await file("other.pdf", pdf);
    await rename(join(root, "other.pdf"), path);
    await expect(openInDefaultApp(token)).rejects.toThrow("Open its link again");
    await expect(openInDefaultApp("0".repeat(64))).rejects.toThrow("Open its link again");
    expect(native.openPath).not.toHaveBeenCalled();
  });
});

describe("the desktop's media address", () => {
  const request = (address: string, headers: Record<string, string> = {}) =>
    native.handle.mock.calls.at(-1)![1](
      new Request(linkedFileAddress("cake-file://file", address), { headers }),
    );

  it("streams ranges from the local file", async () => {
    handleLinkedFileScheme();
    await file("clip.mp4", "0123456789");
    const path = join(root, "clip.mp4");
    const token = publishLinkedFile(path, await stat(path, { bigint: true }), "video/mp4");
    const whole = await request(token);
    expect([whole.status, whole.headers.get("content-length")]).toEqual([200, "10"]);
    expect(await whole.text()).toBe("0123456789");
    for (const [range, status, contentRange, text] of [
      ["bytes=0-1", 206, "bytes 0-1/10", "01"],
      ["bytes=4-", 206, "bytes 4-9/10", "456789"],
      ["bytes=-3", 206, "bytes 7-9/10", "789"],
      ["bytes=8-99", 206, "bytes 8-9/10", "89"],
      ["bytes=10-", 416, "bytes */10", ""],
    ] as const) {
      const response = await request(token, { Range: range });
      expect([
        response.status,
        response.headers.get("content-range"),
        await response.text(),
      ]).toEqual([status, contentRange, text]);
    }
    expect((await request("0".repeat(64))).status).toBe(404);
  });

  it("gets the media of a remote Cake from that Cake, with the player's range", async () => {
    handleLinkedFileScheme("wss://cake.example/rpc");
    const remote = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("remote"));
    try {
      const token = "a".repeat(64);
      expect(await (await request(token, { Range: "bytes=5-" })).text()).toBe("remote");
      const [url, init] = remote.mock.calls[0]!;
      expect(String(url)).toBe(`https://cake.example/linked-files/${token}`);
      expect(init?.headers).toEqual({ range: "bytes=5-" });
    } finally {
      remote.mockRestore();
    }
  });

  it("reads a large file in parts and stops when access ends", async () => {
    await file("movie.mp4", Buffer.alloc(3_000_000, 7));
    const path = join(root, "movie.mp4");
    const token = publishLinkedFile(path, await stat(path, { bigint: true }), "video/mp4");
    let allowed = true;
    const { body } = await serveLinkedFile(linkedFileAddress("", token), {}, () => allowed);
    const reader = body!.getReader();
    expect((await reader.read()).value!.byteLength).toBeLessThan(300_000);
    allowed = false;
    await expect(
      (async () => {
        while (!(await reader.read()).done);
      })(),
    ).rejects.toThrow("Access ended");
  });
});
