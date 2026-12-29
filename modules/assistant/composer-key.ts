import type { KeyboardEvent } from 'react';

export function handleComposerKey(event: KeyboardEvent<HTMLTextAreaElement>, send: () => void) {
  // Some IMEs clear isComposing before the candidate-confirming Enter.
  // oxlint-disable-next-line typescript/no-deprecated -- 229 is the IME fallback on that event.
  const { isComposing, keyCode } = event.nativeEvent;
  if (event.key !== 'Enter' || event.shiftKey || isComposing || keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat) send();
}
