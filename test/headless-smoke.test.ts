import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { init } from "vgpu/node";

import { createSampleSceneDocument, freezeSceneDocument } from "../src/engine/scene-document";
import { renderHeadlessScene as renderHeadlessSceneCore } from "../src/renderer/headless/headless-scene";
import { loadSceneShaders } from "../scripts/load-scene-shaders";
import type { MediaTextureUpload } from "../src/renderer/image-texture";
import { FOG_EDGE_SPREAD_GRID } from "../src/renderer/render-plan";
import { renderHeadlessScene } from "../scripts/render-scene";

test("headless spike renders deterministic nontrivial pixels", { timeout: 60_000 }, async () => {
  const options = { adapter: "auto", profile: "output", size: [96, 54], time: 1.25 } as const;
  const first = await renderHeadlessScene(options);
  const second = await renderHeadlessScene(options);
  assert.equal(first.pixels.length, 96 * 54 * 4);
  assert.ok(new Set(first.pixels).size > 16);
  assert.equal(createHash("sha256").update(first.pixels).digest("hex"), createHash("sha256").update(second.pixels).digest("hex"));
  assert.equal(first.diagnostics.lightFormat, "rgba16float");
  assert.equal(first.diagnostics.sampleCount, 4);
  assert.equal(first.diagnostics.renderCount, 1);

  const pixel = (x: number, y: number) => first.pixels.slice((y * 96 + x) * 4, (y * 96 + x) * 4 + 4);
  const dark = pixel(1, 1);
  const coveredAsset = pixel(10, 20);
  const clearedAsset = pixel(26, 27);
  const uncoveredAsset = pixel(50, 27);
  assert.ok(dark[0] < 10 && dark[1] < 10 && dark[2] < 10);
  assert.ok(coveredAsset[0] < 10 && coveredAsset[1] < 10 && coveredAsset[2] < 10);
  assert.ok(clearedAsset.some((channel, index) => index < 3 && channel > 30));
  assert.ok(uncoveredAsset.some((channel, index) => index < 3 && channel > 15));
  assert.ok(first.pixels.every((channel, index) => index % 4 !== 3 || channel === 255));

  const editor = await renderHeadlessScene({ ...options, profile: "editor" });
  assert.ok(editor.pixels.some((channel, index) => index % 4 !== 3 && channel > 16));
  const editorSelection = await renderHeadlessScene({ ...options, profile: "editor", selectSampleAsset: true });
  assert.notEqual(
    createHash("sha256").update(editor.pixels).digest("hex"),
    createHash("sha256").update(editorSelection.pixels).digest("hex")
  );
});

test("headless rendering accepts uploaded image textures", { timeout: 60_000 }, async () => {
  const base = createSampleSceneDocument();
  const scene = freezeSceneDocument({
    ...base,
    layers: base.layers.filter((layer) => layer.type === "assets"),
  });
  const upload = {
    width: 2,
    height: 2,
    upload(gpu: Parameters<MediaTextureUpload["upload"]>[0], texture: Parameters<MediaTextureUpload["upload"]>[1]) {
      gpu.gpu.queue.writeTexture(
        { texture: texture.gpu },
        new Uint8Array([
          255, 0, 0, 255, 255, 0, 0, 255,
          255, 0, 0, 255, 255, 0, 0, 255,
        ]),
        { bytesPerRow: 8, rowsPerImage: 2 },
        [2, 2, 1]
      );
    },
    dispose() {},
  };
  const rendered = await renderHeadlessScene({
    adapter: "auto",
    profile: "output",
    size: [96, 54],
    time: 0,
    scene,
    uploads: [upload],
  });
  const offset = (8 * 96 + 8) * 4;
  assert.deepEqual([...rendered.pixels.slice(offset, offset + 4)], [255, 0, 0, 255]);
});

test("the present pass preserves ordinary sRGB asset colors", { timeout: 60_000 }, async () => {
  const base = createSampleSceneDocument();
  const scene = freezeSceneDocument({
    ...base,
    layers: base.layers.filter((layer) => layer.type === "assets"),
  });
  const rendered = await renderHeadlessScene({
    adapter: "auto",
    profile: "output",
    size: [96, 54],
    time: 0,
    scene,
  });
  const offset = (8 * 96 + 8) * 4;
  assert.deepEqual([...rendered.pixels.slice(offset, offset + 4)], [45, 72, 70, 255]);
});

