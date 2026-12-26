import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  desktopBridge,
  hasBrowserAccessApi,
  type DesktopBrowserAccess,
  type DesktopMode,
} from '@/lib/desktop-shell';

/**
 * 局域网访问（仅桌面壳渲染）。
 *
 * 桌面窗口本身就跑在 http://127.0.0.1:<port> 上，本机访问是常态、没有开关的必要；
 * 这个开关控制的是监听地址从 127.0.0.1 放宽到 0.0.0.0，只有开启后才有「别人能用的地址」
 * 可展示——所以地址列表只在开启状态下出现，且只列网卡地址，不列 127.0.0.1。
 *
 * 改监听地址要重启 server 子进程，重启后窗口会重新加载，组件会重新拉一次状态。
 */
export default function BrowserAccessCard() {
  const { t } = useTranslation('settings');
  const [access, setAccess] = useState<DesktopBrowserAccess | null>(null);
  const [mode, setMode] = useState<DesktopMode | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!hasBrowserAccessApi) return;
    void desktopBridge?.getRuntime?.().then((info) => setMode(info.mode ?? 'master'));
    void desktopBridge?.getBrowserAccess?.().then(setAccess).catch(() => setAccess(null));
  }, []);

  if (!hasBrowserAccessApi) return null;
  // 从机模式本机没有服务端，「对局域网开放」无从谈起：界面来自 master，这项由 master 管
  if (mode === 'slave') return null;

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
      () => toast.success(t('general.lanAccessCopied')),
      () => toast.error(t('general.lanAccessCopyFailed')),
    );
  };

  const enabled = access?.enabled ?? false;
  const urls = access?.urls ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('general.lanAccess')}</CardTitle>
        <CardDescription>{t('general.lanAccessDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-medium">{t('general.lanAccessEnable')}</div>
            <div className="text-xs text-muted-foreground">
              {t('general.lanAccessPort', { port: access?.preferredPort ?? 3001 })}
            </div>
          </div>
          <Switch checked={enabled} disabled={busy} onCheckedChange={handleToggle} />
        </div>

        {enabled && urls.length > 0 && (
          <>
            <Separator />
            <div className="space-y-2">
              <div className="text-xs text-muted-foreground">{t('general.lanAccessAddresses')}</div>
              {urls.map((url) => (
                <div key={url} className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs">
                    {url}
                  </code>
                  <Button variant="ghost" size="sm" onClick={() => handleCopy(url)}>
                    {t('general.lanAccessCopy')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void desktopBridge?.openExternal?.(url)}
                  >
                    {t('general.lanAccessOpen')}
                  </Button>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('general.lanAccessNotice')}</p>
          </>
        )}

        {enabled && urls.length === 0 && !busy && (
          <p className="text-xs text-muted-foreground">{t('general.lanAccessNoAddress')}</p>
        )}

        {busy && <p className="text-xs text-muted-foreground">{t('general.lanAccessRestarting')}</p>}
      </CardContent>
    </Card>
  );
}
