// 1. React
import { useState } from 'react';

// 2. 第三方
import { useTranslation } from 'react-i18next';

// 4. UI 组件
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';

// 5. 页面子组件
import MemberList from './MemberList';
import RoleList from './RoleList';

/**
 * 用户管理 section：成员 / 角色两个 Tab。
 * 成员 Tab 管理账号与角色分配；角色 Tab 配置自定义角色的菜单权限。
 * 仅内置管理员可进入本页。
 */
export default function UserManagement() {
  const { t } = useTranslation('settings');
  const [tab, setTab] = useState('members');

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold">{t('users.title')}</h3>
        <p className="text-sm text-muted-foreground mt-1">{t('users.description')}</p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="members">{t('users.tabMembers')}</TabsTrigger>
          <TabsTrigger value="roles">{t('users.tabRoles')}</TabsTrigger>
        </TabsList>
        <TabsContent value="members">
          <MemberList />
        </TabsContent>
        <TabsContent value="roles">
          <RoleList />
        </TabsContent>
      </Tabs>
    </div>
  );
}
