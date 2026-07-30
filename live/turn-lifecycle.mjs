function createTimeout(milliseconds) {
  let timer;
  const promise = new Promise((resolve) => {
    timer = setTimeout(resolve, milliseconds);
  });
  return {
    promise,
    cancel() {
      clearTimeout(timer);
    },
  };
}

export async function requestInterruptAndAwaitTerminal({
  requestInterrupt,
  terminalPromise,
  isTerminal,
  timeoutMs,
  timeoutFactory = createTimeout,
}) {
  let turnInterruptRequested = false;
  try {
    turnInterruptRequested = (await requestInterrupt()) === true;
  } catch {
    // A failed interrupt request does not prove the turn is still running.
    // The terminal event remains the only completion authority.
  }

  if (!isTerminal()) {
    const timeout = timeoutFactory(timeoutMs);
    try {
      await Promise.race([
        Promise.resolve(terminalPromise).catch(() => undefined),
        timeout.promise,
      ]);
    } finally {
      timeout.cancel();
    }
  }

  return {
    turnInterruptRequested,
    turnTerminationConfirmed: isTerminal(),
  };
}
