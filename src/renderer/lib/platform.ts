/** Whether the renderer is running on macOS. */
export const isMacPlatform = /Mac/.test(navigator.userAgent);

/** Space for macOS traffic lights, which are hidden in OS fullscreen. */
export const nativeWindowControlsInset =
  "[--window-controls-width:100px] [@media(display-mode:fullscreen)]:[--window-controls-width:0px]";
