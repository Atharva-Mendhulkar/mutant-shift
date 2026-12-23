/// <reference types="vite/client" />
import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare global {
  interface ViewTimelineInstance extends AnimationTimeline {
    readonly source: Element | null;
    readonly startOffset: { to(unit: string): { value: number } };
    readonly endOffset: { to(unit: string): { value: number } };
  }

  var ViewTimeline: {
    new (options?: { axis?: string; subject?: Element }): ViewTimelineInstance;
  };
}

declare module "react/jsx-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      "ascii-art": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
        piece?: string;
        look?: string;
      };
    }
  }
}
