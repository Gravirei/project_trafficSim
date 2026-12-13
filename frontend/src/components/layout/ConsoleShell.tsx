'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import {
  ChevronLeft,
  Cpu,
  FileText,
  GitBranch,
  History,
  LayoutGrid,
  Map as MapIcon,
  MapPin,
  Timer,
  Users,
  BarChart3,
  FlaskConical,
  Inbox,
} from 'lucide-react';
import { LogOut } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useSession } from '@/components/auth/SessionProvider';
import { AgentProvider } from '@/components/agent/AgentContext';
import { AgentOrb } from '@/components/agent/AgentOrb';
import { PreferencesProvider } from '@/components/preferences/PreferencesProvider';
import { SettingsMenu } from './SettingsMenu';

export type ConsoleRole = 'admin' | 'maintainer';

interface NavEntry {
  href: string;
  labelKey: string;
  icon: ReactNode;
  maintainerOnly?: boolean;
}

const ICON = 'h-[15px] w-[15px] shrink-0 opacity-80';

const OPERATIONS: NavEntry[] = [
  { href: '/app', labelKey: 'dashboard', icon: <LayoutGrid className={ICON} /> },
  { href: '/app/inbox', labelKey: 'agentInbox', icon: <Inbox className={ICON} /> },
  { href: '/app/map', labelKey: 'networkMap', icon: <MapIcon className={ICON} /> },
  { href: '/app/timing', labelKey: 'timingPlans', icon: <Timer className={ICON} /> },
  {
    href: '/app/my-junctions',
    labelKey: 'myJunctions',
    icon: <MapPin className={ICON} />,
    maintainerOnly: true,
  },
  { href: '/app/analytics', labelKey: 'analytics', icon: <BarChart3 className={ICON} /> },
  { href: '/app/experiments', labelKey: 'experiments', icon: <FlaskConical className={ICON} /> },
  { href: '/app/history', labelKey: 'history', icon: <History className={ICON} /> },
];

const ADMINISTRATION: NavEntry[] = [
  { href: '/app/admin/maintainers', labelKey: 'maintainers', icon: <Users className={ICON} /> },
  { href: '/app/admin/subsystems', labelKey: 'zones', icon: <GitBranch className={ICON} /> },
  { href: '/app/admin/ai', labelKey: 'aiControl', icon: <Cpu className={ICON} /> },
  { href: '/app/admin/audit', labelKey: 'auditLog', icon: <FileText className={ICON} /> },
];

const COLLAPSE_KEY = 'greenwave-sidebar-collapsed';

/** The network runs on Bangladesh time. Labelled UTC+6 rather than BST, which
 *  also means British Summer Time. */
const NETWORK_TIME_ZONE = 'Asia/Dhaka';
/** The offset label itself reads the same in every language, like the brand. */
const NETWORK_TIME_OFFSET = 'UTC+6';

function NetworkClock() {
  const t = useTranslations('common');
  const format = useFormatter();
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);

  // Rendered empty on the server so the markup does not depend on the clock.
  return (
    <span
      className="mono text-[11px] text-faint"
      title={`${t('networkTime')} · ${NETWORK_TIME_OFFSET} · ${NETWORK_TIME_ZONE}`}
    >
      {now
        ? `${format.dateTime(now, {
            timeZone: NETWORK_TIME_ZONE,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })} ${NETWORK_TIME_OFFSET}`
        : ' '}
    </span>
  );
}

