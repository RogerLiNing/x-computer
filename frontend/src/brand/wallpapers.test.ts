import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WALLPAPER_ID,
  WALLPAPERS,
  getWallpaperCss,
  getWallpaperStyle,
  isWallpaperId,
  resolveIconTheme,
  resolveWallpaper,
} from './index';

describe('Signal Ink wallpapers', () => {
  it('lists five curated wallpapers with unique ids', () => {
    expect(WALLPAPERS).toHaveLength(5);
    const ids = WALLPAPERS.map((w) => w.id);
    expect(new Set(ids).size).toBe(5);
    expect(ids).toContain(DEFAULT_WALLPAPER_ID);
  });

  it('resolves known ids and falls back for unknown', () => {
    expect(isWallpaperId('aurora-ink')).toBe(true);
    expect(isWallpaperId('not-a-wallpaper')).toBe(false);
    expect(resolveWallpaper('ember-field').id).toBe('ember-field');
    expect(resolveWallpaper('missing').id).toBe(DEFAULT_WALLPAPER_ID);
    expect(resolveWallpaper(null).id).toBe(DEFAULT_WALLPAPER_ID);
  });

  it('returns non-empty css and size extras for patterned papers', () => {
    expect(getWallpaperCss('signal-dusk').length).toBeGreaterThan(20);
    expect(getWallpaperStyle('grid-atelier').backgroundSize).toBeTruthy();
    expect(getWallpaperStyle('void-mesh').backgroundSize).toBeTruthy();
    expect(getWallpaperStyle('signal-dusk').backgroundSize).toBeUndefined();
  });
});

describe('Signal Ink icon themes', () => {
  it('maps core apps to distinct glyphs', () => {
    expect(resolveIconTheme('chat').glyph).toBe('chat');
    expect(resolveIconTheme('x').glyph).toBe('brain');
    expect(resolveIconTheme('terminal').glyph).toBe('terminal');
    expect(resolveIconTheme(undefined, 'GitCompare').glyph).toBe('diff');
    expect(resolveIconTheme('unknown-app', 'UnknownLucide').glyph).toBe('generic');
  });

  it('gives AI and shell different accent colors', () => {
    const chat = resolveIconTheme('chat');
    const files = resolveIconTheme('file-manager');
    expect(chat.from).not.toBe(files.from);
  });
});
