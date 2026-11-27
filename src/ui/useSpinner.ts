import { useEffect, useRef, useState } from 'react';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function useSpinner(active: boolean, intervalMs = 80): string {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setFrame((current) => current + 1), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return FRAMES[frame % FRAMES.length]!;
}

export function useElapsedSeconds(active: boolean): number {
  const started = useRef(Date.now());
  const [, force] = useState(0);
  useEffect(() => {
    if (!active) return;
    started.current = Date.now();
    const timer = setInterval(() => force((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return active ? Math.max(0, Math.floor((Date.now() - started.current) / 1000)) : 0;
}
