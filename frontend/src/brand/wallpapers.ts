import type { CSSProperties } from 'react';
import { VI } from './tokens';

export type WallpaperId =
  | 'signal-dusk'
  | 'grid-atelier'
  | 'aurora-ink'
  | 'ember-field'
  | 'void-mesh';

export interface WallpaperDef {
  id: WallpaperId;
  nameZh: string;
  nameEn: string;
  descriptionZh: string;
  descriptionEn: string;
  /** CSS background value for the full-bleed layer */
  css: string;
  /** Thumbnail preview for settings picker */
  preview: string;
}

const ink = VI.colors.bg;
const surface = VI.colors.surface;
const accent = VI.colors.accent;
const highlight = VI.colors.highlight;
const signal = VI.colors.signal;

export const WALLPAPERS: WallpaperDef[] = [
  {
    id: 'signal-dusk',
    nameZh: '信号黄昏',
    nameEn: 'Signal Dusk',
    descriptionZh: '默认：墨色底 + 远方珊瑚信号',
    descriptionEn: 'Default: ink base with a distant coral signal',
    css: [
      `radial-gradient(ellipse 80% 55% at 28% 18%, ${hexAlpha(accent, 0.55)} 0%, transparent 55%)`,
      `radial-gradient(ellipse 70% 45% at 78% 82%, ${hexAlpha(highlight, 0.12)} 0%, transparent 50%)`,
      `radial-gradient(ellipse 50% 40% at 50% 55%, ${hexAlpha(surface, 0.7)} 0%, transparent 65%)`,
      `linear-gradient(145deg, ${ink} 0%, ${surface} 48%, ${ink} 100%)`,
    ].join(', '),
    preview: `linear-gradient(145deg, ${ink}, ${accent} 45%, ${hexAlpha(highlight, 0.35)})`,
  },
  {
    id: 'grid-atelier',
    nameZh: '蓝图工坊',
    nameEn: 'Grid Atelier',
    descriptionZh: '细网格 + 冷静工程感',
    descriptionEn: 'Fine grid with calm engineering tone',
    css: [
      `linear-gradient(${hexAlpha('#ebe8e4', 0.04)} 1px, transparent 1px)`,
      `linear-gradient(90deg, ${hexAlpha('#ebe8e4', 0.04)} 1px, transparent 1px)`,
      `radial-gradient(ellipse at 20% 30%, ${hexAlpha(accent, 0.35)} 0%, transparent 50%)`,
      `linear-gradient(160deg, ${ink} 0%, #0e1828 55%, ${surface} 100%)`,
    ].join(', '),
    preview: `repeating-linear-gradient(0deg, ${hexAlpha('#fff', 0.08)} 0 1px, transparent 1px 12px), linear-gradient(160deg, ${ink}, ${accent})`,
  },
  {
    id: 'aurora-ink',
    nameZh: '墨色极光',
    nameEn: 'Aurora Ink',
    descriptionZh: '青绿信号带掠过深空',
    descriptionEn: 'Teal signal bands across deep ink',
    css: [
      `radial-gradient(ellipse 90% 40% at 60% 0%, ${hexAlpha(signal, 0.22)} 0%, transparent 55%)`,
      `radial-gradient(ellipse 60% 50% at 10% 80%, ${hexAlpha(accent, 0.4)} 0%, transparent 50%)`,
      `linear-gradient(125deg, ${ink} 0%, #0c1a22 40%, ${surface} 100%)`,
    ].join(', '),
    preview: `linear-gradient(125deg, ${ink}, ${signal} 55%, ${accent})`,
  },
  {
    id: 'ember-field',
    nameZh: '余烬平原',
    nameEn: 'Ember Field',
    descriptionZh: '底部暖珊瑚光晕，偏晚间氛围',
    descriptionEn: 'Warm coral glow along the horizon',
    css: [
      `radial-gradient(ellipse 100% 55% at 50% 110%, ${hexAlpha(highlight, 0.28)} 0%, transparent 55%)`,
      `radial-gradient(ellipse 40% 30% at 15% 20%, ${hexAlpha(accent, 0.35)} 0%, transparent 50%)`,
      `linear-gradient(180deg, ${ink} 0%, #101828 60%, #1a1420 100%)`,
    ].join(', '),
    preview: `linear-gradient(180deg, ${ink}, ${hexAlpha(highlight, 0.45)})`,
  },
  {
    id: 'void-mesh',
    nameZh: '虚空织网',
    nameEn: 'Void Mesh',
    descriptionZh: '密集点阵，极简深空',
    descriptionEn: 'Dense dot mesh, minimal deep space',
    css: [
      `radial-gradient(${hexAlpha('#ebe8e4', 0.07)} 0.7px, transparent 0.7px)`,
      `radial-gradient(ellipse at 70% 25%, ${hexAlpha(accent, 0.3)} 0%, transparent 45%)`,
      `linear-gradient(135deg, #080e18 0%, ${ink} 50%, ${surface} 100%)`,
    ].join(', '),
    preview: `radial-gradient(${hexAlpha('#fff', 0.2)} 1px, transparent 1px), linear-gradient(135deg, #080e18, ${accent})`,
  },
];

export const DEFAULT_WALLPAPER_ID: WallpaperId = 'signal-dusk';
export const WALLPAPER_STORAGE_KEY = 'x-computer-wallpaper';

const BY_ID = Object.fromEntries(WALLPAPERS.map((w) => [w.id, w])) as Record<
  WallpaperId,
  WallpaperDef
>;

export function isWallpaperId(value: unknown): value is WallpaperId {
  return typeof value === 'string' && value in BY_ID;
}

export function resolveWallpaper(id?: string | null): WallpaperDef {
  if (isWallpaperId(id)) return BY_ID[id];
  return BY_ID[DEFAULT_WALLPAPER_ID];
}

export function getWallpaperCss(id?: string | null): string {
  return resolveWallpaper(id).css;
}

/** Background-size extras for patterned wallpapers */
export function getWallpaperStyle(id?: string | null): CSSProperties {
  const wallpaper = resolveWallpaper(id);
  const style: CSSProperties = { background: wallpaper.css };
  if (wallpaper.id === 'grid-atelier') {
    style.backgroundSize = '48px 48px, 48px 48px, auto, auto';
  }
  if (wallpaper.id === 'void-mesh') {
    style.backgroundSize = '18px 18px, auto, auto';
  }
  return style;
}

function hexAlpha(hex: string, alpha: number): string {
  const raw = hex.replace('#', '');
  if (raw.length !== 6) return hex;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