test("fog feathering spreads outward without weakening opaque coverage", { timeout: 60_000 }, async () => {
  assert.equal(FOG_EDGE_SPREAD_GRID, 1 / 16);
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer);
  const fogged = freezeSceneDocument({
    ...base,
    layers: base.layers.map((layer) => layer.type === "fog" ? {
      ...fogLayer,
      fogPolygons: [{
        vertices: [{ x: 10, y: 3 }, { x: 15, y: 3 }, { x: 15, y: 18 }, { x: 10, y: 18 }],
        visibleOnTable: true,
      }],
      fogClearPolygons: [],
    } : layer),
  });
  const bare = freezeSceneDocument({
    ...base,
    layers: base.layers.filter((layer) => layer.type === "assets"),
  });
  const options = { adapter: "auto", profile: "output", size: [768, 432], time: 0 } as const;
  const foggedPixels = await renderHeadlessScene({ ...options, scene: fogged });
  const barePixels = await renderHeadlessScene({ ...options, scene: bare });
  const pixel = (pixels: Uint8Array, x: number, y: number) => [...pixels.slice((y * 768 + x) * 4, (y * 768 + x) * 4 + 3)];
  const outside = pixel(foggedPixels.pixels, 193, 166);
  const falloff = pixel(foggedPixels.pixels, 195, 166);
  const opaque = pixel(foggedPixels.pixels, 197, 166);
  const source = pixel(barePixels.pixels, 195, 166);
  assert.deepEqual(outside, pixel(barePixels.pixels, 193, 166));
  assert.ok(falloff.every((channel, index) => channel > 0 && channel < source[index]));
  assert.deepEqual(opaque, [0, 0, 0]);
});

test("colored lights replace ambient illumination while walls and fog occlude them", { timeout: 60_000 }, async () => {
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer);
  const makeScene = (options: { energy?: number; fogged?: boolean; wallVisible?: boolean; lights?: boolean; whiteLight?: boolean }) => freezeSceneDocument({
    ...base,
    layers: base.layers.map((layer) => layer.id === fogLayer.id ? {
      ...fogLayer,
      fogPolygons: options.fogged
        ? [{ vertices: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 25 }, { x: 0, y: 25 }], visibleOnTable: true }]
        : [],
      fogClearPolygons: [],
      lightSources: options.lights === false
        ? []
        : [{
            position: { x: 10, y: 10 },
            brightLightDistance: 3,
            dimLightDistance: 12,
            color: options.whiteLight
              ? { r: 255, g: 255, b: 255, a: options.energy ?? 255 }
              : { r: 255, g: 80, b: 40, a: options.energy ?? 255 },
          }],
      obstructionPolygons: [{ vertices: [{ x: 12, y: 0 }, { x: 12, y: 20 }], visibleOnTable: options.wallVisible ?? false }],
    } : layer),
  });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 0 } as const;
  const ambient = await renderHeadlessScene({ ...options, scene: makeScene({}) });
  const shadowed = await renderHeadlessScene({ ...options, scene: makeScene({ wallVisible: true }) });
  const white = await renderHeadlessScene({ ...options, scene: makeScene({ whiteLight: true }) });
  const halfEnergy = await renderHeadlessScene({ ...options, scene: makeScene({ energy: 128 }) });
  const fogged = await renderHeadlessScene({ ...options, scene: makeScene({ fogged: true }) });
  const bare = await renderHeadlessScene({ ...options, scene: makeScene({ lights: false }) });
  const sample = (pixels: Uint8Array, x: number, y: number) => [...pixels.slice((y * 256 + x) * 4, (y * 256 + x) * 4 + 3)];
  const ambientOutside = sample(ambient.pixels, 193, 65);
  const bareOutside = sample(bare.pixels, 193, 65);
  const behindWall = sample(shadowed.pixels, 98, 65);
  const withoutWall = sample(ambient.pixels, 98, 65);
  const underWhiteLight = sample(white.pixels, 98, 65);
  const coloredSource = sample(ambient.pixels, 65, 65);
  const halfEnergySource = sample(halfEnergy.pixels, 65, 65);
  const halfEnergyFalloff = sample(halfEnergy.pixels, 98, 65);
  const revealedSource = sample(fogged.pixels, 65, 65);
  const concealedOutside = sample(fogged.pixels, 193, 65);
  const chroma = (color: number[]) => Math.max(...color) - Math.min(...color);
  assert.ok(ambientOutside.reduce((sum, channel) => sum + channel, 0) < bareOutside.reduce((sum, channel) => sum + channel, 0));
  assert.ok(chroma(ambientOutside) < chroma(bareOutside), `${ambientOutside} should be less saturated than ${bareOutside}`);
  assert.ok(withoutWall[0] > behindWall[0], `${withoutWall} should be brighter than ${behindWall}`);
  assert.ok(withoutWall[2] < underWhiteLight[2], `${withoutWall} should retain less blue than white light ${underWhiteLight}`);
  assert.ok(
    coloredSource.reduce((sum, channel) => sum + channel, 0) > withoutWall.reduce((sum, channel) => sum + channel, 0),
    `the bright core ${coloredSource} should not form a dark center inside the falloff ${withoutWall}`,
  );
  assert.ok(
    coloredSource.reduce((sum, channel) => sum + channel, 0) > halfEnergySource.reduce((sum, channel) => sum + channel, 0),
    `full energy ${coloredSource} should emit more radiance than half energy ${halfEnergySource}`,
  );
  assert.ok(
    withoutWall.reduce((sum, channel) => sum + channel, 0) > halfEnergyFalloff.reduce((sum, channel) => sum + channel, 0),
    `full energy ${withoutWall} should exceed half energy ${halfEnergyFalloff} in the falloff`,
  );
  assert.ok(revealedSource.some((channel) => channel > 0), `${revealedSource} should punch through fog at the light source`);
  assert.deepEqual(concealedOutside, [0, 0, 0]);
});

