import type { RgbColor } from "@/engine/scene-document";
import { cn } from "@/lib/utils";

const RANGE_THUMB_CLASS = [
  "[&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full",
  "[&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-white/80 [&::-webkit-slider-thumb]:bg-[#100d20]",
  "[&::-webkit-slider-thumb]:shadow-[0_0_0_1px_rgba(0,0,0,0.8)] [&::-webkit-slider-thumb]:transition-transform",
  "[&::-webkit-slider-thumb]:hover:scale-110",
  "[&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full",
  "[&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-white/80 [&::-moz-range-thumb]:bg-[#100d20]",
].join(" ");

const RANGE_TRACK_CLASS = [
  "[&::-webkit-slider-runnable-track]:h-4 [&::-webkit-slider-runnable-track]:bg-transparent",
  "[&::-moz-range-track]:h-4 [&::-moz-range-track]:bg-transparent",
].join(" ");

const SINGLE_RANGE_INPUT_CLASS = [
  RANGE_TRACK_CLASS,
  RANGE_THUMB_CLASS,
  "relative z-10 block h-4 w-full cursor-ew-resize appearance-none bg-transparent outline-none",
  "disabled:cursor-not-allowed disabled:opacity-40",
  "focus-visible:[&::-webkit-slider-thumb]:border-cyan-300 focus-visible:[&::-webkit-slider-thumb]:shadow-[0_0_0_3px_rgba(103,232,249,0.22)]",
  "focus-visible:[&::-moz-range-thumb]:border-cyan-300",
].join(" ");

const DUAL_RANGE_INPUT_CLASS = [
  RANGE_TRACK_CLASS,
  RANGE_THUMB_CLASS,
  "pointer-events-none absolute inset-0 h-4 w-full appearance-none bg-transparent outline-none",
  "[&::-webkit-slider-thumb]:pointer-events-auto [&::-moz-range-thumb]:pointer-events-auto",
].join(" ");

export function isRangeChangeKey(key: string): boolean {
  return key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown"
    || key === "Home" || key === "End" || key === "PageUp" || key === "PageDown";
}

export function InspectorSlider({
  ariaLabel,
  background,
  description,
  disabled,
  display,
  footer,
  label,
  max,
  min,
  onChange,
  onCommit,
  onStart,
  step,
  value,
}: {
  readonly ariaLabel?: string;
  readonly background?: string;
  readonly description?: React.ReactNode;
  readonly disabled?: boolean;
  readonly display?: string;
  readonly footer?: React.ReactNode;
  readonly label: string;
  readonly max: number;
  readonly min: number;
  readonly onChange: (value: number) => void;
  readonly onCommit?: () => void;
  readonly onStart?: () => void;
  readonly step: number;
  readonly value: number;
}) {
  const percent = max === min ? 0 : Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return (
    <label className="grid min-w-0 gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      <span className="flex justify-between gap-2">
        <span>{label}</span>
        {display !== undefined ? <span className="text-cyan-100/65">{display}</span> : null}
      </span>
      <span className="relative block h-4">
        <span className={cn(
          "absolute inset-x-0 top-1/2 block h-1.5 -translate-y-1/2 overflow-hidden rounded-full border border-white/10",
          background ? "bg-transparent" : "bg-white/10"
        )}>
          {background
            ? <span className="absolute inset-0 block" style={{ background }} />
            : <span className="absolute inset-y-0 left-0 block bg-cyan-300/70" style={{ width: `${percent}%` }} />}
        </span>
        <input
          type="range"
          aria-label={ariaLabel}
          disabled={disabled}
          min={min}
          max={max}
          step={step}
          value={value}
          onPointerDown={() => onStart?.()}
          onPointerUp={() => onCommit?.()}
          onPointerCancel={() => onCommit?.()}
          onBlur={() => onCommit?.()}
          onKeyDown={(event) => {
            if (isRangeChangeKey(event.key)) onStart?.();
          }}
          onKeyUp={(event) => {
            if (isRangeChangeKey(event.key)) onCommit?.();
          }}
          onChange={(event) => onChange(Number(event.currentTarget.value))}
          className={SINGLE_RANGE_INPUT_CLASS}
        />
      </span>
      {description ? <span className="text-[8px] tracking-normal text-violet-100/35 normal-case">{description}</span> : null}
      {footer}
    </label>
  );
}

