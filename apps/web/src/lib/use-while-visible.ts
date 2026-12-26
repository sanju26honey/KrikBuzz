import { useEffect, useRef, useState } from 'react';

/** `value` as of the last time the node was on screen, so a hidden tab asks the API for nothing. */
export function useWhileVisible(value: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [seen, setSeen] = useState<string>();
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry?.isIntersecting === true);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);
  if (visible && seen !== value) setSeen(value);
  return [ref, seen] as const;
}
