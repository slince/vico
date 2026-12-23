// 1. React
import { useState } from 'react';

// 2. 第三方
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Pencil } from 'lucide-react';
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
import AddUserDialog from './AddUserDialog';
import EditMemberDialog from './EditMemberDialog';
import type { MemberEntry, RoleEntry } from './types';

/**
 * 成员列表：新增成员、编辑成员（姓名/邮箱/密码/角色）、删除成员。
 * 仅管理员进入本页；用户名不可在编辑中修改。
 */
export default function MemberList() {
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();

  const [addOpen, setAddOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<MemberEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MemberEntry | null>(null);

  const { data: members, isLoading, isError } = useQuery<MemberEntry[]>({
    queryKey: ['users'],
    queryFn: () => api('/users'),
  });

  // 角色清单供编辑弹窗勾选
  const { data: roles } = useQuery<RoleEntry[]>({
    queryKey: ['roles'],
    queryFn: () => api('/roles'),
  });

  const addMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api('/users', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setAddOpen(false);
    },
    onError: (err) => toast.error(err.message),
  });

  const editMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['roles'] });
      setEditingMember(null);
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api(`/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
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

  const list = members ?? [];

  /** 成员展示名：优先显示名，其次用户名 / 姓名 */
  const displayOf = (m: MemberEntry) => m.displayUsername || m.username || m.name;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold">{t('users.memberTitle')}</h3>
          <p className="text-sm text-muted-foreground mt-1">{t('users.memberDescription')}</p>
        </div>
        <Dialog open={addOpen} onOpenChange={setAddOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="size-4" />
              {t('users.addUser')}
            </Button>
          </DialogTrigger>
          <AddUserDialog
            onSubmit={(data) => addMutation.mutate(data)}
            isPending={addMutation.isPending}
          />
        </Dialog>
      </div>

      {list.length === 0 ? (
        <Empty>
          <EmptyTitle>{t('users.emptyTitle')}</EmptyTitle>
          <EmptyDescription>{t('users.emptyDescription')}</EmptyDescription>
        </Empty>
      ) : (
        <div className="space-y-3">
          {list.map((m) => {
            const isAdmin = m.role === 'admin';
            return (
              <Card key={m.id}>
                <CardContent className="py-0">
                  <div className="flex items-center justify-between py-4">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{displayOf(m)}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {m.username}{m.email ? ` · ${m.email}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {isAdmin ? (
                        <Badge variant="default">{t('users.roleAdmin')}</Badge>
                      ) : (
                        m.roleNames.length > 0
                          ? m.roleNames.map((name) => (
                              <Badge key={name} variant="secondary">{name}</Badge>
                            ))
                          : <Badge variant="secondary">{t('users.roleUser')}</Badge>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => setEditingMember(m)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <AlertDialog
                        open={deleteTarget?.id === m.id}
                        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
                      >
                        <AlertDialogTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => setDeleteTarget(m)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>{t('users.confirmDeleteTitle')}</AlertDialogTitle>
                            <AlertDialogDescription>
                              {t('users.confirmDeleteDesc', { name: displayOf(m) })}
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                              {t('common:cancel')}
                            </Button>
                            <Button
                              variant="destructive"
                              onClick={() => deleteMutation.mutate(m.id)}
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
            );
          })}
        </div>
      )}

      <Dialog
        open={!!editingMember}
        onOpenChange={(open) => { if (!open) setEditingMember(null); }}
      >
        {editingMember && (
          <EditMemberDialog
            member={editingMember}
            roles={roles ?? []}
            isPending={editMutation.isPending}
            onClose={() => setEditingMember(null)}
            onSubmit={(data) => editMutation.mutate({ id: editingMember.id, data })}
          />
        )}
      </Dialog>
    </div>
  );
}
