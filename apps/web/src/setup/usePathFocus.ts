import { useLayoutEffect, useRef } from "react";

export function usePathFocus(count: number) {
  const add = useRef<HTMLButtonElement>(null);
  const last = useRef<HTMLInputElement>(null);
  const adding = useRef(false);
  useLayoutEffect(() => {
    if (!adding.current) return;
    adding.current = false;
    last.current?.focus();
  }, [count]);
  return {
    add,
    last,
    focusNew: () => {
      adding.current = true;
    },
  };
}
