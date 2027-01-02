"use client";

import { useState } from "react";
import { Search, WandSparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { EffectTool } from "@/features/editor/editor-tool";
import { EDITOR_EFFECT_DEFINITIONS } from "@/features/editor/effect-definitions";
import { EffectIcon } from "@/features/editor/effect-icon";
import { useMediaQuery } from "@/features/editor/use-media-query";

const SEARCH_KEYWORDS: Readonly<Record<EffectTool, string>> = {
  rain: "water precipitation drops storm",
  embers: "fire sparks ash heat",
  fireflies: "glow bugs insects lights",
  cloud: "fog mist smoke gas dust",
  "acid-pool": "toxic poison slime green",
  "lava-pool": "magma molten fire volcano",
  "ice-field": "frost frozen snow cold",
  vortex: "tornado whirlwind spiral storm",
  "creeping-vines": "plants foliage moss overgrowth",
  "underwater-caustics": "water light ripples ocean",
  "heat-shimmer": "heat haze mirage distortion thermal ripple",
  "rgb-shift": "chromatic aberration prism split fringe colors glitch corruption scanline digital",
  "arc-lightning": "lightning electric thunder bolt storm shock zap",
  "spider-webs": "spider web cobweb silk trap arachnid",
  portal: "gateway magic circle rift",
  "wall-of-fire": "flames barrier blaze",
};

const EFFECT_OPTIONS = Object.values(EDITOR_EFFECT_DEFINITIONS).map((definition) => ({
  effect: definition.kind,
  label: definition.label,
  iconClassName: definition.iconClassName.replace(/^size-\S+/, "size-6"),
  searchText: `${definition.label} ${definition.kind} ${SEARCH_KEYWORDS[definition.kind]}`.toLowerCase(),
}));

export function EffectPicker({ active, effect, label = "Effects", onSelect }: {
  readonly active: boolean;
  readonly effect: EffectTool;
  readonly label?: string;
  readonly onSelect: (effect: EffectTool) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const compact = useMediaQuery("(max-width: 639px)");
  const queryTokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filteredOptions = queryTokens.length === 0
    ? EFFECT_OPTIONS
    : EFFECT_OPTIONS.filter((option) => queryTokens.every((token) => option.searchText.includes(token)));

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setQuery("");
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Toggle
              aria-label={label}
              pressed={active}
              style={{ borderRadius: 0 }}
              className="size-9 max-sm:size-10 border border-transparent text-violet-100/60 hover:border-violet-300/20 hover:bg-violet-400/12 hover:text-white data-[state=on]:border-violet-300/50 data-[state=on]:bg-violet-500/35 data-[state=on]:text-white data-[state=on]:shadow-[inset_3px_0_0_#c4b5fd,0_0_14px_rgba(139,92,246,0.35)] data-[state=on]:[&_svg]:stroke-white data-[state=on]:[&_svg]:stroke-[2.5] data-[state=on]:[&_svg]:drop-shadow-[0_0_4px_rgba(221,214,254,0.7)]"
            >
              <WandSparkles aria-hidden="true" />
            </Toggle>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right" className="rounded-none">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        side={compact ? "bottom" : "right"}
        align="start"
        sideOffset={compact ? 6 : 4}
        collisionPadding={12}
        className="max-h-[calc(var(--radix-popover-content-available-height)-0.5rem)] w-80 max-w-[calc(100vw-1.5rem)] gap-2 overflow-hidden rounded-none border-violet-300/20 bg-[#100d20] p-2 text-violet-50"
      >
        <div className="flex items-center justify-between px-1">
          <p className="font-mono text-[9px] tracking-[0.12em] text-violet-100/45 uppercase">Choose effect</p>
          <span aria-hidden="true" className="font-mono text-[9px] text-violet-100/30">{filteredOptions.length}</span>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-violet-200/35" aria-hidden="true" />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search effects"
            aria-label="Search effects"
            autoFocus={!compact}
            className="h-10 rounded-none border-violet-300/15 bg-black/25 pr-2 pl-8 text-base text-violet-50 placeholder:text-violet-200/30 sm:h-8 sm:text-xs"
          />
        </div>
        {filteredOptions.length > 0 ? (
          <div className="grid max-h-[min(22rem,calc(var(--radix-popover-content-available-height)-8rem))] grid-cols-4 gap-1.5 overflow-y-auto overscroll-contain p-0.5 [scrollbar-color:rgba(167,139,250,0.35)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-violet-300/25">
            {filteredOptions.map((option) => {
              const selected = active && effect === option.effect;
              return (
                <Button
                  key={option.effect}
                  type="button"
                  variant="ghost"
                  aria-pressed={selected}
                  onClick={() => {
                    onSelect(option.effect);
                    setQuery("");
                    setOpen(false);
                  }}
                  className={`group flex h-auto min-h-20 w-full flex-col items-center justify-center gap-1.5 whitespace-normal border px-1 py-1.5 text-center text-[10px] leading-tight ${selected
                    ? "border-violet-300/50 bg-violet-500/25 text-white"
                    : "border-violet-300/10 bg-violet-400/[0.03] text-violet-100/70 hover:border-violet-300/25 hover:bg-violet-400/12 hover:text-white"}`}
                >
                  <span className={`grid size-10 shrink-0 place-items-center border transition-colors ${selected
                    ? "border-violet-300/50 bg-violet-400/20 shadow-[0_0_14px_rgba(139,92,246,0.3)]"
                    : "border-violet-300/10 bg-black/25 group-hover:border-violet-300/25 group-hover:bg-violet-400/10"}`}
                  >
                    <EffectIcon effect={option.effect} className={option.iconClassName} strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <span className="line-clamp-2 text-balance">{option.label}</span>
                </Button>
              );
            })}
          </div>
        ) : (
          <p role="status" className="px-2 py-6 text-center text-[10px] text-violet-100/45">
            No effects match “{query.trim()}”.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
