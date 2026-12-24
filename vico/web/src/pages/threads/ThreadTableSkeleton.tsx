import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table';

/**
 * 对话列表表格加载骨架屏
 *
 * 与真实表格共用同一套无边框容器与列布局，使数据到达后的视觉跳变最小化。
 * 表头文案用中性的占位骨架条，避免在骨架阶段闪出未翻译的硬编码文案。
 */
export default function ThreadTableSkeleton() {
  // 生成 5 个骨架行占位索引
  const skeletonRows = Array.from({ length: 5 }, (_, i) => i);

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <div className="space-y-2">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-4 w-40" />
      </div>

      {/* 搜索 + 筛选 */}
      <div className="flex gap-3 items-center">
        <Skeleton className="h-9 max-w-sm flex-1 rounded-md" />
        <Skeleton className="h-9 w-44 rounded-md" />
      </div>

      {/* 表格 */}
      <div className="overflow-x-auto rounded-xl bg-muted/25 p-1">
        <Table className="min-w-[980px]">
          <TableHeader className="[&_tr]:border-b [&_tr]:border-border/40">
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 w-[34%] min-w-[280px] pl-3">
                <Skeleton className="h-3 w-10" />
              </TableHead>
              <TableHead className="h-9 w-[220px]">
                <Skeleton className="h-3 w-10" />
              </TableHead>
              <TableHead className="h-9 w-[160px]">
                <Skeleton className="h-3 w-10" />
              </TableHead>
              <TableHead className="h-9 w-20">
                <Skeleton className="ml-auto h-3 w-10" />
              </TableHead>
              <TableHead className="h-9 w-24">
                <Skeleton className="ml-auto h-3 w-10" />
              </TableHead>
              <TableHead className="h-9 w-[168px]">
                <Skeleton className="h-3 w-14" />
              </TableHead>
              <TableHead className="h-9 w-[104px] pr-3">
                <Skeleton className="ml-auto h-3 w-10" />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {skeletonRows.map((idx) => (
              <TableRow key={idx} className="border-b-0!">
                {/* 会话：标题 + 完整 session id 两行 */}
                <TableCell className="py-3 pl-3">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="mt-1.5 h-3 w-56" />
                </TableCell>
                {/* 用户 id */}
                <TableCell className="py-3">
                  <Skeleton className="h-3 w-36" />
                </TableCell>
                <TableCell className="py-3">
                  <Skeleton className="h-4 w-24" />
                </TableCell>
                <TableCell className="py-3">
                  <Skeleton className="ml-auto h-4 w-8" />
                </TableCell>
                <TableCell className="py-3">
                  <Skeleton className="ml-auto h-4 w-16" />
                </TableCell>
                <TableCell className="py-3">
                  <Skeleton className="h-4 w-32" />
                </TableCell>
                <TableCell className="py-3 pr-3">
                  <Skeleton className="ml-auto h-8 w-16 rounded-md" />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
