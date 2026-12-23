'use client';

import clsx from 'clsx';
import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CSSProperties,
  FocusEvent,
  HTMLAttributes,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
} from 'react';
import { mergeRefs } from './lib/merge-refs';
import { useInView } from './lib/use-in-view';
import { GlassPanel } from './glass-panel';
import './styles/uptime-bar.css';

export type GlassUptimeDay = {
  /** How the day reads in the tooltip and the value text, such as "12 Oct". */
  date: string;
  /** Percent available that day, or null when there is no data. */
  uptime: number | null;
  incidents?: number;
  /** Replaces the incident count in the tooltip and follows it in the value text. */
  note?: string;
};

export type GlassUptimeLevel = 'ok' | 'warn' | 'down' | 'none';

export type GlassUptimeThresholds = {
  /** The lowest uptime that still counts as ok. Defaults to 99.5. */
  ok: number;
  /** The lowest uptime that counts as degraded rather than down. Defaults to 98. */
  warn: number;
};

export type GlassUptimeBarProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  /** One entry per day, oldest first. */
  days: GlassUptimeDay[];
  /** Names the bar, such as "API uptime, last 90 days". */
  label: string;
  thresholds?: GlassUptimeThresholds;
  /** Replaces the tooltip's content for a day. */
  renderTooltip?: (day: GlassUptimeDay, index: number, level: GlassUptimeLevel) => ReactNode;
  onIndexChange?: (index: number) => void;
};

const DEFAULT_THRESHOLDS: GlassUptimeThresholds = { ok: 99.5, warn: 98 };

const PAGE_STEP = 7;

const GAP = 10;

const EDGE = 8;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

function uptimeLevel(day: GlassUptimeDay, thresholds = DEFAULT_THRESHOLDS): GlassUptimeLevel {
  if (day.uptime === null) return 'none';

  if (day.uptime >= thresholds.ok) return 'ok';

  return day.uptime >= thresholds.warn ? 'warn' : 'down';
}

// Rounded down, so a day with any downtime never reads as 100%.
const percentText = (uptime: number) =>
  `${uptime >= 100 ? 100 : Number((Math.floor(uptime * 100) / 100).toFixed(2))}%`;

