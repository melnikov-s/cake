/**
 * Calls `expired` after that many seconds without a sign of life. It counts seconds instead of
 * comparing times, because a tablet suspends a hidden tab and would wake it past any deadline.
 */
export function silenceLimit(seconds: number, expired: () => void) {
  let silent = 0;
  const timer = setInterval(() => {
    silent += 1;
    if (silent < seconds) return;
    clearInterval(timer);
    expired();
  }, 1_000);
  return {
    heard: () => {
      silent = 0;
    },
    stop: () => clearInterval(timer),
  };
}