test("separate wall segments contain direct light outside a closed room", { timeout: 60_000 }, async () => {
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer);
  const scene = (energy: number) => freezeSceneDocument({
    ...base,
    layers: base.layers.map((layer) => layer.id === fogLayer.id ? {
      ...fogLayer,
      fogPolygons: [],
      fogClearPolygons: [],
      lightSources: [{
        position: { x: 6, y: 6 },
        brightLightDistance: 4,
        dimLightDistance: 12,
        color: { r: 255, g: 160, b: 80, a: energy },
      }],
      obstructionPolygons: [
        { vertices: [{ x: 8, y: 8 }, { x: 12, y: 8 }], visibleOnTable: true },
        { vertices: [{ x: 12, y: 8 }, { x: 12, y: 12 }], visibleOnTable: true },
        { vertices: [{ x: 12, y: 12 }, { x: 8, y: 12 }], visibleOnTable: true },
        { vertices: [{ x: 8, y: 12 }, { x: 8, y: 8 }], visibleOnTable: true },
      ],
    } : layer),
  });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 0 } as const;
  const lit = await renderHeadlessScene({ ...options, scene: scene(255) });
  const dark = await renderHeadlessScene({ ...options, scene: scene(0) });
  const sample = (pixels: Uint8Array) => [...pixels.slice((65 * 256 + 65) * 4, (65 * 256 + 65) * 4 + 3)];
  const litOutside = sample(lit.pixels);
  const darkOutside = sample(dark.pixels);
  assert.ok(
    litOutside.every((channel, index) => Math.abs(channel - darkOutside[index]) <= 2),
    `closed walls should contain direct light: ${litOutside} versus ${darkOutside}`,
  );
});

