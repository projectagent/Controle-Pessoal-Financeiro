import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  addMonths,
  addTransaction,
  addTransfer,
  agruparPorDia,
  anteciparParcelas,
  calcularSaldoAtual,
  cartaoDe,
  deleteBankAccount,
  deleteCard,
  deleteCaixinha,
  deleteTransaction,
  deslocarMes,
  faturaAberta,
  faturaDe,
  gerarParcelas,
  gerarParcelasUnitarias,
  getApiStatus,
  hojeLocal,
  initFinanceApiSync,
  limiteUsado,
  listarContasParaLancamento,
  loadBankAccounts,
  loadCaixinhas,
  loadCards,
  loadContacts,
  loadFinanceSettings,
  loadTransactions,
  mesAtualLocal,
  reloadFromServer,
  resumirPlanoLongoPrazo,
  resumoMensal,
  resumoMensalSeparado,
  saldoDaConta,
  saldoPrevistoDaConta,
  totalAReceberGeral,
  totalAReceberMes,
  updateMonthlySpendingLimit,
  updateTransaction,
  upsertBankAccount,
  upsertCaixinha,
  upsertCard,
  upsertContact,
  upsertTransactionAccount,
  zerarAplicativo,
  type Cartao,
  type ContaBancaria,
  type Transaction,
} from "@/lib/finance";
import { api, setApiBaseUrl } from "@/lib/api";
import { startTestServer, type TestServerHandle } from "./helpers/test-server";

