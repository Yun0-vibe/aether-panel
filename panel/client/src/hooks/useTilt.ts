import { useCallback, useRef } from "react";

/**
 * Pointer-tracked 3D tilt. Attach the returned ref + handlers to any element
 * to get a subtle perspective tilt that follows the cursor and springs back
 * on leave. Disabled for touch pointers and when the user prefers reduced
 * motion. Also exposes --gx/--gy CSS vars for a glare highlight layer.
 */
export function useTilt<T extends HTMLElement = HTMLDivElement>(maxDeg = 5, scale = 1.012) {
  const ref = useRef<T | null>(null);
  const raf = useRef(0);

  const reduced = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const el = ref.current;
      if (!el || e.pointerType !== "mouse" || reduced()) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const px = (e.clientX - r.left) / r.width;
      const py = (e.clientY - r.top) / r.height;
      const rx = (0.5 - py) * maxDeg * 2;
      const ry = (px - 0.5) * maxDeg * 2;
      el.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`);
      el.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`);
      cancelAnimationFrame(raf.current);
      raf.current = requestAnimationFrame(() => {
        el.style.transition = "transform 90ms linear";
        el.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(${scale})`;
      });
    },
    [maxDeg, scale],
  );

  const onPointerLeave = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    cancelAnimationFrame(raf.current);
    el.style.transition = "transform 560ms cubic-bezier(0.22, 1, 0.36, 1)";
    el.style.transform = "perspective(900px) rotateX(0deg) rotateY(0deg) scale(1)";
  }, []);

  return { ref, onPointerMove, onPointerLeave } as const;
}
