import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { ChatProvider } from '@/providers/chat-provider';
import { isMacDesktop } from '@/lib/desktop-shell';

export function Layout() {
  return (
    <ChatProvider>
      <div className="flex h-screen overflow-hidden bg-background">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          {/* macOS 桌面壳：交通灯浮在左上角，顶部留一条拖拽带，与侧边栏 header 的留白对齐 */}
          {isMacDesktop && <div className="app-drag h-[var(--titlebar-height)] shrink-0" />}
          <main className="flex-1 overflow-y-auto p-6">
            <Outlet />
          </main>
        </div>
      </div>
    </ChatProvider>
  );
}
