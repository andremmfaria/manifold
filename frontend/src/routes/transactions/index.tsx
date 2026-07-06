import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import type { components } from "@manifold/api";
import { useTransactions } from "../../lib/queries.js";
import { Input } from "../../components/ui/input.js";
import { cn } from "../../lib/cn.js";

export const Route = createFileRoute("/transactions/")({
  component: TransactionsPage,
});

type TransactionRow = components["schemas"]["Transaction"];

function formatAmount(amount: number, currency: string): string {
  const formatted = new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(Math.abs(amount));
  return `${amount < 0 ? "−" : "+"}${formatted}`;
}

const columns: ColumnDef<TransactionRow>[] = [
  {
    accessorKey: "posted_at",
    header: "Date",
    cell: ({ getValue }) => new Date(getValue<string>()).toLocaleDateString(),
  },
  {
    id: "merchant",
    header: "Description / Merchant",
    cell: ({ row }) => row.original.merchant ?? row.original.description ?? "—",
  },
  {
    accessorKey: "category",
    header: "Category",
    cell: ({ getValue }) => getValue<string>() ?? "—",
  },
  { accessorKey: "currency", header: "Currency" },
  { accessorKey: "status", header: "Status" },
  {
    accessorKey: "amount",
    header: "Amount",
    cell: ({ row }) => (
      <span
        className={cn(
          "font-mono tabular-nums",
          row.original.amount < 0 ? "text-destructive" : "text-primary",
        )}
      >
        {formatAmount(row.original.amount, row.original.currency)}
      </span>
    ),
  },
];

function TransactionsPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "PENDING" | "SETTLED">("");
  const [currency, setCurrency] = useState("");

  const { data, isLoading } = useTransactions({
    q: q || undefined,
    status: status || undefined,
    currency: currency || undefined,
  });

  const rows = useMemo(() => data ?? [], [data]);
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel() });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Transactions</h1>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          placeholder="Search merchant or description…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="max-w-xs"
        />
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
          className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
        >
          <option value="">All statuses</option>
          <option value="PENDING">Pending</option>
          <option value="SETTLED">Settled</option>
        </select>
        <Input
          placeholder="Currency (e.g. GBP)"
          value={currency}
          onChange={(e) => setCurrency(e.target.value.toUpperCase())}
          className="max-w-[10rem]"
        />
      </div>

      {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}

      {!isLoading && rows.length === 0 && (
        <div className="rounded-lg border border-dashed border-border p-12 text-center">
          <h2 className="text-sm font-medium">No transactions in this range</h2>
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id} className="border-b border-border">
                  {headerGroup.headers.map((header) => (
                    <th
                      key={header.id}
                      className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground"
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <tr key={row.id} className="border-b border-border last:border-0 hover:bg-accent">
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-4 py-3">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
