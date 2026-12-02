"use client";

import { AntdRegistry } from "@ant-design/nextjs-registry";
import ConfigProvider from "antd/es/config-provider";
import { type ReactNode, useSyncExternalStore } from "react";
import { themeConfig } from "@/lib/theme";

const DARK = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(DARK);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * Ant Design's styles, rendered on the server into the HTML (AntdRegistry) and
 * kept in the `antd` cascade layer so Tailwind utilities can override them.
 *
 * The server renders the light theme; antd-dark.css switches its variables to
 * dark under `prefers-color-scheme: dark` before the first paint. After
 * hydration the client follows the same media query, so components mounted
 * later and the reader switching their system theme both get the right colours.
 */
export function Providers({ children }: { children: ReactNode }) {
  const dark = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DARK).matches,
    () => false,
  );
  return (
    <AntdRegistry layer>
      <ConfigProvider theme={themeConfig(dark ? "dark" : "light")}>{children}</ConfigProvider>
    </AntdRegistry>
  );
}
