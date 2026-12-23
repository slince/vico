// 1. React
import { useState } from 'react';

// 2. 第三方
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Pencil, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';

// 3. API
import { api } from '@/api/client';

// 4. UI 组件
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Empty, EmptyTitle, EmptyDescription } from '@/components/ui/empty';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogTrigger, AlertDialogContent,
  AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter,
} from '@/components/ui/alert-dialog';

// 5. 页面子组件
import RoleDialog from './RoleDialog';
import type { RoleEntry } from './types';

/**
 * 角色列表：新建 / 编辑自定义角色，配置菜单权限；已绑定成员的角色禁止删除。
 */
export default function RoleList() {
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();

  const [addOpen, setAddOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoleEntry | null>(null);

  const { data: roles, isLoading, isError } = useQuery<RoleEntry[]>({
    queryKey: ['roles'],
    queryFn: () => api('/roles'),
  });

  const saveMutation = useMutation({
    mutationFn: ({ id, data }: { id?: string; data: Record<string, unknown> }) =>
      id
        ? api(`/roles/${id}`, { method: 'PATCH', body: JSON.stringify(data) })
        : api('/roles', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['roles'] });
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setAddOpen(false);
      setEditingRole(null);
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api(`/roles/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['roles'] });
      setDeleteTarget(null);
    },
    onError: (err) => {
      toast.error(err.message);
      setDeleteTarget(null);
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <Card key={i}>
            <CardContent className="py-6">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-3 w-72 mt-2" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (isError) {
    return <p className="text-sm text-muted-foreground">{t('common:operationFailed')}</p>;
  }

  const list = roles ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">{t('roles.title')}</h3>
          <p className="text-sm text-muted-foreground mt-1">{t('roles.description')}</p>
        </div>
        <Dialog open={addOpen} onOpenChange={setAddOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="size-4" />
              {t('roles.addRole')}
            </Button>
          </DialogTrigger>
          <RoleDialog
            isPending={saveMutation.isPending}
            onClose={() => setAddOpen(false)}
            onSubmit={(data) => saveMutation.mutate({ data })}
          />
        </Dialog>
      </div>

      {list.length === 0 ? (
        <Empty>
          <EmptyTitle>{t('roles.emptyTitle')}</EmptyTitle>
          <EmptyDescription>{t('roles.emptyDescription')}</EmptyDescription>
        </Empty>
      ) : (
        <div className="space-y-3">
          {list.map((role) => (
            <Card key={role.id}>
              <CardContent className="py-0">
                <div className="flex items-center justify-between py-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="font-medium truncate">{role.name}</p>
                      <Badge variant="secondary">
                        {t('roles.permissionCount', { count: role.permissions.length })}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground truncate mt-0.5">
                      {role.description || t('roles.noDescription')}
                    </p>
                    <p className="text-xs text-muted-foreground truncate mt-0.5">
                      {t('roles.boundUsers', { count: role.userCount })}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => setEditingRole(role)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <AlertDialog
                      open={deleteTarget?.id === role.id}
                      onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
                    >
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => setDeleteTarget(role)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t('roles.confirmDeleteTitle')}</AlertDialogTitle>
                          <AlertDialogDescription>
                            {t('roles.confirmDeleteDesc', { name: role.name })}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                            {t('common:cancel')}
                          </Button>
                          <Button
                            variant="destructive"
                            onClick={() => deleteMutation.mutate(role.id)}
                            disabled={deleteMutation.isPending}
                          >
                            {deleteMutation.isPending ? t('common:deleting') : t('common:confirmDelete')}
                          </Button>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog
        open={!!editingRole}
        onOpenChange={(open) => { if (!open) setEditingRole(null); }}
      >
        {editingRole && (
          <RoleDialog
            role={editingRole}
            isPending={saveMutation.isPending}
            onClose={() => setEditingRole(null)}
            onSubmit={(data) => saveMutation.mutate({ id: editingRole.id, data })}
          />
        )}
      </Dialog>
    </div>
  );
}