export function InspectorDualRangeSlider({
  ariaLabels,
  background,
  display,
  high,
  highText,
  label,
  low,
  lowText,
  max,
  min,
  minGap = 0,
  onChange,
  onCommit,
  onStart,
  step,
}: {
  readonly ariaLabels: readonly [string, string];
  readonly background?: string;
  readonly display: string;
  readonly high: number;
  readonly highText?: string;
  readonly label: string;
  readonly low: number;
  readonly lowText?: string;
  readonly max: number;
  readonly min: number;
  readonly minGap?: number;
  readonly onChange: (low: number, high: number) => void;
  readonly onCommit: () => void;
  readonly onStart: () => void;
  readonly step: number;
}) {
  const span = Math.max(max - min, 1);
  const lowPercent = Math.max(0, Math.min(100, ((low - min) / span) * 100));
  const highPercent = Math.max(0, Math.min(100, ((high - min) / span) * 100));
  const handleKey = (event: React.KeyboardEvent<HTMLInputElement>, start: boolean) => {
    if (!isRangeChangeKey(event.key)) return;
    if (start) onStart();
    else onCommit();
  };
  const sharedInputProps = {
    min,
    max,
    step,
    onPointerDown: onStart,
    onPointerUp: onCommit,
    onPointerCancel: onCommit,
    onBlur: onCommit,
  };
  return (
    <div className="grid gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      <span className="flex justify-between gap-2">
        <span>{label}</span>
        <span className="text-cyan-100/65">{display}</span>
      </span>
      <div className="relative h-4">
        <div className={cn(
          "absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full border border-white/10",
          background ? "bg-transparent" : "bg-white/10"
        )}>
          {background
            ? <div className="absolute inset-0" style={{ background }} />
            : <div className="absolute inset-y-0 bg-cyan-300/70" style={{ left: `${lowPercent}%`, width: `${Math.max(0, highPercent - lowPercent)}%` }} />}
        </div>
        <input
          {...sharedInputProps}
          type="range"
          aria-label={ariaLabels[0]}
          aria-valuetext={lowText}
          value={low}
          onKeyDown={(event) => handleKey(event, true)}
          onKeyUp={(event) => handleKey(event, false)}
          onChange={(event) => onChange(Math.max(min, Math.min(Number(event.currentTarget.value), high - minGap)), high)}
          className={`${DUAL_RANGE_INPUT_CLASS} z-20`}
        />
        <input
          {...sharedInputProps}
          type="range"
          aria-label={ariaLabels[1]}
          aria-valuetext={highText}
          value={high}
          onKeyDown={(event) => handleKey(event, true)}
          onKeyUp={(event) => handleKey(event, false)}
          onChange={(event) => onChange(low, Math.min(max, Math.max(Number(event.currentTarget.value), low + minGap)))}
          className={`${DUAL_RANGE_INPUT_CLASS} z-10`}
        />
      </div>
    </div>
  );
}

export function SegmentedControl<T extends string | boolean>({
  label,
  onChange,
  options,
  value,
}: {
  readonly label?: string;
  readonly onChange: (value: T) => void;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly value: T;
}) {
  return (
    <div className="grid gap-1 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      {label ? <span>{label}</span> : null}
      <div
        role="group"
        aria-label={label}
        className="grid overflow-hidden border border-white/10 bg-black/25"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((option, index) => {
          const selected = option.value === value;
          return (
            <button
              key={String(option.value)}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                if (!selected) onChange(option.value);
              }}
              className={cn(
                "flex h-7 min-w-0 cursor-pointer items-center justify-center px-2 text-[9px] tracking-[0.06em] uppercase outline-none transition-colors focus-visible:relative focus-visible:border focus-visible:border-cyan-300/60 focus-visible:ring-[3px] focus-visible:ring-cyan-300/20",
                index > 0 && "border-l border-white/10",
                selected ? "bg-cyan-300/15 text-cyan-100" : "text-violet-100/35 hover:bg-cyan-400/5 hover:text-violet-100/60"
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function RgbColorField({ label, value, onChange, onCommit }: {
  readonly label: string;
  readonly value: RgbColor;
  readonly onChange: (color: RgbColor) => void;
  readonly onCommit: () => void;
}) {
  const hex = rgbHex(value);
  return (
    <label className="flex items-center justify-between gap-2 font-mono text-[8px] tracking-[0.08em] text-violet-100/45 uppercase">
      <span>{label}</span>
      <span className="flex h-7 items-center gap-2 border border-white/10 bg-black/25 px-2 text-[9px] text-violet-100/70 focus-within:border-cyan-300/50">
        <span>{hex.toUpperCase()}</span>
        <span className="relative block size-4 border border-white/50 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.35)]" style={{ backgroundColor: hex }}>
          <input
            type="color"
            aria-label={label}
            value={hex}
            onChange={(event) => onChange(hexToRgb(event.currentTarget.value))}
            onBlur={onCommit}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </span>
      </span>
    </label>
  );
}

function rgbHex(color: RgbColor): string {
  return `#${[color.r, color.g, color.b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function hexToRgb(hex: string): RgbColor {
  const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "ffffff";
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
  };
}
