import type { CSSProperties } from 'react';
import { resolveIconTheme, type IconGlyph } from './iconThemes';

export type AppIconSize = 'sm' | 'md' | 'lg' | 'xl';

const SIZE_PX: Record<AppIconSize, number> = {
  sm: 28,
  md: 36,
  lg: 56,
  xl: 64,
};

const RADIUS: Record<AppIconSize, number> = {
  sm: 8,
  md: 10,
  lg: 16,
  xl: 18,
};

export interface AppIconProps {
  appId?: string;
  /** Lucide name from AppManifest.icon — used as fallback theme key */
  iconName?: string;
  size?: AppIconSize;
  className?: string;
  /** Custom image URL (mini-app icons) */
  imageUrl?: string;
  rounded?: boolean;
  title?: string;
}

export function AppIcon({
  appId,
  iconName,
  size = 'lg',
  className = '',
  imageUrl,
  rounded = true,
  title,
}: AppIconProps) {
  const theme = resolveIconTheme(appId, iconName);
  const px = SIZE_PX[size];
  const radius = rounded ? RADIUS[size] : 4;
  const glyphPx = Math.round(px * 0.48);

  const style: CSSProperties = {
    width: px,
    height: px,
    borderRadius: radius,
    background: `linear-gradient(145deg, ${theme.from} 0%, ${theme.to} 100%)`,
  };

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden shrink-0 shadow-md ${className}`}
      style={style}
      title={title}
      aria-hidden={title ? undefined : true}
    >
      {/* Soft top sheen — presence without glow clutter */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(255,255,255,0.18) 0%, transparent 42%)',
        }}
      />
      {imageUrl ? (
        <img
          src={imageUrl}
          alt=""
          className="relative z-[1] w-full h-full object-contain"
          onError={(e) => {
            e.currentTarget.style.display = 'none';
            const fallback = e.currentTarget.nextElementSibling as HTMLElement | null;
            if (fallback) fallback.style.display = 'block';
          }}
        />
      ) : null}
      <svg
        width={glyphPx}
        height={glyphPx}
        viewBox="0 0 24 24"
        fill="none"
        className="relative z-[1] text-white drop-shadow-sm"
        style={imageUrl ? { display: 'none' } : undefined}
        aria-hidden
      >
        <IconGlyphPath glyph={theme.glyph} />
      </svg>
    </div>
  );
}

function IconGlyphPath({ glyph }: { glyph: IconGlyph }) {
  const stroke = 'currentColor';
  const common = {
    stroke,
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };

  switch (glyph) {
    case 'folder':
      return (
        <>
          <path d="M3 8.5V18a1.5 1.5 0 001.5 1.5h15A1.5 1.5 0 0021 18V10a1.5 1.5 0 00-1.5-1.5H11L9 6H4.5A1.5 1.5 0 003 7.5v1z" fill="currentColor" opacity="0.9" />
        </>
      );
    case 'terminal':
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" {...common} />
          <path d="M7 9l3 3-3 3M12 15h5" {...common} />
        </>
      );
    case 'globe':
      return (
        <>
          <circle cx="12" cy="12" r="8" {...common} />
          <path d="M4 12h16M12 4c2.5 2.8 2.5 13.2 0 16M12 4c-2.5 2.8-2.5 13.2 0 16" {...common} />
        </>
      );
    case 'chat':
      return (
        <>
          <path d="M5 6.5A2.5 2.5 0 017.5 4h9A2.5 2.5 0 0119 6.5v6A2.5 2.5 0 0116.5 15H11l-4 4v-4H7.5A2.5 2.5 0 015 12.5v-6z" {...common} />
        </>
      );
    case 'brain':
      return (
        <>
          <path d="M9 4.5c-2 0-3.5 1.6-3.5 3.5 0 .6.1 1.1.4 1.6A3 3 0 004 12c0 1.7 1.3 3 3 3h.5M15 4.5c2 0 3.5 1.6 3.5 3.5 0 .6-.1 1.1-.4 1.6A3 3 0 0120 12c0 1.7-1.3 3-3 3h-.5" {...common} />
          <path d="M9 15.5v2M15 15.5v2M12 7v10.5M9 10h6" {...common} />
          <circle cx="12" cy="5" r="1.2" fill="currentColor" />
        </>
      );
    case 'code':
      return (
        <>
          <path d="M8 8L4 12l4 4M16 8l4 4-4 4M13 6l-2 12" {...common} />
        </>
      );
    case 'file':
      return (
        <>
          <path d="M7 3.5h7l4 4V20a1 1 0 01-1 1H7a1 1 0 01-1-1V4.5a1 1 0 011-1z" {...common} />
          <path d="M14 3.5V8h4M9 12h6M9 15h4" {...common} />
        </>
      );
    case 'table':
      return (
        <>
          <rect x="4" y="5" width="16" height="14" rx="1.5" {...common} />
          <path d="M4 9h16M4 14h16M10 9v10" {...common} />
        </>
      );
    case 'mail':
      return (
        <>
          <rect x="3.5" y="6" width="17" height="12" rx="1.5" {...common} />
          <path d="M4 7l8 6 8-6" {...common} />
        </>
      );
    case 'calendar':
      return (
        <>
          <rect x="4" y="5" width="16" height="15" rx="2" {...common} />
          <path d="M4 10h16M9 3v4M15 3v4M8 14h2M12 14h2M16 14h.01" {...common} />
        </>
      );
    case 'settings':
      return (
        <>
          <circle cx="12" cy="12" r="3" {...common} />
          <path d="M12 3.5v2.2M12 18.3V20.5M4.9 6.5l1.6 1.6M17.5 16l1.6 1.5M3.5 12h2.2M18.3 12H20.5M4.9 17.5l1.6-1.5M17.5 8l1.6-1.5" {...common} />
        </>
      );
    case 'puzzle':
      return (
        <>
          <path d="M8 4h3a2 2 0 012 2v1h2a2 2 0 110 4h-2v2a2 2 0 11-4 0v-2H7a2 2 0 110-4h2V6a2 2 0 012-2z" {...common} transform="translate(1 2)" />
        </>
      );
    case 'bot':
      return (
        <>
          <rect x="6" y="8" width="12" height="10" rx="2" {...common} />
          <path d="M12 4v4M9 12h.01M15 12h.01M9 16h6M5 12H3.5M20.5 12H19" {...common} />
        </>
      );
    case 'image':
      return (
        <>
          <rect x="3.5" y="5" width="17" height="14" rx="2" {...common} />
          <circle cx="9" cy="10" r="1.5" fill="currentColor" />
          <path d="M3.5 16l5-4 3 2.5 3.5-3 5.5 4.5" {...common} />
        </>
      );
    case 'office':
      return (
        <>
          <path d="M6 4h9l4 4v12H6V4z" {...common} />
          <path d="M15 4v4h4M8 12h8M8 15h5" {...common} />
        </>
      );
    case 'play':
      return (
        <>
          <circle cx="12" cy="12" r="8" {...common} />
          <path d="M10 8.5v7l6-3.5-6-3.5z" fill="currentColor" />
        </>
      );
    case 'card':
      return (
        <>
          <rect x="3" y="6" width="18" height="12" rx="2" {...common} />
          <path d="M3 10h18M7 14h4" {...common} />
        </>
      );
    case 'shield':
      return (
        <>
          <path d="M12 3l8 3v5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6l8-3z" {...common} />
          <path d="M9 12l2 2 4-4" {...common} />
        </>
      );
    case 'canvas':
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="2" {...common} />
          <path d="M8 14l2.5-3 2 2L16 9" {...common} />
        </>
      );
    case 'diff':
      return (
        <>
          <path d="M8 6v12M16 6v12M5 9h6M13 15h6" {...common} />
          <circle cx="8" cy="6" r="1.5" fill="currentColor" />
          <circle cx="16" cy="18" r="1.5" fill="currentColor" />
        </>
      );
    case 'activity':
      return (
        <>
          <path d="M3 12h4l2-6 4 12 2-6h6" {...common} />
        </>
      );
    case 'server':
      return (
        <>
          <rect x="4" y="4" width="16" height="5" rx="1" {...common} />
          <rect x="4" y="10.5" width="16" height="5" rx="1" {...common} />
          <rect x="4" y="17" width="16" height="3" rx="1" {...common} />
          <circle cx="7" cy="6.5" r="0.8" fill="currentColor" />
          <circle cx="7" cy="13" r="0.8" fill="currentColor" />
        </>
      );
    case 'users':
      return (
        <>
          <circle cx="9" cy="9" r="3" {...common} />
          <path d="M3.5 18c0-2.5 2.2-4.5 5.5-4.5s5.5 2 5.5 4.5" {...common} />
          <circle cx="16.5" cy="9.5" r="2.2" {...common} />
          <path d="M15 13.5c2 .3 3.5 1.6 3.5 3.5" {...common} />
        </>
      );
    case 'note':
      return (
        <>
          <path d="M7 3h8l3 3v14H7V3z" {...common} />
          <path d="M15 3v3h3M9 11h6M9 14h4" {...common} />
        </>
      );
    case 'timer':
      return (
        <>
          <circle cx="12" cy="13" r="7" {...common} />
          <path d="M12 13V9M10 3.5h4" {...common} />
        </>
      );
    case 'bookmark':
      return (
        <>
          <path d="M7 4h10v16l-5-3.5L7 20V4z" {...common} />
        </>
      );
    case 'clipboard':
      return (
        <>
          <rect x="6" y="5" width="12" height="15" rx="1.5" {...common} />
          <path d="M9 5V3.5h6V5M9 11h6M9 14h4" {...common} />
        </>
      );
    case 'target':
      return (
        <>
          <circle cx="12" cy="12" r="8" {...common} />
          <circle cx="12" cy="12" r="4.5" {...common} />
          <circle cx="12" cy="12" r="1.5" fill="currentColor" />
        </>
      );
    case 'key':
      return (
        <>
          <circle cx="8" cy="12" r="3.5" {...common} />
          <path d="M11.5 12H20v2.5M17 12v2.5" {...common} />
        </>
      );
    case 'convert':
      return (
        <>
          <path d="M4 8h12M13 5l3 3-3 3M20 16H8M11 13l-3 3 3 3" {...common} />
        </>
      );
    case 'calculator':
      return (
        <>
          <rect x="5" y="3" width="14" height="18" rx="2" {...common} />
          <path d="M8 7h8M8 12h2M12 12h2M16 12h.01M8 16h2M12 16h2M16 16h.01" {...common} />
        </>
      );
    case 'palette':
      return (
        <>
          <path d="M12 3a9 9 0 00-1 17.9c.7.1 1.2-.5 1.2-1.2 0-.6.2-1 .6-1.3.4-.3.9-.4 1.4-.3A5 5 0 0012 3z" {...common} />
          <circle cx="8.5" cy="9" r="1" fill="currentColor" />
          <circle cx="12" cy="7.5" r="1" fill="currentColor" />
          <circle cx="15.5" cy="9.5" r="1" fill="currentColor" />
        </>
      );
    case 'dice':
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3" {...common} />
          <circle cx="9" cy="9" r="1.2" fill="currentColor" />
          <circle cx="15" cy="9" r="1.2" fill="currentColor" />
          <circle cx="12" cy="12" r="1.2" fill="currentColor" />
          <circle cx="9" cy="15" r="1.2" fill="currentColor" />
          <circle cx="15" cy="15" r="1.2" fill="currentColor" />
        </>
      );
    case 'book':
      return (
        <>
          <path d="M5 5.5A2.5 2.5 0 017.5 3H19v16H7.5A2.5 2.5 0 005 16.5v-11z" {...common} />
          <path d="M5 16.5A2.5 2.5 0 017.5 19H19" {...common} />
        </>
      );
    case 'userCheck':
      return (
        <>
          <circle cx="9" cy="8" r="3" {...common} />
          <path d="M3.5 18c0-2.5 2.2-4.5 5.5-4.5 1.2 0 2.3.3 3.2.8M14 14l2 2 4-4" {...common} />
        </>
      );
    case 'planner':
      return (
        <>
          <rect x="4" y="5" width="16" height="15" rx="2" {...common} />
          <path d="M4 10h16M9 3v4M15 3v4M8 14h3M13 14h3M8 17h8" {...common} />
        </>
      );
    case 'history':
      return (
        <>
          <path d="M4 12a8 8 0 101.5-4.7" {...common} />
          <path d="M4 5v4h4M12 8v4l3 2" {...common} />
        </>
      );
    case 'reading':
      return (
        <>
          <path d="M4 6h7v13H5.5A1.5 1.5 0 014 17.5V6zM20 6h-7v13h5.5A1.5 1.5 0 0020 17.5V6z" {...common} />
          <path d="M11 6v13M13 6v13" {...common} />
        </>
      );
    case 'layout':
      return (
        <>
          <rect x="3.5" y="4" width="17" height="16" rx="2" {...common} />
          <path d="M3.5 9h17M10 9v11" {...common} />
        </>
      );
    case 'kanban':
      return (
        <>
          <rect x="3.5" y="4" width="5" height="16" rx="1" {...common} />
          <rect x="9.5" y="4" width="5" height="10" rx="1" {...common} />
          <rect x="15.5" y="4" width="5" height="13" rx="1" {...common} />
        </>
      );
    default:
      return (
        <>
          <rect x="5" y="5" width="14" height="14" rx="3" {...common} />
          <path d="M9 12h6" {...common} />
        </>
      );
  }
}
