import { Store, child, createStore, mount } from "r-state-tree";
import type { Client } from "../../../src/renderer/client/Client";
import { ClientContext } from "../../../src/renderer/stores/context/ClientContext";
import { NativeViewTopInsetContext } from "../../../src/renderer/stores/context/NativeViewTopInsetContext";

class ClientTestStore extends Store<{
  client: Client;
  subject: Store;
  nativeViewTopInset(): number;
}> {
  [ClientContext.provide]() {
    return this.props.client;
  }

  [NativeViewTopInsetContext.provide]() {
    return this.props.nativeViewTopInset();
  }

  @child get subject() {
    return this.props.subject;
  }
}

export function mountWithClient<Subject extends Store>(
  subject: Subject,
  client: Client,
  nativeViewTopInset: () => number = () => 0,
) {
  const root = mount(createStore(ClientTestStore, { client, subject, nativeViewTopInset }));
  // SAFETY: ClientTestStore returns the exact keyed descriptor supplied by this call.
  return { root, subject: root.subject as Subject };
}
