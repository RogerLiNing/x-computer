import { useDesktopStore } from '@/store/desktopStore';
import { AppWindowFrame } from './AppWindowFrame';

export function WindowManager() {
  const windows = useDesktopStore((s) => s.windows);

  return (
    <>
      {windows.map((win) => (
        <div key={win.id} className={win.isMinimized ? 'hidden' : 'contents'}>
          <AppWindowFrame window={win} />
        </div>
      ))}
    </>
  );
}
