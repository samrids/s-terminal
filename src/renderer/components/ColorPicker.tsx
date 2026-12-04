import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export const PRESET_COLORS: readonly { name: string; hex: string }[] = [
  { name: 'Red', hex: '#EF4444' },
  { name: 'Orange', hex: '#F97316' },
  { name: 'Amber', hex: '#F59E0B' },
  { name: 'Green', hex: '#22C55E' },
  { name: 'Teal', hex: '#14B8A6' },
  { name: 'Sky', hex: '#0EA5E9' },
  { name: 'Blue', hex: '#3B82F6' },
  { name: 'Violet', hex: '#8B5CF6' },
  { name: 'Pink', hex: '#EC4899' },
  { name: 'Gray', hex: '#9CA3AF' },
];

const HEX = /^#[0-9a-f]{6}$/i;

interface Props {
  /** Viewport coordinates of the right-click. */
  x: number;
  y: number;
  title: string;
  value: string | undefined;
  /** Shown on the "no color" button, e.g. "Use project color". */
  clearLabel: string;
  /** Color shown next to the clear button (e.g. the Peacock color it resets to). */
  clearSwatch?: string;
  /** Nothing to clear (already using the fallback). */
  clearDisabled?: boolean;
  /** Small explanatory line under the title. */
  note?: string;
  onPick(color: string | undefined): void;
  onClose(): void;
}

/** Popup palette opened by right-clicking a tab or project. */
export function ColorPicker({ x, y, title, value, clearLabel, clearSwatch, clearDisabled, note, onPick, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const nativeRef = useRef<HTMLInputElement>(null);
  const onPickRef = useRef(onPick);
  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);

  // The native picker fires "input" while dragging and "change" when its dialog closes:
  // preview in the hex box while dragging, apply once on close.
  useEffect(() => {
    const el = nativeRef.current;
    if (!el) {
      return;
    }
    const onChange = (): void => onPickRef.current(el.value.toUpperCase());
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, []);
  const [pos, setPos] = useState({ left: x, top: y });
  const [hex, setHex] = useState(value ?? '');

  // Keep the popup inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
    });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const applyHex = (raw: string): void => {
    const v = raw.trim().startsWith('#') ? raw.trim() : `#${raw.trim()}`;
    if (HEX.test(v)) {
      onPick(v.toUpperCase());
    }
  };

  return (
    <div ref={ref} className="color-picker" style={{ left: pos.left, top: pos.top }} role="dialog" aria-label={title}>
      <div className="color-picker-title">{title}</div>
      {note && <div className="color-picker-note">{note}</div>}
      <div className="color-swatches">
        {PRESET_COLORS.map((c) => (
          <button
            key={c.hex}
            className={`swatch${value?.toUpperCase() === c.hex ? ' selected' : ''}`}
            style={{ background: c.hex }}
            title={c.name}
            aria-label={c.name}
            onClick={() => onPick(c.hex)}
          />
        ))}
      </div>
      <div className="color-custom">
        <input
          ref={nativeRef}
          type="color"
          value={HEX.test(hex) ? hex : '#3B82F6'}
          title="Pick any color (applies when the picker closes)"
          onChange={(e) => setHex(e.target.value.toUpperCase())}
        />
        <input
          className="color-hex"
          placeholder="#RRGGBB"
          value={hex}
          maxLength={7}
          spellCheck={false}
          onChange={(e) => setHex(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              applyHex(hex);
            } else if (e.key === 'Escape') {
              onClose();
            }
          }}
        />
        <button className="color-apply" disabled={!HEX.test(hex.startsWith('#') ? hex : `#${hex}`)} onClick={() => applyHex(hex)}>
          Apply
        </button>
      </div>
      <button className="color-clear" disabled={clearDisabled} onClick={() => onPick(undefined)}>
        {clearSwatch && <span className="clear-swatch" style={{ background: clearSwatch }} />}
        {clearLabel}
      </button>
    </div>
  );
}
