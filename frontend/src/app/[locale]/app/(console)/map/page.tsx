'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { NetworkMap } from '@/components/map/NetworkMap';
import type { ApiJunction } from '@/lib/api/types';

export default function NetworkMapPage() {
  const t = useTranslations('map');
  const { api, status } = useSession();
  const [junctions, setJunctions] = useState<ApiJunction[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status !== 'ready') return;
    api
      .getJunctions()
      .then(setJunctions)
      .catch((err) => setError(err instanceof Error ? err.message : 'failed to load junctions'));
  }, [api, status]);

  if (error) {
    return (
      <div className="grid h-full place-items-center px-8">
        <p role="alert" className="text-[13px] text-fault">
          {error}
        </p>
      </div>
    );
  }

  if (!junctions) {
    return (
      <div className="grid h-full place-items-center">
        <p className="text-[13px] text-faint">{t('loading')}</p>
      </div>
    );
  }

  return <NetworkMap junctions={junctions} />;
}
