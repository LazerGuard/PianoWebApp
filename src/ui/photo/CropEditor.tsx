import { useRef, useState } from 'react';
import type { CropRect } from '../../photo/image';

type Props = {
  src: string;
  initial?: CropRect;
  onApply(crop: CropRect | undefined): void;
  onCancel(): void;
};

/** Drag a rectangle over the photo to keep only the music. Coordinates are fractions of the (EXIF-oriented) image. */
export function CropEditor({ src, initial, onApply, onCancel }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<CropRect | undefined>(initial);
  const start = useRef<{ x: number; y: number } | null>(null);

  const pos = (e: React.PointerEvent) => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1), y: Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1) };
  };

  return (
    <div className="pi-modal" role="dialog" aria-label="Crop page">
      <div className="pi-modal-body">
        <p className="pi-note">Drag over the photo to select just the music. Leave it uncropped to send the whole photo.</p>
        <div
          ref={boxRef}
          className="pi-crop-box"
          onPointerDown={(e) => {
            (e.target as Element).setPointerCapture?.(e.pointerId);
            start.current = pos(e);
            setRect({ ...start.current, w: 0, h: 0 });
          }}
          onPointerMove={(e) => {
            if (!start.current) return;
            const p = pos(e);
            const s = start.current;
            setRect({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
          }}
          onPointerUp={() => {
            start.current = null;
            setRect((r) => (r && r.w > 0.03 && r.h > 0.03 ? r : undefined));
          }}
        >
          <img src={src} alt="Page to crop" draggable={false} />
          {rect && (
            <div
              className="pi-crop-rect"
              style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
            />
          )}
        </div>
        <div className="pi-row pi-row-end">
          <button type="button" className="pi-btn pi-btn-quiet" onClick={() => setRect(undefined)}>
            Clear crop
          </button>
          <button type="button" className="pi-btn pi-btn-quiet" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="pi-btn pi-btn-primary" onClick={() => onApply(rect)}>
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
