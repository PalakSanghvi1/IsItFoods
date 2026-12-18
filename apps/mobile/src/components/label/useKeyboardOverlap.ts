import { useEffect, useRef, useState } from 'react';
import { Keyboard, LayoutAnimation, useWindowDimensions, type KeyboardEvent } from 'react-native';

/**
 * How many points of the screen's foot the keyboard covers: 0 while it's down. For a screen that
 * fills the window and doesn't pad its foot, which then makes room for the keyboard itself, so the
 * photo above the list can shrink in the same step (KeyboardAvoidingView would resize in one render
 * and the photo in a second). Changes animate with the keyboard, as KeyboardAvoidingView's do.
 */
export function useKeyboardOverlap(): number {
  const { height } = useWindowDimensions();
  const [overlap, setOverlap] = useState(0);
  const current = useRef(0);

  useEffect(() => {
    function update(event: KeyboardEvent, next: number) {
      if (next === current.current) return;
      current.current = next;
      if (event.duration > 0) {
        const duration = Math.max(event.duration, 10);
        LayoutAnimation.configureNext({
          duration,
          update: { duration, type: LayoutAnimation.Types.keyboard },
        });
      }
      setOverlap(next);
    }
    const subscriptions = [
      Keyboard.addListener('keyboardWillChangeFrame', (event) => {
        const { screenY, height: keyboard } = event.endCoordinates;
        // With "Prefer Cross-Fade Transitions" on, iOS reports a keyboard 0 points tall at the top.
        update(event, Math.max(0, Math.min(keyboard, height - screenY)));
      }),
      Keyboard.addListener('keyboardWillHide', (event) => update(event, 0)),
    ];
    return () => subscriptions.forEach((s) => s.remove());
  }, [height]);

  return overlap;
}
