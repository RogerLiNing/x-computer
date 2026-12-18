import { useId } from 'react';
import { VI } from './tokens';

export interface BrandMarkProps {
  size?: number;
  className?: string;
  /** Show wordmark next to the mark */
  withWordmark?: boolean;
  wordmarkClassName?: string;
}

/** X mark — coral signal on ink squircle */
export function BrandMark({
  size = 28,
  className = '',
  withWordmark = false,
  wordmarkClassName = '',
}: BrandMarkProps) {
  const uid = useId().replace(/:/g, '');
  const radius = Math.round(size * 0.28);
  const gradId = `x-brand-sheen-${uid}`;
  return (
    <div className={`inline-flex items-center gap-2 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        className="shrink-0"
        aria-hidden
      >
        <rect width="32" height="32" rx={radius} fill={VI.colors.bg} />
        <rect
          width="32"
          height="32"
          rx={radius}
          fill={`url(#${gradId})`}
          opacity="0.35"
        />
        <path
          d="M9.2 8.5h3.4l3.4 5.1 3.4-5.1h3.4l-5.1 7.5 5.3 7.5h-3.5l-3.5-5.2-3.5 5.2H9l5.3-7.5-5.1-7.5z"
          fill={VI.colors.highlight}
        />
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="32" y2="32">
            <stop stopColor={VI.colors.accent} stopOpacity="0.9" />
            <stop offset="1" stopColor={VI.colors.bg} stopOpacity="0" />
          </linearGradient>
        </defs>
      </svg>
      {withWordmark ? (
        <span className={`font-semibold tracking-tight text-desktop-text ${wordmarkClassName}`}>
          <span className="text-desktop-highlight">X</span>
          <span className="text-desktop-text/80">-Computer</span>
        </span>
      ) : null}
    </div>
  );
}
