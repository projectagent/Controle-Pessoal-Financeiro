import React, { useEffect, useState } from "react";
import { ArrowRight, CreditCard, Landmark } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ContactPicker } from "@/components/ContactPicker";
import { TransactionAccountPicker } from "@/components/TransactionAccountPicker";
import {
  addTransaction,
  addTransfer,
  CATEGORIAS,
  CONTAS,
  deslocarMes,
  getTransactionAccount,
  hojeLocal,
  mesAtualLocal,
  tipoDaContaTransacao,
  updateTransaction,
  useCards,
  useContasParaLancamento,
  type Transaction,
  type TxType,
} from "@/lib/finance";

export interface TransactionFormProps {
  editingTx?: Transaction | null;
  defaultType?: TxType;
  defaultAccountId?: string | null;
  submitLabel?: string;
  onSuccess?: () => void;
  onCancel?: () => void;
  idPrefix?: string;
  resetOnSuccess?: boolean;
}

export function TransactionForm({
  editingTx = null,
  defaultType = "despesa",
  defaultAccountId = null,
  submitLabel,
  onSuccess,
  onCancel,
  idPrefix = "tx-form",
  resetOnSuccess = true,
}: TransactionFormProps) {
  const isEditing = Boolean(editingTx);
  const { bancarias } = useContasParaLancamento();
  const cards = useCards();

  const [tipo, setTipo] = useState<TxType>(editingTx?.tipo ?? defaultType);
  const [descricao, setDescricao] = useState(editingTx?.descricao ?? "");
  const [valor, setValor] = useState(editingTx ? String(editingTx.valor) : "");
  const [categoria, setCategoria] = useState(editingTx?.categoria || "Outros");
  const [accountId, setAccountId] = useState<string | null>(editingTx?.account_id ?? defaultAccountId);
  const [destinationAccountId, setDestinationAccountId] = useState<string | null>(
    editingTx?.destination_account_id ?? null,
  );
  const [paymentMethod, setPaymentMethod] = useState<string>(
    editingTx?.payment_method ?? editingTx?.conta ?? "Débito",
  );
  const [data, setData] = useState(editingTx?.data ?? hojeLocal());
  const [mesReferencia, setMesReferencia] = useState(
    editingTx?.mesReferencia ?? (editingTx?.data ? editingTx.data.slice(0, 7) : mesAtualLocal()),
  );
  const [userEditedMesRef, setUserEditedMesRef] = useState(Boolean(editingTx?.mesReferencia));
  const [parcelas, setParcelas] = useState("1");
  const [parcelaInicial, setParcelaInicial] = useState("1");
  const [assetValue, setAssetValue] = useState(
    editingTx?.asset_value != null ? String(editingTx.asset_value) : "",
  );
  const [contactId, setContactId] = useState<string | null>(editingTx?.contact_id ?? null);
  const [isRecurring, setIsRecurring] = useState(editingTx?.is_recurring ?? true);
  const [aplicarGrupo, setAplicarGrupo] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isTransfer = tipo === "transferencia";
  const accountType = tipoDaContaTransacao(accountId);
  const isCreditCard = !isTransfer && accountType === "CREDIT_CARD";
  const selectedAcc = accountId ? getTransactionAccount(accountId) : null;
  const selectedCard = isCreditCard
    ? (cards.find((c) => c.id === accountId) ?? null)
    : null;
  const closingDay = selectedAcc?.closing_day ?? selectedCard?.fechamento ?? 5;
  const isLongTerm = !isTransfer && (categoria === "Consórcio" || categoria === "Financiamento");
  const isAssinatura = !isTransfer && categoria === "Assinatura / Fixo";

  // Keep payment method aligned when switching between credit card and bank account
  useEffect(() => {
    if (isTransfer) return;
    if (isCreditCard && paymentMethod !== "Crédito") {
      setPaymentMethod("Crédito");
    } else if (!isCreditCard && accountType === "CHECKING_ACCOUNT" && paymentMethod === "Crédito") {
      setPaymentMethod("Débito");
    }
  }, [accountId, isCreditCard, accountType, isTransfer]);

  // Synchronize mesReferencia with date and credit card closing day
  useEffect(() => {
    if (isTransfer) return;
    if (isCreditCard && data && data.length >= 10) {
      const [y, m, d] = data.split("-").map(Number);
      if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
        const computed = d >= closingDay ? deslocarMes(data.slice(0, 7), 1) : data.slice(0, 7);
        setMesReferencia(computed);
      }
    } else if (!userEditedMesRef && data && data.length >= 7) {
      setMesReferencia(data.slice(0, 7));
    }
  }, [accountId, isCreditCard, closingDay, data, userEditedMesRef, isTransfer]);

  const resetFields = () => {
    setTipo(defaultType);
    setDescricao("");
    setValor("");
    setCategoria("Outros");
    setAccountId(defaultAccountId);
    setDestinationAccountId(null);
    setPaymentMethod("Débito");
    setData(hojeLocal());
    setMesReferencia(mesAtualLocal());
    setUserEditedMesRef(false);
    setParcelas("1");
    setParcelaInicial("1");
    setAssetValue("");
    setContactId(null);
    setIsRecurring(true);
    setAplicarGrupo(false);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const amount = Number(valor);
    if (!(amount > 0) || !Number.isFinite(amount)) {
      toast.error("Informe um valor maior que zero");
      return;
    }

    if (isTransfer) {
      if (!accountId) {
        toast.error("Selecione a conta de origem");
        return;
      }
      if (!destinationAccountId) {
        toast.error("Selecione a conta de destino");
        return;
      }
      if (accountId === destinationAccountId) {
        toast.error("A conta de origem e a conta de destino devem ser diferentes");
        return;
      }

      setSubmitting(true);
      try {
        if (isEditing && editingTx) {
          const ok = await updateTransaction(editingTx.id, {
            tipo: "transferencia",
            valor: amount,
            descricao: descricao.trim() || "Transferência",
            data,
            mesReferencia: data.slice(0, 7),
            account_id: accountId,
            destination_account_id: destinationAccountId,
            payment_method: "Transferência",
            contact_id: null,
          });
          if (!ok) {
            toast.error("Não foi possível atualizar a transferência");
            return;
          }
          toast.success("Transferência atualizada");
        } else {
          const ok = await addTransfer({
            valor: amount,
            data,
            origemId: accountId,
            destinoId: destinationAccountId,
            descricao: descricao.trim() || undefined,
          });
          if (!ok) {
            toast.error("Não foi possível registrar a transferência");
            return;
          }
          toast.success("Transferência registrada");
        }
        if (!isEditing && resetOnSuccess) resetFields();
        onSuccess?.();
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!descricao.trim()) {
      toast.error("Informe uma descrição");
      return;
    }

    const parsedAssetValue = assetValue.trim() ? Number(assetValue) : null;
    const validAssetValue =
      isLongTerm && parsedAssetValue != null && Number.isFinite(parsedAssetValue) && parsedAssetValue > 0
        ? parsedAssetValue
        : null;

    const payload = {
      tipo,
      valor: amount,
      categoria,
      descricao: descricao.trim(),
      data,
      mesReferencia,
      account_id: accountId,
      destination_account_id: null,
      payment_method: isCreditCard ? "Crédito" : paymentMethod,
      contact_id: tipo === "despesa" ? contactId : null,
      ...(isLongTerm ? { asset_value: validAssetValue } : {}),
      ...(isAssinatura ? { is_recurring: isRecurring } : {}),
    };

    setSubmitting(true);
    try {
      if (isEditing && editingTx) {
        const ok = await updateTransaction(
          editingTx.id,
          payload,
          editingTx.installment_group_id ? { applyToGroup: aplicarGrupo } : undefined,
        );
        if (!ok) {
          toast.error("Não foi possível atualizar o lançamento");
          return;
        }
        toast.success(
          editingTx.installment_group_id && aplicarGrupo
            ? "Parcelas do grupo atualizadas"
            : "Lançamento atualizado",
        );
      } else {
        const numParcelas = Math.max(1, Math.min(240, Math.floor(Number(parcelas) || 1)));
        const numParcelaInicial = Math.max(1, Math.min(numParcelas, Math.floor(Number(parcelaInicial) || 1)));
        const ok = await addTransaction(payload, {
          parcelas: numParcelas,
          parcelaInicial: numParcelas > 1 ? numParcelaInicial : 1,
        });
        if (!ok) {
          toast.error("Não foi possível salvar o lançamento");
          return;
        }
        toast.success(
          numParcelas > 1
            ? `Lançamento parcelado cadastrado (${numParcelaInicial}/${numParcelas} até ${numParcelas}/${numParcelas})`
            : "Lançamento cadastrado",
        );
      }
      if (!isEditing && resetOnSuccess) resetFields();
      onSuccess?.();
    } finally {
      setSubmitting(false);
    }
  };

  const tipoId = `${idPrefix}-tipo`;
  const valorId = `${idPrefix}-valor`;
  const descricaoId = `${idPrefix}-descricao`;
  const categoriaId = `${idPrefix}-categoria`;
  const accountIdHtml = `${idPrefix}-account`;
  const destAccountIdHtml = `${idPrefix}-dest-account`;
  const paymentMethodId = `${idPrefix}-payment-method`;
  const dataId = `${idPrefix}-data`;
  const mesRefId = `${idPrefix}-mes-referencia`;
  const parcelasId = `${idPrefix}-parcelas`;
  const parcelaInicialId = `${idPrefix}-parcela-inicial`;
  const assetValueId = `${idPrefix}-asset-value`;
  const recurringId = `${idPrefix}-recurring`;
  const contactIdHtml = `${idPrefix}-contact`;

  const resolvedSubmitLabel =
    submitLabel ??
    (isEditing
      ? isTransfer
        ? "Salvar transferência"
        : "Salvar alterações"
      : isTransfer
        ? "Registrar transferência"
        : "Salvar lançamento");

  const totalParcelasNum = Math.max(1, Math.floor(Number(parcelas) || 1));

  return (
    <form onSubmit={handleSubmit} className="grid gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={tipoId}>Tipo</Label>
          <select
            id={tipoId}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={tipo}
            onChange={(event) => {
              const nextTipo = event.target.value as TxType;
              setTipo(nextTipo);
              if (nextTipo === "transferencia") {
                const currentIsBank = bancarias.some((b) => b.id === accountId);
                if (!currentIsBank) setAccountId(bancarias[0]?.id ?? null);
                setContactId(null);
              }
            }}
          >
            <option value="despesa">Despesa</option>
            <option value="receita">Receita</option>
            <option value="transferencia">Transferência</option>
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor={valorId}>Valor (R$)</Label>
          <Input
            id={valorId}
            type="number"
            min="0.01"
            step="0.01"
            placeholder="0,00"
            value={valor}
            onChange={(event) => setValor(event.target.value)}
          />
        </div>
      </div>

      {isTransfer ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
            <div className="grid gap-2">
              <Label htmlFor={accountIdHtml}>Conta de origem</Label>
              <Select
                value={accountId ?? "__none__"}
                onValueChange={(val) => setAccountId(val === "__none__" ? null : val)}
              >
                <SelectTrigger id={accountIdHtml}>
                  <SelectValue placeholder="Selecione a origem" />
                </SelectTrigger>
                <SelectContent>
                  {bancarias.length === 0 && (
                    <SelectItem value="__none__" disabled>
                      Nenhuma conta bancária cadastrada
                    </SelectItem>
                  )}
                  {bancarias.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      <span className="flex items-center gap-2">
                        <Landmark className="size-3.5 text-muted-foreground" />
                        {acc.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="hidden pb-2 text-muted-foreground sm:flex">
              <ArrowRight className="size-4" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={destAccountIdHtml}>Conta de destino</Label>
              <Select
                value={destinationAccountId ?? "__none__"}
                onValueChange={(val) => setDestinationAccountId(val === "__none__" ? null : val)}
              >
                <SelectTrigger id={destAccountIdHtml}>
                  <SelectValue placeholder="Selecione o destino" />
                </SelectTrigger>
                <SelectContent>
                  {bancarias.length === 0 && (
                    <SelectItem value="__none__" disabled>
                      Nenhuma conta bancária cadastrada
                    </SelectItem>
                  )}
                  {bancarias.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id} disabled={acc.id === accountId}>
                      <span className="flex items-center gap-2">
                        <Landmark className="size-3.5 text-muted-foreground" />
                        {acc.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {bancarias.length < 2 && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
              Cadastre pelo menos duas contas bancárias na aba Contas para registrar transferências.
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={dataId}>Data</Label>
              <Input
                id={dataId}
                type="date"
                value={data}
                onChange={(event) => setData(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={descricaoId}>Descrição (opcional)</Label>
              <Input
                id={descricaoId}
                value={descricao}
                onChange={(event) => setDescricao(event.target.value)}
                placeholder="Ex.: Transferência para reserva"
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Transferências ajustam o saldo das contas bancárias e não entram nos totais de receitas ou despesas do mês.
          </p>
        </>
      ) : (
        <>
          <div className="grid gap-2">
            <Label htmlFor={descricaoId}>Descrição</Label>
            <Input
              id={descricaoId}
              value={descricao}
              onChange={(event) => setDescricao(event.target.value)}
              placeholder="Ex.: Mercado, Salário, Uber..."
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={categoriaId}>Categoria</Label>
              <select
                id={categoriaId}
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={categoria}
                onChange={(event) => setCategoria(event.target.value)}
              >
                {CATEGORIAS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={accountIdHtml}>Cartão / Conta</Label>
              <TransactionAccountPicker
                id={accountIdHtml}
                value={accountId}
                onChange={setAccountId}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={paymentMethodId}>Meio de pagamento</Label>
              <select
                id={paymentMethodId}
                className="h-9 rounded-md border border-input bg-background px-2 text-sm disabled:cursor-not-allowed disabled:opacity-70"
                value={isCreditCard ? "Crédito" : paymentMethod}
                disabled={isCreditCard}
                onChange={(event) => setPaymentMethod(event.target.value)}
              >
                {CONTAS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
              {isCreditCard && (
                <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <CreditCard className="size-3" /> Definido automaticamente para cartão de crédito.
                </p>
              )}
            </div>
            {!isEditing && (
              <div className="grid grid-cols-2 gap-2">
                <div className="grid gap-2">
                  <Label htmlFor={parcelasId}>Parcelas</Label>
                  <Input
                    id={parcelasId}
                    type="number"
                    min={1}
                    max={240}
                    value={parcelas}
                    onChange={(event) => setParcelas(event.target.value)}
                  />
                </div>
                {totalParcelasNum > 1 && (
                  <div className="grid gap-2">
                    <Label htmlFor={parcelaInicialId}>Parcela inicial</Label>
                    <Input
                      id={parcelaInicialId}
                      type="number"
                      min={1}
                      max={totalParcelasNum}
                      value={parcelaInicial}
                      onChange={(event) => setParcelaInicial(event.target.value)}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={dataId}>Data</Label>
              <Input
                id={dataId}
                type="date"
                value={data}
                onChange={(event) => setData(event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor={mesRefId}>Mês de Referência</Label>
                {isCreditCard && (
                  <span className="text-[11px] font-medium text-primary">
                    Fatura dia {closingDay}
                  </span>
                )}
              </div>
              <Input
                id={mesRefId}
                type="month"
                value={mesReferencia}
                disabled={isCreditCard}
                onChange={(event) => {
                  setUserEditedMesRef(true);
                  setMesReferencia(event.target.value);
                }}
                className={isCreditCard ? "cursor-not-allowed bg-muted/50 opacity-90" : ""}
              />
              {isCreditCard ? (
                <p className="text-[11px] leading-tight text-muted-foreground">
                  Calculado pela fatura do cartão (fechamento dia {closingDay}). Compras a partir do dia {closingDay} entram no mês seguinte ({mesReferencia}).
                </p>
              ) : (
                <p className="text-[11px] leading-tight text-muted-foreground">
                  Mês contábil onde o lançamento será contabilizado no Dashboard.
                </p>
              )}
            </div>
          </div>

          {isLongTerm && (
            <div className="grid gap-2">
              <Label htmlFor={assetValueId}>Valor da Carta / Bem (R$)</Label>
              <Input
                id={assetValueId}
                type="number"
                min="0.01"
                step="0.01"
                placeholder="Valor total do bem (opcional)"
                value={assetValue}
                onChange={(event) => setAssetValue(event.target.value)}
              />
            </div>
          )}

          {isAssinatura && (
            <div className="flex items-center justify-between rounded-lg border border-border bg-card p-3">
              <div className="space-y-0.5">
                <Label htmlFor={recurringId} className="cursor-pointer text-sm font-medium">
                  Renovação Automática Ativa
                </Label>
                <p className="text-xs text-muted-foreground">
                  Lança automaticamente no início de cada mês
                </p>
              </div>
              <Switch
                id={recurringId}
                checked={isRecurring}
                onCheckedChange={setIsRecurring}
              />
            </div>
          )}

          {tipo === "despesa" && (
            <ContactPicker value={contactId} onChange={setContactId} id={contactIdHtml} />
          )}

          {isEditing && editingTx?.installment_group_id && (
            <label className="flex items-center gap-3 rounded-md border border-border bg-secondary/20 px-3 py-2 text-sm">
              <input
                type="checkbox"
                checked={aplicarGrupo}
                onChange={(event) => setAplicarGrupo(event.target.checked)}
              />
              <span>Aplicar a todas as parcelas deste grupo</span>
            </label>
          )}
        </>
      )}

      <div className="flex justify-end gap-2 pt-2">
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel} disabled={submitting}>
            Cancelar
          </Button>
        )}
        <Button type="submit" disabled={submitting || (isTransfer && bancarias.length < 2)}>
          {submitting ? "Salvando..." : resolvedSubmitLabel}
        </Button>
      </div>
    </form>
  );
}
