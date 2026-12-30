export function startPickerAnimation(clock: Pick<Window, 'setInterval' | 'clearInterval'>,
  next: () => void, done: () => void) {
  let active = true;
  let ticks = 0;
  function cancel() {
    active = false;
    clock.clearInterval(handle);
  }
  const handle = clock.setInterval(() => {
    if (!active) return;
    next();
    if (++ticks === 9) {
      cancel();
      done();
    }
  }, 90);
  return cancel;
}
