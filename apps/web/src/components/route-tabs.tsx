"use client";

import Tabs from "antd/es/tabs";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

export interface RouteTab {
  key: string;
  label: string;
  href: string;
  /** Muted text after the label, such as a status. */
  note?: string;
}

/**
 * Tabs whose state is the URL (filters, time windows, versions). Each tab is a
 * real link carrying aria-current="page" when selected, so it works without
 * JavaScript and opens in a new tab; arrow keys move between tabs and Enter
 * follows the focused one. The selected tab's panel holds `children`.
 */
export function RouteTabs({ id, label, tabs, activeKey, scroll = true, children }: { id: string; label: string; tabs: RouteTab[]; activeKey: string; scroll?: boolean; children?: ReactNode }) {
  const router = useRouter();
  return (
    <nav aria-label={label}>
      <Tabs
        id={id}
        activeKey={activeKey}
        onTabClick={(key, event) => {
          // Mouse clicks land on the link, which navigates by itself; keyboard activation lands on the tab.
          if ((event.target as Element).closest("a")) return;
          const tab = tabs.find((t) => t.key === key);
          if (tab && key !== activeKey) router.push(tab.href, { scroll });
        }}
        items={tabs.map((tab) => ({
          key: tab.key,
          label: (
            <Link href={tab.href} scroll={scroll} tabIndex={-1} aria-current={tab.key === activeKey ? "page" : undefined} className="text-inherit no-underline">
              {tab.label}
              {tab.note && <span className="ml-1.5 text-xs text-muted">{tab.note}</span>}
            </Link>
          ),
          children: tab.key === activeKey ? children : null,
        }))}
      />
    </nav>
  );
}
