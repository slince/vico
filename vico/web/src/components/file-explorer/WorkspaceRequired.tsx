'use client';

import { FolderPlus } from 'lucide-react';
import { useState } from 'react';

import { FolderPickerDialog } from '@/components/file-explorer/FolderPickerDialog';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { useThreadWorkspace } from '@/hooks/use-thread-workspace';

export interface WorkspaceRequiredProps {
  /** 会话 ID */
  threadId: string;
  /** 副标题类说明文案（不同视图可各自定制，说明该视图为什么需要工作区） */
  hint?: string;
}

/**
 * 「未绑定工作区」占位 — 文件树 / 终端在会话未绑定工作区时展示。
 *
 * 会话创建时不再兜底默认工作区，因此没选工作区的会话在右侧面板里既没有目录可浏览、
 * 也没有可用的 shell 工作目录；这里统一给出说明 + 绑定入口（选中目录即调 chdir 落库）。
 */
export function WorkspaceRequired({ threadId, hint }: WorkspaceRequiredProps) {
  const { bind } = useThreadWorkspace(threadId);
  const [open, setOpen] = useState(false);
  const [binding, setBinding] = useState(false);

  return (
    <>
      <Empty className="justify-start border-0 p-8 pt-10">
        <EmptyMedia variant="icon">
          <FolderPlus />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>未绑定工作区</EmptyTitle>
        </EmptyHeader>
        <EmptyDescription>
          {hint ?? '该会话还没有绑定工作区，绑定后才能浏览项目文件。'}
        </EmptyDescription>
        <EmptyContent>
          <Button
            size="sm"
            onClick={() => setOpen(true)}
            disabled={binding}
            className="cursor-pointer"
          >
            选择工作区
          </Button>
        </EmptyContent>
      </Empty>

      {/* 未绑定状态下走全局 browse（threadId 为空），后端会回退到 home 作为起点 */}
      <FolderPickerDialog
        threadId={null}
        open={open}
        onOpenChange={setOpen}
        initialPath={null}
        onSelect={(path) => {
          setBinding(true);
          void bind(path)
            .then(() => setOpen(false))
            .catch(() => {
              // 绑定失败保留弹窗，便于重新选择
            })
            .finally(() => setBinding(false));
        }}
      />
    </>
  );
}
