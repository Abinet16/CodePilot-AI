"use client";

import Empty from "antd/es/empty";

/** antd's small empty illustration with a message (a client module, because `Empty.PRESENTED_IMAGE_SIMPLE` is a static). */
export function EmptyState({ description }: { description: string }) {
  return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description} />;
}
