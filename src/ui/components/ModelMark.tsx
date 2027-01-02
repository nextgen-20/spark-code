import React from 'react';
import { BRAND_PATHS } from '../brandPaths';
import { brandOf } from '../modelBrand';

/** Company mark for a model. Uses the brand's own colour where we have its mark, otherwise a monogram. */
export default function ModelMark({ model, size = 16 }: { model: string; size?: number }) {
  const brand = brandOf(model);
  const mark = brand.mark ? BRAND_PATHS[brand.mark] : undefined;
  if (mark) {
    return (
      <span className="model-mark" title={brand.label} style={{ width: size, height: size }}>
        <svg viewBox="0 0 24 24" width={size} height={size} role="img" aria-label={brand.label}><path d={mark.path} fill="currentColor" /></svg>
      </span>
    );
  }
  return (
    <span className="model-mark mono" title={brand.label} aria-label={brand.label} style={{ width: size, height: size, fontSize: Math.round(size * 0.6) }}>
      {brand.label.slice(0, 1)}
    </span>
  );
}
