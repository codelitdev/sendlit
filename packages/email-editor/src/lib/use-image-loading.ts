import { type RefObject, useLayoutEffect, useState } from "react";

/** Whether the image inside `ref` is still on its way. `src` is the address it
 * shows, or undefined for a block that isn't an image. A failed image counts as
 * done: the browser then shows its alt text. */
export function useImageLoading(
  ref: RefObject<HTMLElement | null>,
  src: string | undefined,
): boolean {
  const [loading, setLoading] = useState(false);

  useLayoutEffect(() => {
    const image = src ? ref.current?.querySelector("img") : null;
    if (!image || image.complete) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const done = () => setLoading(false);
    image.addEventListener("load", done);
    image.addEventListener("error", done);
    return () => {
      image.removeEventListener("load", done);
      image.removeEventListener("error", done);
    };
  }, [ref, src]);

  return loading;
}
