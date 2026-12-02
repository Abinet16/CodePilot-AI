import type { CurrentUser } from "@codepilot/contracts";
import Layout, { Content, Header } from "antd/es/layout/layout";
import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/button-link";
import { apiGet } from "@/lib/api";
import { THEME_CLASS } from "@/lib/theme";
import "./globals.css";
import { NavMenu } from "./nav-menu";
import { Providers } from "./providers";
import { SignOutButton } from "./sign-out-button";

export const metadata: Metadata = {
  title: { default: "CodePilot AI", template: "%s · CodePilot AI" },
  description: "Repository-aware AI coding agent with controlled execution and human review.",
};

export const viewport: Viewport = { colorScheme: "light dark" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const me = await apiGet<CurrentUser>("/auth/me");

  return (
    <html lang="en">
      {/* The theme class puts antd's token variables on <body>, so Tailwind utilities can use them everywhere. */}
      <body className={THEME_CLASS}>
        <Providers>
          <Layout className="min-h-screen">
          <Header className="flex h-auto items-center gap-4 border-b border-line bg-surface px-4 py-1 leading-normal">
            <Link href="/" className="shrink-0 font-semibold text-fg no-underline">
              CodePilot AI
            </Link>
            {me.ok ? <NavMenu /> : <span className="flex-1" />}
            {me.ok ? (
              <div className="flex shrink-0 items-center gap-3">
                <span className="hidden sm:inline">{me.data.githubLogin}</span>
                <SignOutButton />
              </div>
            ) : (
              <ButtonLink type="primary" href="/api/auth/github/login" external>
                Sign in with GitHub
              </ButtonLink>
            )}
          </Header>
          <Content className="mx-auto w-full max-w-[1040px] px-4 py-8 sm:py-10">{children}</Content>
          </Layout>
        </Providers>
      </body>
    </html>
  );
}