test("fog clips bounced radiance at dim radius while open space keeps the cascade", { timeout: 60_000 }, async () => {
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer);
  const scene = (energy: number, fogged: boolean) => freezeSceneDocument({
    ...base,
    layers: base.layers.map((layer) => layer.id === fogLayer.id ? {
      ...fogLayer,
      fogPolygons: fogged
        ? [{ vertices: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 25 }, { x: 0, y: 25 }], visibleOnTable: true }]
        : [],
      fogClearPolygons: [],
      lightSources: [{
        position: { x: 10, y: 10 },
        brightLightDistance: 1,
        dimLightDistance: 3,
        color: { r: 255, g: 120, b: 40, a: energy },
      }],
      obstructionPolygons: [{ vertices: [{ x: 8, y: 12 }, { x: 16, y: 12 }], visibleOnTable: true }],
    } : layer),
  });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 0 } as const;
  const openLit = await renderHeadlessScene({ ...options, scene: scene(255, false) });
  const openDark = await renderHeadlessScene({ ...options, scene: scene(0, false) });
  const foggedLit = await renderHeadlessScene({ ...options, scene: scene(255, true) });
  const foggedDark = await renderHeadlessScene({ ...options, scene: scene(0, true) });
  const sample = (pixels: Uint8Array) => [...pixels.slice((65 * 256 + 91) * 4, (65 * 256 + 91) * 4 + 3)];
  const openBounce = sample(openLit.pixels);
  const openBaseline = sample(openDark.pixels);
  const foggedOutside = sample(foggedLit.pixels);
  const foggedBaseline = sample(foggedDark.pixels);
  let maximumOpenDelta = 0;
  let maximumOpenPoint = [0, 0];
  for (let y = 50; y <= 80; y++) {
    for (let x = 86; x <= 110; x++) {
      const offset = (y * 256 + x) * 4;
      const delta = openLit.pixels[offset] - openDark.pixels[offset];
      if (delta > maximumOpenDelta) {
        maximumOpenDelta = delta;
        maximumOpenPoint = [x, y];
      }
    }
  }
  assert.ok(
    maximumOpenDelta > 1,
    `open space should retain bounced cascade radiance beyond the dim radius: max ${maximumOpenDelta} at ${maximumOpenPoint}; ${openBounce} versus ${openBaseline}`,
  );
  assert.ok(
    foggedOutside.every((channel, index) => Math.abs(channel - foggedBaseline[index]) <= 1),
    `fog should be entirely unilluminated beyond the dim radius: ${foggedOutside} versus ${foggedBaseline}`,
  );
});

test("each colored light keeps independent cascade reachability", { timeout: 60_000 }, async () => {
  const base = createSampleSceneDocument();
  const fogLayer = base.layers.find((layer) => layer.type === "fog");
  assert.ok(fogLayer);
  const scene = (redEnergy: number) => freezeSceneDocument({
    ...base,
    layers: base.layers.map((layer) => layer.id === fogLayer.id ? {
      ...fogLayer,
      fogPolygons: [],
      fogClearPolygons: [],
      lightSources: [
        {
          position: { x: 6, y: 10 },
          brightLightDistance: 3,
          dimLightDistance: 12,
          color: { r: 255, g: 20, b: 20, a: redEnergy },
        },
        {
          position: { x: 10, y: 10 },
          brightLightDistance: 2,
          dimLightDistance: 5,
          color: { r: 20, g: 80, b: 255, a: 255 },
        },
      ],
      obstructionPolygons: [
        { vertices: [{ x: 8, y: 8 }, { x: 12, y: 8 }], visibleOnTable: true },
        { vertices: [{ x: 12, y: 8 }, { x: 12, y: 12 }], visibleOnTable: true },
        { vertices: [{ x: 12, y: 12 }, { x: 8, y: 12 }], visibleOnTable: true },
        { vertices: [{ x: 8, y: 12 }, { x: 8, y: 8 }], visibleOnTable: true },
      ],
    } : layer),
  });
  const options = { adapter: "auto", profile: "output", size: [256, 144], time: 0 } as const;
  const both = await renderHeadlessScene({ ...options, scene: scene(255) });
  const blueOnly = await renderHeadlessScene({ ...options, scene: scene(0) });
  const sample = (pixels: Uint8Array) => [...pixels.slice((65 * 256 + 65) * 4, (65 * 256 + 65) * 4 + 3)];
  const sealedWithRed = sample(both.pixels);
  const sealedWithoutRed = sample(blueOnly.pixels);
  assert.ok(
    sealedWithRed.every((channel, index) => Math.abs(channel - sealedWithoutRed[index]) <= 2),
    `an exterior red light must not borrow the interior blue light's reachability: ${sealedWithRed} versus ${sealedWithoutRed}`,
  );
});

test("headless rendering reuses a caller-owned GPU and releases per-frame resources", { timeout: 60_000 }, async () => {
  const shaders = await loadSceneShaders();
  const gpu = await init({ adapter: "auto", label: "shared-headless-test" });
  try {
    const options = {
      gpu,
      shaders,
      profile: "output",
      size: [192, 108],
      time: 1.25,
    } as const;
    const first = await renderHeadlessSceneCore(options);
    const second = await renderHeadlessSceneCore(options);
    assert.equal(createHash("sha256").update(first.pixels).digest("hex"), createHash("sha256").update(second.pixels).digest("hex"));
    assert.equal(gpu.disposed, false);
    const resized = await renderHeadlessSceneCore({ ...options, size: [96, 54] });
    assert.equal(resized.pixels.length, 96 * 54 * 4);
    assert.equal(gpu.disposed, false);
  } finally {
    gpu.dispose();
  }
});
