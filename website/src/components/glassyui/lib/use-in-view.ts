'use client';

import { useEffect, useState, type RefCallback } from 'react';

export type UseInViewOptions = {
  /** Grows or shrinks the viewport the element is measured against, as a CSS margin does. */
  rootMargin?: string;
  /** How much of the element must show, from 0 to 1, before it counts as on screen. */
  threshold?: number;
};

export type UseInViewResult<T extends Element> = {
  /** Attach to the element to watch. */
  ref: RefCallback<T>;
  /** True from the first time the element comes on screen, and from then on. */
  arrived: boolean;
  /** True while the element is on screen, so loops can pause when it leaves. */
  inView: boolean;
};

type Sighting = 'waiting' | 'visible' | 'hidden';

/**
 * Watches one element with an IntersectionObserver. `arrived` starts motion once, on arrival;
 * `inView` follows the element on and off screen. Both are false on the server and until the
 * element is first seen.
 */
export function useInView<T extends Element = HTMLElement>({
  rootMargin = '0px',
  threshold = 0,
}: UseInViewOptions = {}): UseInViewResult<T> {
  const [node, setNode] = useState<T | null>(null);
  const [sighting, setSighting] = useState<Sighting>('waiting');

  useEffect(() => {
    if (!node) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);

        if (!entry) {
          return;
        }

        // An element just under the threshold still intersects, so check the ratio too.
        const visible = entry.isIntersecting && entry.intersectionRatio >= threshold;

        setSighting((previous) => {
          if (visible) {
            return 'visible';
          }

          return previous === 'waiting' ? 'waiting' : 'hidden';
        });
      },
      { rootMargin, threshold },
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, [node, rootMargin, threshold]);

  return { ref: setNode, arrived: sighting !== 'waiting', inView: sighting === 'visible' };
}
