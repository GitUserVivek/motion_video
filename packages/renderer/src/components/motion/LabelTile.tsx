import React from 'react';
import { fitFontSize } from '@edumotion/shared';
import { FONTS, INK } from '../../utils/design.js';

interface LabelTileProps {
  label: string;
  /** Side of the square the tile fills. */
  size: number;
  /** Font size before fitting; long labels shrink toward `minFontSize`. */
  fontSize?: number;
  minFontSize?: number;
}

/**
 * The tile a diagram item gets when no artwork matched it.
 *
 * It used to fall back to the generic "book" glyph, which read as a stray
 * document emoji next to items like "CO₂" or "C₆H₁₂O₆". The label itself is the
 * honest illustration for those, so it is drawn typographically instead.
 */
export function LabelTile({
  label,
  size,
  fontSize = 34,
  minFontSize = 12,
}: LabelTileProps): React.ReactElement {
  const text = label.trim();
  return (
    <div
      style={{
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 6,
        boxSizing: 'border-box',
        textAlign: 'center',
        color: INK,
        fontFamily: FONTS.display,
        fontWeight: 900,
        letterSpacing: -0.8,
        lineHeight: 0.95,
        textTransform: 'uppercase',
        overflowWrap: 'anywhere',
      }}
    >
      <span style={{ fontSize: fitFontSize(text, size - 12, fontSize, fontSize, minFontSize) }}>
        {text}
      </span>
    </div>
  );
}
