// 1. React
import { useState } from 'react';

// 2. 第三方
import { useTranslation } from 'react-i18next';

// 4. UI 组件
import {
  DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';

import type { MemberEntry, RoleEntry } from './types';

interface EditMemberDialogProps {
  /** 待编辑成员 */
  member: MemberEntry;
  /** 可选角色清单 */
  roles: RoleEntry[];
  /** 是否提交中 */
  isPending: boolean;
  /** 关闭回调 */
  onClose: () => void;
  /** 提交回调（用户名不可改） */
  onSubmit: (data: { name: string; email: string; password?: string; roleIds: string[] }) => void;
}

/** 编辑成员弹窗：姓名、邮箱、重置密码（留空不重置）、分配角色；用户名只读 */
export default function EditMemberDialog({ member, roles, isPending, onClose, onSubmit }: EditMemberDialogProps) {
  const { t } = useTranslation('settings');
  const [name, setName] = useState(member.name);
  const [email, setEmail] = useState(member.email);
  const [password, setPassword] = useState('');
  const [roleIds, setRoleIds] = useState<string[]>(member.roleIds);

  const toggleRole = (roleId: string, checked: boolean | 'indeterminate') => {
    setRoleIds((prev) => checked ? [...prev, roleId] : prev.filter((id) => id !== roleId));
  };

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const passwordValid = password === '' || password.length >= 8;
  const canSubmit = name.trim().length > 0 && emailValid && passwordValid;

  const handleSubmit = () => {
    if (!canSubmit) return;
    onSubmit({
      name: name.trim(),
      email: email.trim(),
      ...(password ? { password } : {}),
      roleIds,
    });
  };

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t('users.editMemberTitle')}</DialogTitle>
        <DialogDescription>{t('users.editMemberDesc')}</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-2">
          <Label>{t('users.username')}</Label>
          <Input value={member.username ?? ''} disabled />
        </div>
        <div className="space-y-2">
          <Label htmlFor="edit-name">{t('users.name')}</Label>
          <Input
            id="edit-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('users.namePlaceholder')}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="edit-email">{t('users.email')}</Label>
          <Input
            id="edit-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t('users.emailPlaceholder')}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="edit-password">{t('users.password')}</Label>
          <Input
            id="edit-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('users.resetPasswordPlaceholder')}
          />
        </div>
        <div className="space-y-2">
          <Label>{t('users.roles')}</Label>
          {roles.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('users.noRolesAvailable')}</p>
          ) : (
            <div className="space-y-2">
              {roles.map((role) => (
                <label key={role.id} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={roleIds.includes(role.id)}
                    onCheckedChange={(checked) => toggleRole(role.id, checked)}
                  />
                  <span className="font-medium">{role.name}</span>
                  {role.description && (
                    <span className="text-xs text-muted-foreground truncate">{role.description}</span>
                  )}
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
      <DialogFooter showCloseButton>
        <Button variant="outline" onClick={onClose} disabled={isPending}>
          {t('common:cancel')}
        </Button>
        <Button onClick={handleSubmit} disabled={!canSubmit || isPending}>
          {isPending ? t('common:saving') : t('common:save')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
