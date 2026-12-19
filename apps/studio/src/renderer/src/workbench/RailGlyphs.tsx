interface RailGlyphProps {
  size?: number;
}

/**
 * Cohesive architectural 1.5px geometric SVG icon set for the unified left rail
 * and bottom-right AI composer control. Pixel-snapped on a 24x24 grid.
 */
export function RailProjectsGlyph({ size = 18 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="6.75" height="6.75" rx="1.75" />
      <rect x="13.25" y="4" width="6.75" height="6.75" rx="1.75" />
      <rect x="4" y="13.25" width="6.75" height="6.75" rx="1.75" />
      <rect x="13.25" y="13.25" width="6.75" height="6.75" rx="1.75" />
    </svg>
  );
}

export function RailLayersGlyph({ size = 18 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4.25 3.75 8.75 12 13.25l8.25-4.5L12 4.25Z" />
      <path d="M3.75 12.25 12 16.75l8.25-4.5" />
      <path d="M3.75 15.75 12 20.25l8.25-4.5" />
    </svg>
  );
}

export function RailComponentsGlyph({ size = 18 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 3.75 2.75 2.75L12 9.25 9.25 6.5 12 3.75Z" />
      <path d="m17.5 9.25 2.75 2.75-2.75 2.75L14.75 12l2.75-2.75Z" />
      <path d="m12 14.75 2.75 2.75L12 20.25l-2.75-2.75L12 14.75Z" />
      <path d="m6.5 9.25 2.75 2.75L6.5 14.75 3.75 12 6.5 9.25Z" />
    </svg>
  );
}

export function RailNewGlyph({ size = 18 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="4.5" />
      <path d="M12 8.25v7.5" />
      <path d="M8.25 12h7.5" />
    </svg>
  );
}

export function RailMoonGlyph({ size = 17 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19.25 14.15A7.25 7.25 0 0 1 9.85 4.75a7.25 7.25 0 1 0 9.4 9.4Z" />
    </svg>
  );
}

export function RailSunGlyph({ size = 17 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3.75" />
      <path d="M12 3.5v2M12 18.5v2M5.99 5.99l1.41 1.41M16.6 16.6l1.41 1.41M3.5 12h2M18.5 12h2M5.99 18.01l1.41-1.41M16.6 7.4l1.41-1.41" />
    </svg>
  );
}

export function RailSlidersGlyph({ size = 17 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 7h9" />
      <circle cx="16" cy="7" r="2.25" />
      <path d="M18.25 7h1.25" />
      <path d="M4.5 12h1.25" />
      <circle cx="8" cy="12" r="2.25" />
      <path d="M10.25 12h9.25" />
      <path d="M4.5 17h7" />
      <circle cx="13.75" cy="17" r="2.25" />
      <path d="M16 17h3.5" />
    </svg>
  );
}

export function RailAiGlyph({ size = 16 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.75c.6 4.1 4.15 7.65 8.25 8.25-4.1.6-7.65 4.15-8.25 8.25-.6-4.1-4.15-7.65-8.25-8.25 4.1-.6 7.65-4.15 8.25-8.25Z" />
    </svg>
  );
}

export function RailActivityGlyph({ size = 16 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 12h3.75l2.4-6.25 4.1 12.5 2.6-6.25H20.5" />
    </svg>
  );
}

export function RailMoreGlyph({ size = 16 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5.75" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="18.25" cy="12" r="1.5" />
    </svg>
  );
}

export function RailBlueprintGlyph({ size = 15 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.75" y="4.5" width="16.5" height="15" rx="2.5" />
      <path d="M3.75 10h16.5" />
      <path d="M10 10v9.5" />
      <path d="M13.5 14.5h3.5" />
    </svg>
  );
}

export function RailDecisionsGlyph({ size = 15 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6.5" cy="6.5" r="2.25" />
      <circle cx="6.5" cy="17.5" r="2.25" />
      <circle cx="17.5" cy="12" r="2.25" />
      <path d="M8.75 6.5h2a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 0 2 2.45" />
      <path d="M8.75 17.5h2a2.5 2.5 0 0 0 2.5-2.5V12h2" />
    </svg>
  );
}

export function RailCrossAppGlyph({ size = 15 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="4" width="6.5" height="6.5" rx="1.75" />
      <rect x="14" y="4" width="6.5" height="6.5" rx="1.75" />
      <rect x="8.75" y="13.5" width="6.5" height="6.5" rx="1.75" />
      <path d="M10 7.25h4" />
      <path d="M6.75 10.5v2a3 3 0 0 0 2 2.83" />
      <path d="M17.25 10.5v2a3 3 0 0 1-2 2.83" />
    </svg>
  );
}

export function RailRepoPlusGlyph({ size = 15 }: RailGlyphProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.5 19.5H6.5a2.25 2.25 0 0 1-2.25-2.25V6.75A2.25 2.25 0 0 1 6.5 4.5h11a2.25 2.25 0 0 1 2.25 2.25v5.5" />
      <path d="M4.25 9.25h15.5" />
      <path d="M17.5 14.5v5.5" />
      <path d="M14.75 17.25h5.5" />
    </svg>
  );
}
