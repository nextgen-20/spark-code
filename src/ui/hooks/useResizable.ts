import { useCallback, useEffect, useRef, useState } from 'react';

// Pointer-drag resize with persisted size. `axis` x resizes width, y resizes height.
export function useResizable(key: string, initial: number, min: number, max: number, axis: 'x' | 'y', invert = false) {
  const [size, setSize] = useState(() => {
    try { const v = Number(localStorage.getItem(key)); if (v >= min && v <= max) return v; } catch {}
    return initial;
  });
  const sizeRef = useRef(size);
  sizeRef.current = size;

  useEffect(() => { try { localStorage.setItem(key, String(size)); } catch {} }, [key, size]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const start = axis === 'x' ? e.clientX : e.clientY;
    const startSize = sizeRef.current;
    const move = (ev: PointerEvent) => {
      const delta = (axis === 'x' ? ev.clientX : ev.clientY) - start;
      setSize(Math.max(min, Math.min(max, startSize + (invert ? -delta : delta))));
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, [axis, min, max, invert]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 12;
    const dec = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const inc = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    if (e.key !== dec && e.key !== inc) return;
    e.preventDefault();
    const dir = (e.key === inc ? 1 : -1) * (invert ? -1 : 1);
    setSize(s => Math.max(min, Math.min(max, s + dir * step)));
  }, [axis, min, max, invert]);

  return { size, handleProps: { onPointerDown, onKeyDown, role: 'separator' as const, tabIndex: 0, 'aria-orientation': (axis === 'x' ? 'vertical' : 'horizontal') as 'vertical' | 'horizontal' } };
}
