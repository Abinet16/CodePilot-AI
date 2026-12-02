import type { ThemeConfig } from "antd";
import theme from "antd/es/theme";

/**
 * The single source of design tokens. Ant Design derives every colour, size,
 * and component token from these seeds, and publishes them as CSS variables
 * (`--ant-*`) on elements with the `THEME_CLASS` class. Tailwind's theme in
 * globals.css maps its colours to those same variables, so utilities and antd
 * components always agree, in light and in dark mode.
 */
export const THEME_CLASS = "cp-theme";

const SHARED_TOKENS = {
  borderRadius: 6,
  fontFamily: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  fontFamilyCode: "ui-monospace, SFMono-Regular, Menlo, monospace",
} as const;

/**
 * Seed colours per mode. antd's algorithms derive the rest; the dark seeds are
 * brighter so derived text colours keep WCAG AA contrast on the dark surfaces,
 * and the light ones are darker than antd's defaults for the same reason.
 */
export const SEED_TOKENS = {
  light: { ...SHARED_TOKENS, colorPrimary: "#4f46e5", colorLink: "#4f46e5", colorSuccess: "#15803d", colorWarning: "#b45309", colorError: "#dc2626", colorInfo: "#4f46e5" },
  dark: { ...SHARED_TOKENS, colorPrimary: "#6366f1", colorLink: "#a5b4fc", colorSuccess: "#22c55e", colorWarning: "#f59e0b", colorError: "#f87171", colorInfo: "#6366f1" },
} as const;

export type ColorMode = "light" | "dark";

export function themeConfig(mode: ColorMode): ThemeConfig {
  return {
    algorithm: mode === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: SEED_TOKENS[mode],
    // Tokens as CSS variables with a stable class (no per-theme hash), so the
    // dark variables in antd-dark.css can override them before any script runs.
    cssVar: { key: THEME_CLASS },
    hashed: false,
  };
}
