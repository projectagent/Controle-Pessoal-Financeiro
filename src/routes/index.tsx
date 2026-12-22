import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { TransactionForm } from "@/components/TransactionForm";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Novo Lançamento — Controle Financeiro Pessoal" },
      { name: "description", content: "Registre despesas, receitas e transferências entre contas." },
      { property: "og:title", content: "Novo Lançamento — Controle Financeiro Pessoal" },
      { property: "og:description", content: "Registre despesas, receitas e transferências entre contas." },
    ],
  }),
  component: HomeLancamentoPage,
});

function HomeLancamentoPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Novo lançamento</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Cadastre despesas, receitas, parcelamentos ou transferências entre contas.
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to="/extrato">
            Ver extrato <ArrowRight className="size-4" />
          </Link>
        </Button>
      </div>

      <section className="rounded-xl border border-border bg-card p-5 md:p-6">
        <TransactionForm idPrefix="home" submitLabel="Registrar lançamento" />
      </section>
    </div>
  );
}
