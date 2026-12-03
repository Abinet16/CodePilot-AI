"use client";

import Table from "antd/es/table";
import type { ReactNode } from "react";

export interface DataColumn {
  key: string;
  title: string;
  align?: "left" | "right";
}

export interface DataRow {
  key: string | number;
  cells: Record<string, ReactNode>;
}

/**
 * antd's Table for read-only rows whose cells the server page has already
 * rendered. React Server Components may deliver those cells as lazy references,
 * which antd's table mistakes for its `{ children, props }` cell config and
 * renders empty, so each cell is wrapped in a fragment here.
 */
export function DataTable({ columns, rows, size = "middle" }: { columns: DataColumn[]; rows: DataRow[]; size?: "small" | "middle" }) {
  return (
    <Table<DataRow>
      size={size}
      pagination={false}
      scroll={{ x: "max-content" }}
      rowKey="key"
      columns={columns.map((c) => ({ key: c.key, title: c.title, align: c.align, render: (_: unknown, row: DataRow) => <>{row.cells[c.key]}</> }))}
      dataSource={rows}
    />
  );
}
