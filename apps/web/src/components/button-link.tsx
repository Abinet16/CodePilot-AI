"use client";

import type { ButtonProps } from "antd";
import Button from "antd/es/button";
import { useRouter } from "next/navigation";
import type { MouseEvent } from "react";

/**
 * A link styled as an antd button. It is a real `<a href>`, so it works without
 * JavaScript and opens in a new tab; plain clicks on app routes navigate
 * client-side. `external` routes (such as /api/auth) always load the page.
 */
export function ButtonLink({ href, external = false, ...props }: Omit<ButtonProps, "href" | "onClick"> & { href: string; external?: boolean }) {
  const router = useRouter();
  function onClick(event: MouseEvent<HTMLElement>) {
    if (external || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.push(href);
  }
  return <Button {...props} href={href} onClick={onClick} />;
}
