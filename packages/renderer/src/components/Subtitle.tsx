import React from 'react';
import { useCurrentFrame, useVideoConfig } from 'remotion';
import type { SubtitleEntry } from '@edumotion/shared';

export interface SubtitleProps {
  entries: SubtitleEntry[];
  fontSize?: number;
  color?: string;
  backgroundColor?: string;
  bottom?: string;
  padding?: string;
  maxWidth?: string;
}

export function Subtitle({
  entries,
  fontSize = 44,
  color = '#111111',
  backgroundColor = 'rgba(255,253,246,0.94)',
  bottom = '11%',
  padding = '14px 28px',
  maxWidth = '82%',
}: SubtitleProps): React.ReactElement {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const currentMs = (frame / fps) * 1000;

  const activeEntry = entries.find(
    (e) => currentMs >= e.startMs && currentMs <= e.endMs,
  );

  if (!activeEntry?.text) return <></> as React.ReactElement;

  const text = activeEntry.text;
  // Scale font size down for longer phrases so they never overflow
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const scaledSize = wordCount > 10
    ? Math.max(30, fontSize - (wordCount - 10) * 1.5)
    : fontSize;

  return (
    <div
      style={{
        position: 'absolute',
        bottom,
        left: '50%',
        transform: 'translateX(-50%)',
        backgroundColor,
        color,
        fontSize: scaledSize,
        fontFamily: '"Ubuntu Sans", "Noto Sans Devanagari", "DejaVu Sans", sans-serif',
        fontWeight: 700,
        textAlign: 'center',
        padding,
        borderRadius: '10px',
        border: '3px solid #111111',
        boxShadow: '5px 5px 0 #111111',
        maxWidth,
        lineHeight: 1.35,
        userSelect: 'none',
        zIndex: 100,
        wordBreak: 'keep-all',
        overflowWrap: 'break-word',
        // Never let the box fall behind diagrams or slide out of safe area
        pointerEvents: 'none',
      }}
    >
      {text}
    </div>
  );
}
