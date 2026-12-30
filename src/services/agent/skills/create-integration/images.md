# Image models

Read this only if your integration adds models that make images. The types are `IntegrationImages` and `CakeImageIntegration` in [integration-sdk.ts](integration-sdk.ts).

Set `images` on your `CakeIntegration`. For image models without an agent, default-export a `CakeImageIntegration`: an `id`, a `name` and `images`, without `open`. Cake then offers no sessions for it.

```ts
import type { CakeImageIntegration } from "./integration-sdk";

const integration: CakeImageIntegration = {
  id: "example.images",
  name: "Example",
  images: {
    list: async () => [
      {
        provider: "example",
        id: "painter",
        name: "Painter",
        terms: "Prompts stay on this computer.",
      },
    ],
    async generate({ model, prompt, signal }) {
      const response = await fetch("http://127.0.0.1:8000/images", {
        method: "POST",
        body: JSON.stringify({ model, prompt }),
        signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer()).toString("base64");
      return { mimeType: "image/png", data };
    },
  },
};
export default integration;
```

- **Any session can use them**, whichever integration runs it. Agents call `images.generate`; the user chooses a default in **Settings → Images**.
- **List.** Cake calls `list` when Settings or an agent asks, and before each image. Answer quickly and make nothing. If a model can't be used now, keep it in the list and say why in `unavailable`, such as a missing sign-in.
- **Terms.** Say in `terms` where the prompt goes and what an image costs.
- **One request, one try.** Never repeat a request yourself: each one can cost the user something. Cake doesn't either.
- **Fail with a reason.** Throw a short sentence without account details. Cake shows it and never lets another integration make the image instead.
- **Stop.** `signal` aborts when the user stops the agent, or after 4.5 minutes. End the actual work too.
- **The result** is a PNG, JPEG, WebP or GIF in base64. Cake saves it. Set `revisedPrompt` if the image was made from other words than the prompt.
- **Give an agent nothing else to do.** If your images come from an agent, run it without tools, commands, file access and saved conversation.

While your integration is off, Cake doesn't offer its image models.
