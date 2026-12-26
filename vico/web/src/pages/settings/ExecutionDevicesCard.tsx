import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { desktopBridge } from '@/lib/desktop-shell';
import {
  createExecDevice,
  listExecDevices,
  revokeExecDevice,
  type ExecDevice,
  type ExecDeviceCreated,
} from '@/api/exec';

/**
 * 执行环境设备管理。
 *
 * 「设备」是凭证的载体：每台要执行命令的机器装一份 daemon，用这里的 token 出站连上来。
 * 明文 token 只在创建响应里出现一次，所以创建后必须把「怎么用」的命令一并展示出来，
 * 而不是只丢一个字符串让用户猜。
 */
export default function ExecutionDevicesCard() {
  const { t } = useTranslation('settings');
  const [devices, setDevices] = useState<ExecDevice[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<ExecDeviceCreated | null>(null);
  /**
   * daemon 命令里的主机地址。
   * 桌面端（master）自己跑在 127.0.0.1 上，直接拿 location.origin 拼出来的命令
   * 换台机器就没法用；所以开启局域网访问时优先用网卡地址，其它情况保持当前 origin。
   */
  const [baseOrigin, setBaseOrigin] = useState(() => window.location.origin);
  const [loopbackOnly, setLoopbackOnly] = useState(false);

  useEffect(() => {
    const getRuntime = desktopBridge?.getRuntime;
    if (!getRuntime) return;
    void getRuntime()
      .then((info) => {
        // 非 master（或老版本桌面包没有 mode 字段）时保持 location.origin，不做判断
        if (info.mode !== 'master') return;
        setLoopbackOnly(!info.browserAccess.enabled);
        if (info.browserAccess.urls[0]) setBaseOrigin(info.browserAccess.urls[0]);
      })
      .catch(() => {
        // 拿不到运行时信息就按当前 origin 处理，不阻塞创建令牌
      });
  }, []);

  const refresh = useCallback(async () => {
    try {
      setDevices(await listExecDevices());
    } catch (error) {
      toast.error((error as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const device = await createExecDevice(trimmed);
      setCreated(device);
      setName('');
      await refresh();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (device: ExecDevice) => {
    setBusy(true);
    try {
      await revokeExecDevice(device.id);
      // 吊销后 token 立即失效，之前展示的命令也不能再用
      if (created?.id === device.id) setCreated(null);
      await refresh();
      toast.success(t('general.execDevicesRevoked'));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => toast.success(t('general.execDevicesCopied')),
      () => toast.error(t('general.execDevicesCopyFailed')),
    );
  };

  // daemon 的启动命令：token 只此一次，所以这里直接给可复制的完整命令
  const daemonCommand = created
    ? `npx vico-daemon --hub-url ${baseOrigin.replace(/^http/, 'ws')}/api/v1/exec/channel --token ${created.token}`
    : '';

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('general.execDevices')}</CardTitle>
        <CardDescription>{t('general.execDevicesDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-2">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('general.execDevicesNamePlaceholder')}
            className="max-w-60"
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleCreate();
            }}
          />
          <Button onClick={() => void handleCreate()} disabled={busy || !name.trim()}>
            {t('general.execDevicesCreate')}
          </Button>
        </div>

        {created && (
          <div className="bg-muted/50 space-y-2 rounded-md border p-3">
            <div className="text-xs font-medium">{t('general.execDevicesCommandTitle')}</div>
            <div className="flex items-center gap-2">
              <code className="bg-background min-w-0 flex-1 overflow-x-auto rounded border px-2 py-1 font-mono text-xs whitespace-nowrap">
                {daemonCommand}
              </code>
              <Button variant="ghost" size="sm" onClick={() => handleCopy(daemonCommand)}>
                {t('general.execDevicesCopy')}
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">{t('general.execDevicesTokenOnce')}</p>
            {loopbackOnly && (
              <p className="text-xs text-amber-600">{t('general.execDevicesLoopbackHint')}</p>
            )}
          </div>
        )}

        <Separator />

        {devices.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t('general.execDevicesEmpty')}</p>
        ) : (
          <div className="space-y-2">
            {devices.map((device) => {
              const revoked = !!device.revokedAt;
              return (
                <div key={device.id} className="flex items-center justify-between gap-3 text-sm">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium">{device.name}</span>
                    {revoked ? (
                      <Badge variant="outline" className="text-muted-foreground shrink-0">
                        {t('general.execDevicesRevokedBadge')}
                      </Badge>
                    ) : (
                      <Badge
                        variant={device.online ? 'default' : 'secondary'}
                        className="shrink-0"
                      >
                        {device.online
                          ? t('general.execDevicesOnline')
                          : t('general.execDevicesOffline')}
                      </Badge>
                    )}
                  </div>
                  {!revoked && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive shrink-0"
                      disabled={busy}
                      onClick={() => void handleRevoke(device)}
                    >
                      {t('general.execDevicesRevoke')}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