function incidentText(incidents = 0) {
  if (incidents === 0) return 'no incidents';

  return incidents === 1 ? 'one incident' : `${incidents} incidents`;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function describe(day: GlassUptimeDay) {
  if (day.uptime === null) return `${day.date}: no data`;

  const note = day.note ? `, ${day.note}` : '';

  return `${day.date}: ${percentText(day.uptime)} uptime, ${incidentText(day.incidents)}${note}`;
}

// How far a key moves the day, as on a slider.
function stepFor(key: string) {
  switch (key) {
    case 'ArrowDown':
    case 'ArrowLeft':
      return -1;
    case 'ArrowRight':
    case 'ArrowUp':
      return 1;
    case 'PageDown':
      return -PAGE_STEP;
    case 'PageUp':
      return PAGE_STEP;
    default:
      return undefined;
  }
}

/**
 * Days of availability as a row of bars. A visitor inspects a day by pointer, touch or keyboard,
 * and a glass tooltip shows its date, uptime and incidents.
 */
export const GlassUptimeBar = forwardRef<HTMLDivElement, GlassUptimeBarProps>(
  (
    {
      className,
      days,
      label,
      onBlur,
      onFocus,
      onIndexChange,
      onKeyDown,
      renderTooltip,
      thresholds = DEFAULT_THRESHOLDS,
      ...props
    },
    forwardedRef,
  ) => {
    const count = days.length;
    const last = Math.max(0, count - 1);
    const { ref: viewRef, arrived } = useInView<HTMLDivElement>({ threshold: 0.5 });
    const rootRef = useRef<HTMLDivElement | null>(null);
    const ref = useMemo(() => mergeRefs(forwardedRef, viewRef, rootRef), [forwardedRef, viewRef]);
    const barsRef = useRef<HTMLDivElement>(null);
    const tooltipRef = useRef<HTMLDivElement>(null);
    const [index, setIndex] = useState(last);
    const [scrubbing, setScrubbing] = useState(false);
    const [trackedCount, setTrackedCount] = useState(count);

    // A day added at the end moves a resting index along with it.
    if (trackedCount !== count) {
      setTrackedCount(count);

      if (index >= trackedCount - 1) setIndex(last);
    }

    const current = clamp(index, 0, last);
    const day = days[current];
    const level = day ? uptimeLevel(day, thresholds) : 'none';

    // Above the day by default, below it when the viewport has no room, and always inside the
    // viewport's width.
    useLayoutEffect(() => {
      const root = rootRef.current;
      const tooltip = tooltipRef.current;
      const bar = barsRef.current?.children[current];

      if (!scrubbing || !root || !tooltip || !(bar instanceof HTMLElement)) return;

      const rootRect = root.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const width = tooltip.offsetWidth;
      const height = tooltip.offsetHeight;

      const left = clamp(
        barRect.left + barRect.width / 2 - width / 2,
        EDGE,
        Math.max(EDGE, window.innerWidth - width - EDGE),
      );

      const below = barRect.top - height - GAP < EDGE;
      const top = below ? barRect.bottom + GAP : barRect.top - height - GAP;

      tooltip.style.setProperty('--lg-uptime-bar-tooltip-x', `${left - rootRect.left}px`);
      tooltip.style.setProperty('--lg-uptime-bar-tooltip-y', `${top - rootRect.top}px`);
      tooltip.style.setProperty('--lg-uptime-bar-tooltip-origin', below ? '50% 0%' : '50% 100%');
    });

    // A day shown by a tap stays after the finger lifts, until a press outside the bar or
    // Escape. Blur alone would miss the press: WebKit keeps focus on the bar after a tap elsewhere.
    useEffect(() => {
      if (!scrubbing) return;

      const pressOutside = (event: Event) => {
        if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
          setScrubbing(false);
        }
      };

      const escape = (event: globalThis.KeyboardEvent) => {
        if (event.key === 'Escape') setScrubbing(false);
      };

      document.addEventListener('pointerdown', pressOutside, true);
      document.addEventListener('keydown', escape);

      return () => {
        document.removeEventListener('pointerdown', pressOutside, true);
        document.removeEventListener('keydown', escape);
      };
    }, [scrubbing]);

    const select = (next: number) => {
      const clamped = clamp(next, 0, last);

      setScrubbing(true);

      if (clamped === current) return;

      setIndex(clamped);
      onIndexChange?.(clamped);
    };

    const handlePointer = (event: PointerEvent<HTMLDivElement>) => {
      const rect = barsRef.current?.getBoundingClientRect();

      if (!rect || rect.width === 0 || count === 0) return;

      select(Math.floor(((event.clientX - rect.left) / rect.width) * count));
    };

    // Only a mouse leaving hides the day: a touch leaves on every lift, which would undo a tap.
    const handlePointerLeave = (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && !rootRef.current?.matches(':focus-visible')) {
        setScrubbing(false);
      }
    };

    // A touch the page takes over as a scroll leaves no day behind.
    const handlePointerCancel = () => setScrubbing(false);

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);

      if (event.defaultPrevented || count === 0) return;

      const step = stepFor(event.key);

      if (step !== undefined) {
        event.preventDefault();
        select(current + step);
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        select(event.key === 'Home' ? 0 : last);
      } else if (event.key === 'Escape' && scrubbing) {
        event.preventDefault();
        setScrubbing(false);
      }
    };

    const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
      onFocus?.(event);

      if (count > 0 && event.currentTarget.matches(':focus-visible')) setScrubbing(true);
    };

    const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
      onBlur?.(event);
      setScrubbing(false);
    };

    const accessibility =
      count > 0 && day
        ? {
            'aria-label': label,
            'aria-valuemax': count,
            'aria-valuemin': 1,
            'aria-valuenow': current + 1,
            'aria-valuetext': describe(day),
            role: 'slider',
            tabIndex: 0,
          }
        : { 'aria-label': label, role: 'img' };

    return (
      <div
        {...accessibility}
        {...props}
        ref={ref}
        className={clsx('lg-uptime-bar', className)}
        data-arrived={arrived ? '' : undefined}
        data-scrubbing={scrubbing ? '' : undefined}
        onBlur={handleBlur}
        onFocus={handleFocus}
        onKeyDown={handleKeyDown}
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointer}
        onPointerLeave={handlePointerLeave}
        onPointerMove={handlePointer}
      >
        <div ref={barsRef} aria-hidden className="lg-uptime-bar-days">
          {days.map((entry, position) => (
            <span
              // Days are positional: each slot holds the same day of the range.
              key={position}
              className="lg-uptime-bar-day"
              data-current={scrubbing && position === current ? '' : undefined}
              data-level={uptimeLevel(entry, thresholds)}
              // SAFETY: CSSProperties has no custom-property index; this adds one number-valued property.
              style={{ '--lg-uptime-bar-index': position } as CSSProperties}
            />
          ))}
        </div>
        {day ? (
          <GlassPanel
            ref={tooltipRef}
            aria-hidden
            className="lg-tooltip-content lg-uptime-bar-tooltip"
            elevation="raised"
            refraction="none"
            variant="card"
          >
            {renderTooltip?.(day, current, level) ?? (
              <>
                <p className="lg-uptime-bar-tooltip-date">{day.date}</p>
                <p className="lg-uptime-bar-tooltip-row">
                  <span className="lg-uptime-bar-key" data-level={level} />
                  {day.uptime === null ? 'No data' : `${percentText(day.uptime)} uptime`}
                </p>
                {day.uptime === null ? null : (
                  <p className="lg-uptime-bar-tooltip-note">
                    {day.note ?? sentence(incidentText(day.incidents))}
                  </p>
                )}
              </>
            )}
          </GlassPanel>
        ) : null}
      </div>
    );
  },
);

GlassUptimeBar.displayName = 'GlassUptimeBar';
