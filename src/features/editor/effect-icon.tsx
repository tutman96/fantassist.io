import { Aperture, Bug, CircleDot, Cloud, CloudRain, Droplets, Flame, Snowflake, Sparkles, Sprout, Tornado, Volcano, Waves, Wind, Zap } from "lucide-react";

import type { EffectTool } from "@/features/editor/editor-tool";

export function EffectIcon({ effect, ...props }: { readonly effect: EffectTool } & React.ComponentProps<"svg">) {
  switch (effect) {
    case "rain": return <CloudRain {...props} />;
    case "embers": return <Flame {...props} />;
    case "fireflies": return <Sparkles {...props} />;
    case "cloud": return <Cloud {...props} />;
    case "acid-pool": return <Droplets {...props} />;
    case "lava-pool": return <Volcano {...props} />;
    case "ice-field": return <Snowflake {...props} />;
    case "vortex": return <Tornado {...props} />;
    case "portal": return <CircleDot {...props} />;
    case "creeping-vines": return <Sprout {...props} />;
    case "underwater-caustics": return <Waves {...props} />;
    case "heat-shimmer": return <Wind {...props} />;
    case "rgb-shift": return <Aperture {...props} />;
    case "arc-lightning": return <Zap {...props} />;
    case "spider-webs": return <Bug {...props} />;
    case "wall-of-fire": return <Flame {...props} />;
    default: return assertNever(effect);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unsupported effect '${value}'`);
}
