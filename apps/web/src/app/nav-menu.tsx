"use client";

import Menu from "antd/es/menu";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/", label: "Dashboard" },
  { href: "/tasks", label: "Tasks" },
  { href: "/repositories", label: "Repositories" },
  { href: "/usage", label: "Usage" },
] as const;

/** A section is current for its own page and everything under it. */
function isCurrent(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** The top-bar sections; the link to the current section carries aria-current="page". */
export function NavMenu() {
  const pathname = usePathname();
  const selected = ITEMS.filter((item) => isCurrent(item.href, pathname)).map((item) => item.href);
  return (
    <nav aria-label="Main" className="min-w-0 flex-1 overflow-hidden">
      <Menu
        mode="horizontal"
        selectedKeys={selected}
        className="border-b-0 bg-transparent"
        items={ITEMS.map((item) => ({
          key: item.href,
          label: (
            <Link href={item.href} aria-current={isCurrent(item.href, pathname) ? "page" : undefined}>
              {item.label}
            </Link>
          ),
        }))}
      />
    </nav>
  );
}
