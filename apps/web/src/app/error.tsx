"use client";

import Button from "antd/es/button";
import Result from "antd/es/result";
import Link from "next/link";

/** Shown when a page throws while rendering. The error itself is not displayed; it may hold server details. */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert">
      <Result
        status="error"
        title={<h1 className="m-0 text-2xl font-semibold">Something went wrong</h1>}
        subTitle="The page could not be loaded. The API may be restarting; try again in a moment."
        extra={
          <div className="flex flex-wrap items-center justify-center gap-4">
            <Button type="primary" onClick={reset}>
              Try again
            </Button>
            <Link href="/">Go to the dashboard</Link>
          </div>
        }
      />
    </div>
  );
}
