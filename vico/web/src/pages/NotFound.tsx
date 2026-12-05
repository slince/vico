import {useNavigate} from 'react-router-dom';
import {useTranslation} from 'react-i18next';
import {ArrowLeft, Compass} from 'lucide-react';

import {Button} from '@/components/ui/button';

/** 未匹配路由的落地页 —— 旧链接（如 /agents）直接落到这里 */
export default function NotFound() {
  const {t} = useTranslation();
  const navigate = useNavigate();

  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      <Compass className="size-8 text-muted-foreground/50" />
      <p className="mt-4 text-3xl font-semibold tracking-tight tabular-nums">404</p>
      <p className="mt-2 text-sm text-muted-foreground">{t('notFoundDesc')}</p>
      <Button variant="outline" size="sm" className="mt-5" onClick={() => navigate('/dashboard')}>
        <ArrowLeft className="size-3.5" />
        {t('backHome')}
      </Button>
    </div>
  );
}