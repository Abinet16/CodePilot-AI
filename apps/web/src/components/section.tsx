import Card from "antd/es/card";
import type { ReactNode } from "react";

/** A titled card that is also a named region, so assistive technology and tests can find it by its heading. */
export function Section({ title, extra, id, children }: { title: string; extra?: ReactNode; id?: string; children: ReactNode }) {
  return (
    <Card id={id} role="region" aria-label={title} className="mt-6 scroll-mt-4" title={<h2 className="m-0 text-base font-semibold">{title}</h2>} extra={extra}>
      {children}
    </Card>
  );
}
