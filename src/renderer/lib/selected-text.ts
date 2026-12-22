import type { ClipboardEvent } from "react";

/**
 * The selected text, with each model reference as itself. A chip shows a short label, which would
 * no longer say which model it means once it is pasted somewhere else.
 */
export function selectedText(): string {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return "";
  const range = selection.getRangeAt(0);
  const labels = [...document.querySelectorAll<HTMLElement>("[data-model-reference]")].flatMap(
    (chip) =>
      chip.firstChild instanceof Text && range.intersectsNode(chip)
        ? [{ chip, node: chip.firstChild, label: chip.firstChild.data }]
        : [],
  );
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!labels.length || !anchorNode || !focusNode) return selection.toString();
  // Only the browser knows where a rendered selection breaks lines, so it reads the full text in
  // place. Nothing is painted before the labels are back.
  const whole = range.cloneRange();
  for (const { chip } of labels) {
    if (chip.contains(whole.startContainer)) whole.setStartBefore(chip);
    if (chip.contains(whole.endContainer)) whole.setEndAfter(chip);
  }
  try {
    for (const { chip, node } of labels) node.data = chip.dataset.modelReference ?? node.data;
    selection.removeAllRanges();
    selection.addRange(whole);
    return selection.toString();
  } finally {
    for (const { node, label } of labels) node.data = label;
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
}

/** Leaves ordinary copying, with its formatting, to the browser. */
export function copyModelReferences(event: ClipboardEvent) {
  if (event.defaultPrevented) return;
  const plain = window.getSelection()?.toString();
  const text = selectedText();
  if (text === plain) return;
  event.clipboardData.setData("text/plain", text);
  event.preventDefault();
}
