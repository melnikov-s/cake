import { configure } from "@testing-library/react";

// The first use of a feature also loads its modules, which takes seconds on a busy computer.
configure({ asyncUtilTimeout: 10_000 });

// jsdom brings its own copies of these two built-ins. Node's libraries reject bytes made with
// them, and Cake's backend runs in this same process.
Object.assign(globalThis, {
  Uint8Array: Object.getPrototypeOf(Buffer),
  ArrayBuffer: Buffer.alloc(0).buffer.constructor,
});

// jsdom searches the whole document for the labels of each control, so one `getByRole` on a long
// list took 17 seconds. This finds the same labels from the few labels there are.
for (const control of [HTMLButtonElement, HTMLInputElement, HTMLSelectElement, HTMLTextAreaElement])
  Object.defineProperty(control.prototype, "labels", {
    configurable: true,
    get(this: HTMLElement) {
      return [...this.ownerDocument.getElementsByTagName("label")].filter(
        (label) => label.control === this,
      );
    },
  });