export function ConsoleShell({ role, children }: { role: ConsoleRole; children: ReactNode }) {
  const t = useTranslations('nav');
  const tAuth = useTranslations('auth');
  const { logout, api } = useSession();
  const [needsYou, setNeedsYou] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getInboxCounts()
        .then((counts) => {
          if (!cancelled) setNeedsYou(counts.needsYou);
        })
        .catch(() => {
          // A failed poll must not take the shell down.
        });
    };
    load();
    const timer = setInterval(load, 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api]);
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === 'true');
  }, []);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      window.localStorage.setItem(COLLAPSE_KEY, String(next));
      return next;
    });
  }

  const visible = (entry: NavEntry) => !entry.maintainerOnly || role === 'maintainer';

  const renderEntry = (entry: NavEntry) => {
    const label = t(entry.labelKey);
    const waiting = entry.href === '/app/inbox' ? needsYou : 0;
    // Collapsed, the link is an icon: it says what it is to a screen reader,
    // and the count it would have shown becomes a dot on the icon.
    const described = waiting > 0 ? `${label} · ${t('needsYou', { count: waiting })}` : label;
    return (
      <Link
        key={entry.href}
        href={entry.href}
        data-active={pathname === entry.href}
        aria-label={collapsed ? described : undefined}
        title={collapsed ? described : undefined}
        className="navitem"
      >
        <span className="navicon">
          {entry.icon}
          {collapsed && waiting > 0 && <i className="navdot" aria-hidden="true" />}
        </span>
        <span className="navlabel">{label}</span>
        {!collapsed && waiting > 0 && (
          <span className="mono ml-auto text-[11px] text-fault">{waiting}</span>
        )}
      </Link>
    );
  };

  return (
    <PreferencesProvider>
      <AgentProvider>
        <div className="flex h-screen">
          <aside
            data-collapsed={collapsed ? 'true' : 'false'}
            className={cn(
              'flex shrink-0 flex-col border-r border-hair bg-side transition-[width] duration-150',
              collapsed ? 'w-14' : 'w-58'
            )}
          >
            <div
              className={cn(
                'flex h-13 items-center gap-2.25 border-b border-hair',
                collapsed ? 'justify-center px-0' : 'px-4'
              )}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" className="text-accent">
                <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.2" />
                <circle cx="12" cy="12" r="3.2" fill="currentColor" />
              </svg>
              {!collapsed && (
                <span className="text-[11.5px] font-medium tracking-[0.18em]">GREENWAVE</span>
              )}
            </div>

            <nav
              className={cn(
                'flex-1 space-y-6 overflow-y-auto overflow-x-hidden py-5',
                collapsed ? 'px-2' : 'px-4'
              )}
            >
              <div>
                {!collapsed && <div className="lbl mb-2">{t('operations')}</div>}
                <div className="space-y-0.5">{OPERATIONS.filter(visible).map(renderEntry)}</div>
              </div>

              {role === 'admin' && (
                <div>
                  {!collapsed && <div className="lbl mb-2">{t('administration')}</div>}
                  <div className="space-y-0.5">{ADMINISTRATION.map(renderEntry)}</div>
                </div>
              )}
            </nav>

            <div
              className={cn(
                'flex border-t border-hair py-3',
                // Collapsed, the badge and the gear stack so each stays on the
                // rail's centre line rather than sharing one row.
                collapsed ? 'flex-col items-center gap-2 px-0' : 'items-center gap-2.5 px-4'
              )}
            >
              <span className="grid h-5.5 w-5.5 shrink-0 place-items-center border border-accent text-[9.5px] font-semibold text-accent">
                {role === 'admin' ? tAuth('roleBadgeAdmin') : tAuth('roleBadgeMaintainer')}
              </span>
              {!collapsed && (
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px]">
                    {role === 'admin' ? tAuth('roleAdmin') : tAuth('roleMaintainer')}
                  </div>
                  <NetworkClock />
                </div>
              )}
              <SettingsMenu />
              {!collapsed && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={logout}
                    aria-label={tAuth('signOut')}
                    title={tAuth('signOut')}
                    className="text-faint transition-colors hover:text-fault"
                  >
                    <LogOut className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={toggleCollapsed}
                    aria-label={t('collapseSidebar')}
                    className="text-faint transition-colors hover:text-fg"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>

            {collapsed && (
              <button
                type="button"
                onClick={toggleCollapsed}
                aria-label={t('expandSidebar')}
                className="grid h-9 place-items-center border-t border-hair text-faint transition-colors hover:text-fg"
              >
                <ChevronLeft className="h-4 w-4 rotate-180" />
              </button>
            )}
          </aside>

          <main className="relative min-w-0 flex-1 overflow-hidden">{children}</main>
        </div>
        <AgentOrb />
      </AgentProvider>
    </PreferencesProvider>
  );
}
