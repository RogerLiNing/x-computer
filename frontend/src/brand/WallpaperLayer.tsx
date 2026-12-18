import { useConfigStore } from '@/store/configStore';
import { getWallpaperStyle } from './wallpapers';

/** Full-bleed desktop / auth wallpaper driven by configStore.wallpaperId */
export function WallpaperLayer({ className = '' }: { className?: string }) {
  const wallpaperId = useConfigStore((s) => s.wallpaperId);
  return (
    <div
      className={`absolute inset-0 pointer-events-none ${className}`}
      style={getWallpaperStyle(wallpaperId)}
      aria-hidden
    />
  );
}
