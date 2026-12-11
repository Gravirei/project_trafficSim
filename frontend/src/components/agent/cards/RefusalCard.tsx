'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useServerText } from '@/lib/i18n/serverText';
import type { ApiRefusalItem } from '@/lib/api/types';
import { levelLabel, levelOf } from './levels';

/**
 * The refusal card: the things the assistant can never do, and where a person
 * does them instead. One card lists everything a turn refused.
 *
 * The title and the explanation are message keys with their parameters, so the
 * refusal is written in the reader's language.
 */

const ROUTES: Record<string, string> = {
  maintainers: '/app/admin/maintainers',
  audit: '/app/admin/audit',
};

export function RefusalCard({ items }: { items: ApiRefusalItem[] }) {
  const t = useTranslations('agent');
  const serverText = useServerText();
  const level = levelOf(3);
  const tabs = items
    .flatMap((item) => item.tabs)
    .filter((tab, index, all) => all.findIndex((other) => other.tab === tab.tab) === index);
  const heading = items.length === 1 ? serverText(items[0].title) : t('refusal.cannotDo');

  return (
    <section className="axc-card c3 axc-refuse" role="region" aria-labelledby="axc-refusal-title">
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{levelLabel(t, 3)}</span>
        <b id="axc-refusal-title">{heading}</b>
      </div>

      <div className="axc-cb">
        <span className="axc-lock" aria-hidden="true">
          ✕
        </span>
        <div>
          {items.map((item) => (
            <div key={item.topic}>
              {items.length > 1 && <b>{serverText(item.title)}</b>}
              <div>{serverText(item.explanation)}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="axc-cf">
        {tabs.map((tab) => (
          <Link
            key={tab.tab}
            className="btn ghost"
            href={ROUTES[tab.tab] ?? `/app/admin/ai?tab=${tab.tab}`}
          >
            {tab.label}
          </Link>
        ))}
      </div>
    </section>
  );
}
