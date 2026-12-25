import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { desktopBridge, hasBrowserAccessApi, type DesktopBrowserAccess } from '@/lib/desktop-shell';

/**
 * 浏览器访问（仅桌面壳渲染）。
 *
 * 桌面窗口本身就跑在 http://127.0.0.1:<port> 上，所以「本机访问」是常态；
 * 这个开关控制的是监听地址从 127.0.0.1 放宽到 0.0.0.0（局域网可访问）。
 * 改监听地址需要重启 server 子进程，重启后窗口会重新加载，组件重新拉一次状态。
 */
export default function BrowserAccessCard() {
  const { t } = useTranslation('settings');
  const [access, setAccess] = useState<DesktopBrowserAccess | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!hasBrowserAccessApi) return;
    void desktopBridge?.getBrowserAccess?.().then(setAccess).catch(() => setAccess(null));
  }, []);

  if (!hasBrowserAccessApi) return null;

  const handleToggle = async (enabled: boolean) => {
    setBusy(true);
    try {
      await desktopBridge?.setBrowserAccess?.(enabled);
      // 正常路径下窗口已因 restart 重新加载；未重载时兜底刷新一次
      const next = await desktopBridge?.getBrowserAccess?.();
      if (next) setAccess(next);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = (url: string) => {
    void navigator.clipboard?.writeText(url).then(
      () => toast.success(t('general.browserAccessCopied')),
      () => toast.error(t('general.browserAccessCopyFailed')),
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('general.browserAccess')}</CardTitle>
        <CardDescription>{t('general.browserAccessDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-medium">{t('general.browserAccessEnable')}</div>
            <div className="text-xs text-muted-foreground">
              {t('general.browserAccessPort', { port: access?.preferredPort ?? 3001 })}
            </div>
          </div>
          <Switch checked={access?.enabled ?? false} disabled={busy} onCheckedChange={handleToggle} />
        </div>

        {access && access.urls.length > 0 && (
          <>
            <Separator />
            <div className="space-y-2">
              {access.urls.map((url, index) => (
                <div key={url} className="flex items-center gap-2">
                  <span className="w-20 shrink-0 text-xs text-muted-foreground">
                    {index === 0 ? t('general.browserAccessLocal') : t('general.browserAccessLan')}
                  </span>
                  <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs">
                    {url}
                  </code>
                  <Button variant="ghost" size="sm" onClick={() => handleCopy(url)}>
                    {t('general.browserAccessCopy')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void desktopBridge?.openExternal?.(url)}
                  >
                    {t('general.browserAccessOpen')}
                  </Button>
                </div>
              ))}
            </div>
            {access.enabled && (
              <p className="text-xs text-muted-foreground">{t('general.browserAccessNotice')}</p>
            )}
          </>
        )}

        {busy && (
          <p className="text-xs text-muted-foreground">{t('general.browserAccessRestarting')}</p>
        )}
      </CardContent>
    </Card>
  );
}
