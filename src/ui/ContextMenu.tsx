import { useEffect, useState } from 'react';

export interface MenuItem {
  label?: string;
  action?: () => void;
  kbd?: string;
  danger?: boolean;
  disabled?: boolean;
  sep?: boolean;
}

let setter: ((m: { x: number; y: number; items: MenuItem[] } | null) => void) | null = null;

export function openContextMenu(x: number, y: number, items: MenuItem[]) {
  setter?.({ x, y, items });
}

export function ContextMenuHost() {
  const [m, setM] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  useEffect(() => {
    setter = setM;
    const close = () => setM(null);
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', close);
    };
  }, []);
  if (!m) return null;
  const h = m.items.length * 28 + 10;
  const y = Math.min(m.y, window.innerHeight - h - 8);
  const x = Math.min(m.x, window.innerWidth - 230);
  return (
    <div className="ctx" style={{ left: x, top: Math.max(8, y) }} onPointerDown={(e) => e.stopPropagation()}>
      {m.items.map((it, i) =>
        it.sep ? (
          <hr key={i} />
        ) : (
          <div
            key={i}
            className={`it ${it.disabled ? 'dis' : ''}`}
            style={it.danger ? { color: 'var(--danger)' } : undefined}
            onClick={() => {
              setM(null);
              it.action?.();
            }}
          >
            <span>{it.label}</span>
            {it.kbd && <kbd>{it.kbd}</kbd>}
          </div>
        ),
      )}
    </div>
  );
}
