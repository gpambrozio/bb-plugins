/** Whether an element is at least `min` pixels wide, as it is now: the board's own width, not the window's, decides its layout. */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export function useWide<T extends HTMLElement>(min: number): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measure = () => setWide(element.clientWidth >= min);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [min]);
  return [ref, wide];
}
