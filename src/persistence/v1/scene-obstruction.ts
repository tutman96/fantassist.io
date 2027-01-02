import type { ObstructionKind } from "@/engine/scene-document";
import { OBSTRUCTION_KINDS } from "@/engine/scene-document";

const V1_OBSTRUCTION_KINDS: Record<ObstructionKind, number> = {
  wall: 0,
  door: 1,
  window: 2,
  portcullis: 3,
};

export function projectObstructionKind(value: number | undefined): ObstructionKind {
  switch (value) {
    case 1:
      return "door";
    case 2:
      return "window";
    case 3:
      return "portcullis";
    default:
      return "wall";
  }
}

export function persistObstructionKind(kind: ObstructionKind): number | undefined {
  return kind === "wall" ? undefined : V1_OBSTRUCTION_KINDS[kind];
}

export function isObstructionKind(value: string): value is ObstructionKind {
  return (OBSTRUCTION_KINDS as readonly string[]).includes(value);
}
