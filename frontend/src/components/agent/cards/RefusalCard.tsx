'use client';

import Link from 'next/link';
import { levelOf } from './levels';

/**
 * The refusal card: something the assistant can never do, and where a person
 * does it instead.
 */

const ROUTES: Record<string, string> = {
  maintainers: '/app/admin/maintainers',
  audit: '/app/admin/audit',
};

export function RefusalCard({
  title,
  explanation,
  tabs,
}: {
  title: string;
  explanation: string;
  tabs: Array<{ label: string; tab: string }>;
}) {
  const level = levelOf(3);
  return (
    <section className="axc-card c3 axc-refuse" role="region" aria-labelledby="axc-refusal-title">
      <div className="axc-ch">
        <span className={`risk ${level.className}`}>{level.label}</span>
        <b id="axc-refusal-title">{title}</b>
      </div>

      <div className="axc-cb">
        <span className="axc-lock" aria-hidden="true">
          ✕
        </span>
        <div>{explanation}</div>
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