describe("finance domain (SQLite-only, sem parser NLP)", () => {
  let srv: TestServerHandle;

  beforeEach(async () => {
    localStorage.clear();
    srv = await startTestServer();
    await zerarAplicativo();
  });

  afterEach(async () => {
    await srv.close();
  });

  it("não usa localStorage como fonte de verdade", async () => {
    const bankId = upsertBankAccount({ nome: "Itaú", instituicao: "Itaú", tipo: "corrente", saldoInicial: 1000 });
    upsertCard({ nome: "Nubank", limite: 5000, fechamento: 10, vencimento: 17 });
    upsertCaixinha({ contaBancariaId: bankId, nome: "Reserva", saldo: 2500 });
    updateMonthlySpendingLimit(3500);

    await new Promise((r) => setTimeout(r, 80));

    expect(localStorage.getItem("fin-contas-v1")).toBeNull();
    expect(localStorage.getItem("fin-cartoes-v1")).toBeNull();
    expect(localStorage.getItem("fin-caixinhas-v1")).toBeNull();
    expect(localStorage.getItem("fin-transactions-v1")).toBeNull();
    expect(localStorage.getItem("@FalaGrana:settings")).toBeNull();

    const reloaded = await reloadFromServer();
    expect(reloaded).toBe(true);
    expect(loadBankAccounts()).toHaveLength(1);
    expect(loadBankAccounts()[0].saldoInicial).toBe(1000);
    expect(loadCards()).toHaveLength(1);
    expect(loadCards()[0].limite).toBe(5000);
    expect(loadCards()[0].vencimento).toBe(17);
    expect(loadCaixinhas()).toHaveLength(1);
    expect(loadCaixinhas()[0].saldo).toBe(2500);
    expect(loadFinanceSettings().monthly_spending_limit).toBe(3500);
  });

  it("migra dados antigos do localStorage UMA vez e apaga as chaves legadas", async () => {
    localStorage.setItem(
      "fin-contas-v1",
      JSON.stringify([{ id: "b-leg", nome: "Inter", instituicao: "Inter", tipo: "corrente", saldoInicial: 500 }]),
    );
    localStorage.setItem(
      "fin-cartoes-v1",
      JSON.stringify([{ id: "c-leg", nome: "C6", limite: 4000, fechamento: 14, vencimento: 21 }]),
    );
    localStorage.setItem(
      "fin-caixinhas-v1",
      JSON.stringify([{ id: "p-leg", contaBancariaId: "b-leg", nome: "Viagem", saldo: 800 }]),
    );
    localStorage.setItem(
      "fin-contacts-v1",
      JSON.stringify([{ id: "ct-leg", name: "Maria" }]),
    );
    localStorage.setItem("@FalaGrana:settings", JSON.stringify({ monthly_spending_limit: 4200 }));

    await initFinanceApiSync();

    expect(localStorage.getItem("fin-contas-v1")).toBeNull();
    expect(localStorage.getItem("fin-cartoes-v1")).toBeNull();
    expect(localStorage.getItem("fin-caixinhas-v1")).toBeNull();
    expect(localStorage.getItem("fin-contacts-v1")).toBeNull();
    expect(localStorage.getItem("@FalaGrana:settings")).toBeNull();

    expect(loadBankAccounts().find((b) => b.id === "b-leg")?.saldoInicial).toBe(500);
    expect(loadCards().find((c) => c.id === "c-leg")?.limite).toBe(4000);
    expect(loadCaixinhas().find((p) => p.id === "p-leg")?.saldo).toBe(800);
    expect(loadContacts().find((c) => c.id === "ct-leg")?.name).toBe("Maria");
    expect(loadFinanceSettings().monthly_spending_limit).toBe(4200);

    // Chamar sync de novo não duplica nada
    await initFinanceApiSync();
    expect(loadBankAccounts()).toHaveLength(1);
    expect(loadCards()).toHaveLength(1);
    expect(loadCaixinhas()).toHaveLength(1);
    expect(loadContacts()).toHaveLength(1);
  });

  it("reverte mutação otimista e expõe erro quando API está offline", async () => {
    setApiBaseUrl("http://127.0.0.1:9");
    const beforeErrSeq = getApiStatus().errorSeq;

    const ok = await addTransaction({
      tipo: "despesa",
      valor: 50,
      descricao: "Offline test",
      categoria: "Outros",
      data: hojeLocal(),
    });

    expect(ok).toBe(false);
    expect(loadTransactions()).toHaveLength(0);
    expect(getApiStatus().online).toBe(false);
    expect(getApiStatus().errorSeq).toBeGreaterThan(beforeErrSeq);
  });

  it("calcula saldoDaConta, saldoPrevistoDaConta e isola compras em cartão de crédito", async () => {
    const contaA = upsertBankAccount({ nome: "Conta A", instituicao: "Itaú", tipo: "corrente", saldoInicial: 1000 });
    const contaB = upsertBankAccount({ nome: "Conta B", instituicao: "Nubank", tipo: "corrente", saldoInicial: 200 });
    const cardId = upsertCard({ nome: "Cartão X", limite: 5000, fechamento: 5, vencimento: 12 });
    await new Promise((r) => setTimeout(r, 80));

    await addTransaction({
      tipo: "receita",
      valor: 500,
      descricao: "Freelance",
      categoria: "Freelance",
      data: "2026-06-05",
      account_id: contaA,
      payment_method: "Pix",
    });
    await addTransaction({
      tipo: "despesa",
      valor: 150,
      descricao: "Mercado",
      categoria: "Alimentação",
      data: "2026-06-06",
      account_id: contaA,
      payment_method: "Débito",
    });
    await addTransaction({
      tipo: "despesa",
      valor: 300,
      descricao: "Compra crédito",
      categoria: "Compras",
      data: "2026-06-06",
      account_id: cardId,
      payment_method: "Crédito",
    });
    await addTransaction({
      tipo: "despesa",
      valor: 400,
      descricao: "Agendado futuro",
      categoria: "Moradia",
      data: "2026-06-20",
      account_id: contaA,
      payment_method: "Débito",
    });
    await addTransfer({
      valor: 250,
      data: "2026-06-08",
      origemId: contaA,
      destinoId: contaB,
      descricao: "Reserva",
    });

    const a = loadBankAccounts().find((x) => x.id === contaA)!;
    const b = loadBankAccounts().find((x) => x.id === contaB)!;
    const txs = loadTransactions();

    // Até 2026-06-10: 1000 + 500 - 150 - 250 = 1100 (cartão e futuro fora)
    expect(saldoDaConta(a, txs, "2026-06-10")).toBe(1100);
    // Previsto (todas datas): 1100 - 400 = 700
    expect(saldoPrevistoDaConta(a, txs)).toBe(700);
    // Conta B: 200 + 250 = 450
    expect(saldoDaConta(b, txs, "2026-06-10")).toBe(450);

    // Transferência não entra em resumoMensal, resumoMensalSeparado, calcularSaldoAtual nem dashboard SQL
    expect(resumoMensal(txs)).toEqual({ entradas: 500, saidas: 850, balanco: -350 });
    expect(resumoMensalSeparado(txs).gastos).toBe(850);
    expect(calcularSaldoAtual(txs, "2026-06-10")).toBe(500 - 150 - 300);

    const summaryJun = await api.getDashboardSummary("2026-06");
    expect(summaryJun.monthly.total_income).toBe(500);
    // 150 (débito) + 400 (agendado futuro); compra de 300 no cartão dia 06 (fechamento 05) cai em 2026-07
    expect(summaryJun.monthly.personal_expenses).toBe(550);
    const summaryJul = await api.getDashboardSummary("2026-07");
    expect(summaryJul.monthly.personal_expenses).toBe(300);
  });

  it("permite edição completa e applyToGroup persistidos no SQLite", async () => {
    const bankId = upsertBankAccount({ nome: "Nubank Conta", instituicao: "Nubank", tipo: "corrente", saldoInicial: 0 });
    const cardId = upsertCard({ nome: "Nubank Cartão", limite: 5000, fechamento: 5, vencimento: 12 });
    const contactId = upsertContact("João");
    await new Promise((r) => setTimeout(r, 80));

    await addTransaction(
      {
        tipo: "despesa",
        valor: 500,
        descricao: "Consórcio Carro",
        categoria: "Consórcio",
        data: "2026-05-10",
        account_id: bankId,
        asset_value: 40000,
      },
      { parcelas: 3, parcelaInicial: 1 },
    );

    const group = loadTransactions().filter((t) => t.descricao === "Consórcio Carro");
    expect(group).toHaveLength(3);
    const first = group.find((t) => t.parcela === 1)!;

    await updateTransaction(
      first.id,
      {
        valor: 550,
        descricao: "Consórcio SUV",
        asset_value: 55000,
        account_id: cardId,
        contact_id: contactId,
      },
      { applyToGroup: true },
    );

    await reloadFromServer();
    const updatedGroup = loadTransactions().filter((t) => t.installment_group_id === first.installment_group_id);
    expect(updatedGroup).toHaveLength(3);
    for (const row of updatedGroup) {
      expect(row.valor).toBe(550);
      expect(row.descricao).toBe("Consórcio SUV");
      expect(row.asset_value).toBe(55000);
      expect(row.account_id).toBe(cardId);
      expect(row.contact_id).toBe(contactId);
    }
  });

  it("persiste antecipação de parcelas no SQLite", async () => {
    const cardId = upsertCard({ nome: "Visa", limite: 5000, fechamento: 5, vencimento: 12 });
    await new Promise((r) => setTimeout(r, 80));

    await addTransaction(
      {
        tipo: "despesa",
        valor: 200,
        descricao: "Celular",
        categoria: "Compras",
        data: "2026-05-01",
        account_id: cardId,
      },
      { parcelas: 4 },
    );

    const groupId = loadTransactions()[0].installment_group_id!;
    const ok = await anteciparParcelas(groupId, 2, 180, new Date(2026, 4, 2));
    expect(ok).toBe(true);

    await reloadFromServer();
    const after = loadTransactions()
      .filter((t) => t.installment_group_id === groupId)
      .sort((a, b) => (a.parcela ?? 0) - (b.parcela ?? 0));
    expect(after[2].valor).toBe(180);
    expect(after[2].data).toBe("2026-05-02");
    expect(after[3].valor).toBe(180);
    expect(after[3].data).toBe("2026-05-02");
    expect(after[0].valor).toBe(200);
  });

  it("casa contas por nome + tipo sem colisão e bloqueia delete de conta com vínculos (409)", async () => {
    const bankId = upsertTransactionAccount("Inter", "CHECKING_ACCOUNT");
    const cardId = upsertTransactionAccount("Inter", "CREDIT_CARD");
    expect(bankId).toBeTruthy();
    expect(cardId).toBeTruthy();
    expect(bankId).not.toBe(cardId);
    await new Promise((r) => setTimeout(r, 80));

    const { bancarias, cartoes } = listarContasParaLancamento();
    expect(bancarias.some((b) => b.id === bankId)).toBe(true);
    expect(cartoes.some((c) => c.id === cardId)).toBe(true);

    const pocketId = upsertCaixinha({ contaBancariaId: bankId!, nome: "CDI", saldo: 100 });
    await new Promise((r) => setTimeout(r, 80));
    expect(deleteBankAccount(bankId!)).toBe(false);

    // Servidor também recusa com 409
    await expect(api.deleteAccount(bankId!)).rejects.toThrow(/409/);

    deleteCaixinha(pocketId);
    await new Promise((r) => setTimeout(r, 80));
    expect(deleteBankAccount(bankId!)).toBe(true);
    expect(deleteCard(cardId!)).toBe(true);
  });

  it("cartaoDe nunca retorna 'principal' e deleteTransaction persiste", async () => {
    expect(cartaoDe({ id: "x", tipo: "despesa", valor: 10, descricao: "T", categoria: "Outros", data: "2026-05-01" })).toBeUndefined();

    await addTransaction({
      tipo: "despesa",
      valor: 10,
      descricao: "Apagar",
      categoria: "Outros",
      data: "2026-05-01",
    });
    const id = loadTransactions()[0].id;
    expect(await deleteTransaction(id)).toBe(true);
    await reloadFromServer();
    expect(loadTransactions()).toHaveLength(0);
  });

  it("helpers puros (fatura, parcelas, plano, terceiros, datas locais)", () => {
    const card: Cartao = { id: "c1", nome: "Card", limite: 5000, fechamento: 10, vencimento: 17 };
    const tx: Transaction = {
      id: "t1",
      tipo: "despesa",
      valor: 100,
      descricao: "Compra",
      categoria: "Compras",
      data: "2026-05-10",
      account_id: "c1",
    };
    expect(faturaDe(tx, card)).toBe("2026-06");
    expect(faturaAberta(card, new Date(2026, 4, 9))).toBe("2026-05");
    expect(limiteUsado(card, [tx], [card], new Date(2026, 4, 9))).toBe(100);

    const parcelas = gerarParcelas(
      { tipo: "despesa", valor: 50, descricao: "X", categoria: "Compras", data: "2026-01-31" },
      3,
    );
    expect(parcelas).toHaveLength(3);
    expect(parcelas[1].data).toBe("2026-02-28");
    expect(gerarParcelasUnitarias(parcelas[0], 2, 4)).toHaveLength(3);

    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(deslocarMes("2026-12", 1)).toBe("2027-01");
    expect(agruparPorDia([tx])).toHaveLength(1);
    expect(resumirPlanoLongoPrazo([{ ...tx, parcela: 1, totalParcelas: 10, data: "2026-05-01" }], new Date(2026, 4, 2)).parcelaAtual).toBe(1);

    const maria = { id: "m", name: "Maria" };
    const t3: Transaction = { ...tx, contact_id: "m", mesReferencia: "2026-06", is_paid: false };
    expect(totalAReceberGeral(maria, [t3])).toBe(100);
    expect(totalAReceberMes(maria, [t3], "2026-06")).toBe(100);
    expect(mesAtualLocal(new Date(2026, 0, 1, 0, 5))).toBe("2026-01");
    expect(hojeLocal(new Date(2026, 0, 1, 0, 5))).toBe("2026-01-01");

    const conta: ContaBancaria = { id: "a", nome: "A", instituicao: "", tipo: "corrente", saldoInicial: 100 };
    expect(saldoDaConta(conta, [], "2026-01-01")).toBe(100);
  });
});
