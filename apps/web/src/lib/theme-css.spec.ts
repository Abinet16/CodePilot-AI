import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { THEME_CLASS } from "./theme";
import { buildDarkThemeCss } from "./theme-css";

const FILE = join(__dirname, "../app/antd-dark.css");

describe("antd-dark.css", () => {
  const css = buildDarkThemeCss();

  it("only overrides theme variables, behind the dark media query", () => {
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    const selectors = [...css.matchAll(/^ {2}:root ([^{]+)\{/gm)].map((m) => m[1]!);
    expect(selectors.length).toBeGreaterThan(10);
    for (const selector of selectors) expect(selector.startsWith(`.${THEME_CLASS}`)).toBe(true);
    // Dark layout background and text from antd's dark algorithm.
    expect(css).toMatch(new RegExp(`:root \\.${THEME_CLASS}\\{[^}]*--ant-color-bg-layout:#000`));
  });

  it("matches the checked-in file (regenerate with UPDATE_THEME_CSS=1)", () => {
    if (process.env.UPDATE_THEME_CSS === "1") writeFileSync(FILE, css);
    expect(readFileSync(FILE, "utf8")).toBe(css);
  });
});
