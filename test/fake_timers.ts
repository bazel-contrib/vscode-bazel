import * as sinon from "sinon";

/**
 * Installs sinon fake timers in a way that is safe inside VS Code's
 * extension host, which is shared with VS Code's built-in extensions:
 * their pending native timers stay clearable, and only `setTimeout` and
 * `clearTimeout` (what `CoalescingRunner` uses) are faked, so their other
 * timer functions keep working.
 */
export function useFakeTimers(
  sandbox: sinon.SinonSandbox | typeof sinon = sinon,
): sinon.SinonFakeTimers {
  const clock = sandbox.useFakeTimers({
    shouldClearNativeTimers: true,
    toFake: ["setTimeout", "clearTimeout"],
  });
  // VS Code's own code can schedule a timer while the fakes are installed.
  // Dropping it can stall VS Code for the rest of the run (e.g. no more
  // diagnostic change events), so run what is pending before restoring.
  const restore = clock.restore.bind(clock);
  clock.restore = () => {
    clock.runToLast();
    restore();
  };
  return clock;
}
