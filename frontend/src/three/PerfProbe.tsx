/**
 * Development aid: measures what a frame costs, independent of the browser's
 * frame rate (a hidden tab is throttled, so FPS alone says little).
 *
 *   await window.__twinPerf(60)  ->  { cpuMsPerFrame, drawCalls, triangles, ... }
 *
 * Add ?fps to the URL to show a live FPS meter (any build).
 * Only mounted in development builds or with ?perf / ?fps in the URL.
 */
import { Stats } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useEffect } from "react";

declare global {
  interface Window {
    __twinPerf?: (frames?: number, pixelRatio?: number) => Promise<Record<string, number | string>>;
    __twinCommits?: number[];
  }
}

const params = new URLSearchParams(location.search);
const SHOW_FPS = params.has("fps");
export const PERF_ENABLED = import.meta.env.DEV || params.has("perf") || SHOW_FPS;

export function PerfProbe() {
  const { gl, scene, camera, size } = useThree();
  useEffect(() => {
    window.__twinPerf = async (frames = 60, pixelRatio?: number) => {
      const prevRatio = gl.getPixelRatio();
      if (pixelRatio) gl.setPixelRatio(pixelRatio);
      gl.info.autoReset = false;
      gl.info.reset();
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) gl.render(scene, camera);
      const ctx = gl.getContext();
      const px = new Uint8Array(4);
      ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, px); // wait for the GPU to finish
      const ms = (performance.now() - t0) / frames;
      const info = { calls: gl.info.render.calls / frames, tris: gl.info.render.triangles / frames };
      gl.info.autoReset = true;
      const canvasSize = `${gl.domElement.width}x${gl.domElement.height}`;
      if (pixelRatio) gl.setPixelRatio(prevRatio);
      let meshes = 0, transparent = 0, shadowCasters = 0;
      scene.traverse((o) => {
        const m = o as unknown as { isMesh?: boolean; material?: { transparent?: boolean }; castShadow?: boolean };
        if (!m.isMesh) return;
        meshes++;
        if (m.material?.transparent) transparent++;
        if (m.castShadow) shadowCasters++;
      });
      const commits = window.__twinCommits ?? [];
      return {
        msPerFrame: +ms.toFixed(2),
        drawCalls: Math.round(info.calls),
        triangles: Math.round(info.tris),
        meshes, transparent, shadowCasters,
        canvas: canvasSize,
        viewport: `${size.width}x${size.height}`,
        htmlLabels: document.querySelectorAll(".pin, .room-tag, .net-tag").length,
        reactCommitMsAvg: commits.length ? +(commits.reduce((a, b) => a + b, 0) / commits.length).toFixed(1) : 0,
        reactCommitMsMax: commits.length ? +Math.max(...commits).toFixed(1) : 0,
        gpu: (() => {
          const ext = ctx.getExtension("WEBGL_debug_renderer_info");
          return ext ? String(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "?";
        })(),
      };
    };
    return () => { delete window.__twinPerf; };
  }, [gl, scene, camera, size]);
  return SHOW_FPS ? <Stats className="fps-meter" /> : null;
}

/** onRender callback for <Profiler>: keeps the last 40 commit durations. */
export function recordCommit(_id: string, _phase: string, actualDuration: number) {
  const c = (window.__twinCommits ??= []);
  c.push(actualDuration);
  if (c.length > 40) c.shift();
}
