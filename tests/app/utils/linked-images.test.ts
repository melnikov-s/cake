import { expect, it } from "vitest";
import { linkedImagePaths } from "../../../src/utils/linked-images";

it("finds the local images that a message shows or links to", () => {
  expect(
    linkedImagePaths(
      [
        "![After](/work/tree/.visual-captures/after.png)",
        '![Titled](test-results/a%20b.PNG "Title")',
        "![Spaces](</work/Cake Verification/shot.webp>)",
        "[Open it](/work/tree/out/before.jpg) and [![thumb](thumb.gif)](https://example.com/x.png)",
        "![File](file:///work/tree/url.svg)",
        "The capture is in docs/prose.png, and [the reference][shot] too.",
        "",
        "[shot]: /work/tree/reference.jpeg",
      ].join("\n\n"),
    ),
  ).toEqual([
    "/work/tree/.visual-captures/after.png",
    "test-results/a%20b.PNG",
    "/work/Cake Verification/shot.webp",
    "/work/tree/out/before.jpg",
    "thumb.gif",
    "/work/tree/url.svg",
    "docs/prose.png",
    "/work/tree/reference.jpeg",
  ]);
});

it("ignores code, web addresses, attachments and other files", () => {
  expect(
    linkedImagePaths(
      [
        "Saved `/work/tree/inline.png`.",
        "```sh\nopen /work/tree/fenced.png\n```",
        "![Web](https://example.com/web.png) ![Data](data:image/png;base64,AAAA)",
        "![Attachment](cake://session/one?attachment=two.png)",
        "[Notes](/work/tree/notes.md)",
      ].join("\n\n"),
    ),
  ).toEqual([]);
});
