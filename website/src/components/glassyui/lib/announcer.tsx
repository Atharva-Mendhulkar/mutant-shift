'use client';

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

/** Speaks a short message to screen readers without moving focus. */
export type Announce = (message: string) => void;

const AnnouncerContext = createContext<Announce | null>(null);

let warnedWithoutProvider = false;

const announceWithoutProvider: Announce = () => {
  if (warnedWithoutProvider) {
    return;
  }

  warnedWithoutProvider = true;
  console.warn('Glassy UI: useAnnounce needs a GlassProvider above it. Nothing was announced.');
};

/** The one polite live region the provider renders, and the context that writes to it. */
export function AnnouncerProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState({ text: '', count: 0 });

  const announce = useCallback<Announce>((text) => {
    setMessage((previous) => ({ text, count: previous.count + 1 }));
  }, []);

  return (
    <AnnouncerContext.Provider value={announce}>
      {children}
      <div aria-atomic="true" aria-live="polite" className="lg-visually-hidden" role="status">
        {/* A fresh node each time, so the same message twice is spoken twice. */}
        <span key={message.count}>{message.text}</span>
      </div>
    </AnnouncerContext.Provider>
  );
}

/** Returns a function that speaks a message through the provider's live region. */
export function useAnnounce(): Announce {
  return useContext(AnnouncerContext) ?? announceWithoutProvider;
}
