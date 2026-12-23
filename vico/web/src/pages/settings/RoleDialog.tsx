// 1. React
import { useState } from 'react';

// 2. 第三方
import { useTranslation } from 'react-i18next';

// 3. 权限契约
import { MAIN_MENU_PERMISSIONS, SETTINGS_PERMISSIONS } from '@/lib/permissions';

// 4. UI 组件
import {
  DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';

import type { RoleEntry } from './types';

/** 主菜单权限 → sidebar 文案 key */
const MAIN_LABEL_KEY: Record<string, string> = {
  dashboard: 'dashboard',
  apps: 'apps',
  tasks: 'tasks',
  agents: 'agents',
  chat: 'chat',
};

/** 设置子菜单权限 → settings 文案 key */
const SETTINGS_LABEL_KEY: Record<string, string> = {
  'settings.general': 'general.tab',
  'settings.models': 'llm.tab',
  'settings.threads': 'threads.tab',
  'settings.skills': 'skills.tab',
  'settings.mcp': 'mcp.tab',
  'settings.knowledge': 'knowledge.tab',
};

interface RoleDialogProps {
  /** 编辑时传入角色；不传为新建 */
  role?: RoleEntry;
  isPending: boolean;
  onClose: () => void;
  onSubmit: (data: { name: string; description: string; permissions: string[] }) => void;
}

/** 角色新建 / 编辑弹窗：角色名、描述、分组勾选菜单权限 */
export default function RoleDialog({ role, isPending, onClose, onSubmit }: RoleDialogProps) {
  const { t: tSidebar } = useTranslation('sidebar');
  const { t: tSettings } = useTranslation('settings');
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [permissions, setPermissions] = useState<string[]>(role?.permissions ?? []);

  const toggle = (value: string, checked: boolean | 'indeterminate') => {
    setPermissions((prev) => checked ? [...prev, value] : prev.filter((p) => p !== value));
  };

  const canSubmit = name.trim().length > 0;

  const mainOptions = MAIN_MENU_PERMISSIONS.map((value) => ({
    value,
    label: tSidebar(MAIN_LABEL_KEY[value]),
  }));
  const settingsOptions = SETTINGS_PERMISSIONS.map((value) => ({
    value,
    label: tSettings(SETTINGS_LABEL_KEY[value]),
  }));

  const renderOption = (value: string, label: string) => (
    <label key={value} className="flex items-center gap-2 text-sm cursor-pointer">
      <Checkbox
        checked={permissions.includes(value)}
        onCheckedChange={(checked) => toggle(value, checked)}
      />
      <span>{label}</span>
    </label>
  );

  const handleSubmit = () => {
    if (!canSubmit) return;
    onSubmit({ name: name.trim(), description: description.trim(), permissions });
  };

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{role ? tSettings('roles.editTitle') : tSettings('roles.addTitle')}</DialogTitle>
        <DialogDescription>{tSettings('roles.dialogDesc')}</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="role-name">{tSettings('roles.name')}</Label>
          <Input
            id="role-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tSettings('roles.namePlaceholder')}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="role-desc">{tSettings('roles.descriptionLabel')}</Label>
          <Input
            id="role-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={tSettings('roles.descriptionPlaceholder')}
          />
        </div>

        <div className="space-y-2">
          <Label>{tSettings('roles.mainMenu')}</Label>
          <div className="grid grid-cols-2 gap-2">
            {mainOptions.map((o) => renderOption(o.value, o.label))}
          </div>
        </div>
        <div className="space-y-2">
          <Label>{tSettings('roles.settingsMenu')}</Label>
          <div className="space-y-2">
            {settingsOptions.map((o) => renderOption(o.value, o.label))}
          </div>
        </div>
      </div>
      <DialogFooter showCloseButton>
        <Button variant="outline" onClick={onClose} disabled={isPending}>
          {tSettings('common:cancel')}
        </Button>
        <Button onClick={handleSubmit} disabled={!canSubmit || isPending}>
          {isPending ? tSettings('common:saving') : tSettings('common:save')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
