import { useSyncExternalStore, useState, useEffect, useCallback } from "react";
import {
  api,
  ApiError,
  type ApiAccount,
  type ApiPocket,
  type ApiTransaction,
  type DashboardSummaryResponse,
  type ThirdPartySummaryResponse,
} from "./api";

export type TxType = "receita" | "despesa" | "transferencia";
export type ExpenseOwner = "Próprio" | "Terceiros";
export interface Contact { id: string; name: string }
export type TransactionAccountType = "CREDIT_CARD" | "CHECKING_ACCOUNT";
export interface TransactionAccount { id: string; name: string; type: TransactionAccountType; closing_day?: number }

export interface Transaction {
  id: string;
  tipo: TxType;
  valor: number;
  descricao: string;
  categoria: string;
  data: string; // ISO yyyy-mm-dd
  mesReferencia?: string;
  account_id?: string | null;
  destination_account_id?: string | null;
  payment_method?: string | null;
  /** @deprecated Alias for payment_method retained for compatibility. */
  conta?: string;
  contact_id?: string | null;
  expense_owner?: ExpenseOwner;
  is_recurring?: boolean;
  is_paid?: boolean;
  parcela?: number;
  totalParcelas?: number;
  parcelaInicial?: number;
  installment_group_id?: string | null;
  asset_value?: number | null;
}

export interface NewTransactionInput {
  tipo: TxType;
  valor: number;
  descricao: string;
  categoria: string;
  data: string;
  mesReferencia?: string;
  account_id?: string | null;
  destination_account_id?: string | null;
  payment_method?: string | null;
  contact_id?: string | null;
  is_recurring?: boolean;
  is_paid?: boolean;
  asset_value?: number | null;
  installment_group_id?: string | null;
  parcela?: number;
  totalParcelas?: number;
  parcelaInicial?: number;
  /** @deprecated Use payment_method instead. */
  conta?: string;
}

export type TransactionPatch = Partial<NewTransactionInput>;

export interface Cartao { id: string; nome: string; limite: number; fechamento: number; vencimento: number }
export type TipoContaBancaria = "corrente" | "poupanca" | "dinheiro";
export interface ContaBancaria { id: string; nome: string; instituicao: string; tipo: TipoContaBancaria; saldoInicial: number }
export interface Caixinha { id: string; contaBancariaId: string; nome: string; saldo: number }
export interface FinanceSettings {
  monthly_spending_limit: number;
  default_account_id?: string | null;
}

export interface ApiStatus {
  loaded: boolean;
  online: boolean;
  pending: number;
  lastError: string | null;
  errorSeq: number;
}

export interface ContasParaLancamento {
  bancarias: TransactionAccount[];
  cartoes: TransactionAccount[];
}

export const CATEGORIA_TRANSFERENCIA = "Transferência";
export const CATEGORIAS = [
  "Alimentação",
  "Transporte",
  "Moradia",
  "Lazer",
  "Saúde",
  "Compras",
  "Educação",
  "Consórcio",
  "Financiamento",
  "Assinatura / Fixo",
  "Salário",
  "Freelance",
  "Outros",
];
export const CONTAS = ["Débito", "Crédito", "Pix", "Dinheiro"];
const DEFAULT_SETTINGS: FinanceSettings = { monthly_spending_limit: 2000, default_account_id: null };
export const META_GASTOS = DEFAULT_SETTINGS.monthly_spending_limit;

// Legacy localStorage keys (only read once for one-time migration to SQLite, then deleted)
const LEGACY_KEYS = {
  cards: "fin-cartoes-v1",
  accounts: "fin-contas-v1",
  pockets: "fin-caixinhas-v1",
  contacts: "fin-contacts-v1",
  txs: "fin-transactions-v1",
  txAccounts: "accounts",
  legacyTxAccounts: "fin-accounts-v1",
  settings: "@FalaGrana:settings",
} as const;

const pad = (n: number) => String(n).padStart(2, "0");
export const ym = (y: number, m: number) => `${y}-${pad(m + 1)}`; // m 0-based

/** Current local date in YYYY-MM-DD (never UTC). */
export function hojeLocal(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Current local month in YYYY-MM (never UTC). */
export function mesAtualLocal(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function isTransfer(t: Pick<Transaction, "tipo">): boolean {
  return t.tipo === "transferencia";
}

function genId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function createInstallmentGroupId() {
  return `installment-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// In-memory store (SQLite is the single source of truth)
// ---------------------------------------------------------------------------
let transactionsCache: Transaction[] = [];
let cardsCache: Cartao[] = [];
let bankAccountsCache: ContaBancaria[] = [];
let pocketsCache: Caixinha[] = [];
let contactsCache: Contact[] = [];
let settingsCache: FinanceSettings = { ...DEFAULT_SETTINGS };
let transactionAccountsCache: TransactionAccount[] = [];
let contasParaLancamentoCache: ContasParaLancamento = { bancarias: [], cartoes: [] };
let apiStatusCache: ApiStatus = {
  loaded: false,
  online: true,
  pending: 0,
  lastError: null,
  errorSeq: 0,
};

const listeners = new Set<() => void>();
let syncInFlight: Promise<void> | null = null;

function notify() {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function rebuildAccountDerivations() {
  const cartoes: TransactionAccount[] = cardsCache.map((c) => ({
    id: c.id,
    name: c.nome,
    type: "CREDIT_CARD" as const,
    closing_day: c.fechamento,
  }));
  const bancarias: TransactionAccount[] = bankAccountsCache.map((b) => ({
    id: b.id,
    name: b.nome,
    type: "CHECKING_ACCOUNT" as const,
  }));
  contasParaLancamentoCache = { bancarias, cartoes };
  transactionAccountsCache = [...cartoes, ...bancarias];
}

function setApiStatus(patch: Partial<ApiStatus>) {
  apiStatusCache = { ...apiStatusCache, ...patch };
  notify();
}

function recordError(err: unknown, fallbackMsg: string) {
  const message = err instanceof Error ? err.message : fallbackMsg;
  const isOffline = !(err instanceof ApiError);
  setApiStatus({
    online: isOffline ? false : true,
    lastError: message,
    errorSeq: apiStatusCache.errorSeq + 1,
  });
}

function mapApiAccount(a: ApiAccount): { card?: Cartao; bank?: ContaBancaria } {
  if (a.type === "CREDIT_CARD") {
    return {
      card: {
        id: a.id,
        nome: a.name,
        limite: Number(a.credit_limit ?? 0),
        fechamento: Number(a.closing_day ?? 5),
        vencimento: Number(a.due_day ?? 12),
      },
    };
  }
  const bankType: TipoContaBancaria =
    a.bank_type === "poupanca" || a.bank_type === "dinheiro" ? a.bank_type : "corrente";
  return {
    bank: {
      id: a.id,
      nome: a.name,
      instituicao: a.institution ?? "",
      tipo: bankType,
      saldoInicial: Number(a.initial_balance ?? 0),
    },
  };
}

function applyApiAccounts(list: ApiAccount[]) {
  const nextCards: Cartao[] = [];
  const nextBanks: ContaBancaria[] = [];
  for (const raw of list) {
    const mapped = mapApiAccount(raw);
    if (mapped.card) nextCards.push(mapped.card);
    if (mapped.bank) nextBanks.push(mapped.bank);
  }
  cardsCache = nextCards;
  bankAccountsCache = nextBanks;
  rebuildAccountDerivations();
}

function mapApiPocket(p: ApiPocket): Caixinha {
  return {
    id: p.id,
    contaBancariaId: p.account_id,
    nome: p.name,
    saldo: Number(p.balance ?? 0),
  };
}

function mapApiTransaction(t: ApiTransaction): Transaction {
  const paymentMethod = t.payment_method ?? t.conta ?? null;
  const tipo: TxType =
    t.type === "transferencia" || t.tipo === "transferencia"
      ? "transferencia"
      : t.type === "receita" || t.tipo === "receita"
        ? "receita"
        : "despesa";
  return {
    id: t.id,
    tipo,
    valor: Number(t.amount ?? t.valor ?? 0),
    descricao: t.description ?? t.descricao ?? "",
    categoria: t.category ?? t.categoria ?? (tipo === "transferencia" ? CATEGORIA_TRANSFERENCIA : "Outros"),
    data: (t.date ?? t.data ?? hojeLocal()).slice(0, 10),
    mesReferencia: t.mesReferencia || undefined,
    account_id: t.account_id ?? null,
    destination_account_id: t.destination_account_id ?? null,
    payment_method: paymentMethod,
    conta: paymentMethod ?? undefined,
    contact_id: tipo === "transferencia" ? null : (t.contact_id ?? null),
    expense_owner: tipo !== "transferencia" && t.contact_id ? "Terceiros" : "Próprio",
    is_recurring: Boolean(t.is_recurring),
    is_paid: Boolean(t.is_paid),
    parcela: t.current_installment ?? t.parcela ?? undefined,
    totalParcelas: t.total_installments ?? t.totalParcelas ?? undefined,
    parcelaInicial: t.installment_start ?? t.parcelaInicial ?? undefined,
    installment_group_id: t.installment_group_id ?? t.grupoParcelasId ?? null,
    asset_value: t.asset_value ?? t.valorBem ?? null,
  };
}

function toApiTxPayload(t: Transaction): Record<string, unknown> {
  return {
    id: t.id,
    type: t.tipo,
    amount: t.valor,
    description: t.descricao,
    category: t.categoria,
    date: t.data,
    mesReferencia: t.mesReferencia ?? null,
    account_id: t.account_id ?? null,
    destination_account_id: t.destination_account_id ?? null,
    payment_method: t.payment_method ?? t.conta ?? null,
    contact_id: t.tipo === "transferencia" ? null : (t.contact_id ?? null),
    is_recurring: Boolean(t.is_recurring),
    is_paid: Boolean(t.is_paid),
    current_installment: t.parcela ?? null,
    total_installments: t.totalParcelas ?? null,
    installment_start: t.parcelaInicial ?? null,
    installment_group_id: t.installment_group_id ?? null,
    asset_value: t.asset_value ?? null,
  };
}

async function runMutation<T>(fn: () => Promise<T>, onRevert: () => void, fallbackMsg: string): Promise<boolean> {
  setApiStatus({ pending: apiStatusCache.pending + 1 });
  try {
    await fn();
    setApiStatus({
      online: true,
      pending: Math.max(0, apiStatusCache.pending - 1),
    });
    return true;
  } catch (err) {
    onRevert();
    apiStatusCache = {
      ...apiStatusCache,
      pending: Math.max(0, apiStatusCache.pending - 1),
    };
    recordError(err, fallbackMsg);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Date / Installment helpers
// ---------------------------------------------------------------------------
export function addMonths(isoDate: string, n: number) {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const last = new Date(y, m - 1 + n + 1, 0).getDate();
  const dt = new Date(y, m - 1 + n, Math.min(d, last));
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

export function deslocarMes(mes: string, n: number): string {
  const [y, m] = mes.split("-").map(Number) as [number, number];
  const d = new Date(y, m - 1 + n, 1);
  return ym(d.getFullYear(), d.getMonth());
}

/** Month (yyyy-mm) of the invoice a purchase falls into. */
export function faturaDe(t: Transaction, c: Cartao) {
  const [y, m, d] = t.data.split("-").map(Number) as [number, number, number];
  const dt = new Date(y, m - 1 + (d >= c.fechamento ? 1 : 0), 1);
  return ym(dt.getFullYear(), dt.getMonth());
}

/** Invoice month that is currently open for a card. */
export function faturaAberta(c: Cartao, hoje = new Date()) {
  const d = new Date(hoje.getFullYear(), hoje.getMonth() + (hoje.getDate() >= c.fechamento ? 1 : 0), 1);
  return ym(d.getFullYear(), d.getMonth());
}

export function gerarParcelas(t: Omit<Transaction, "id">, n: number): Omit<Transaction, "id">[] {
  if (n <= 1) return [{ ...t }];
  return gerarParcelasUnitarias(t, 1, n);
}

export function gerarParcelasUnitarias(
  t: Omit<Transaction, "id">,
  parcelaInicial: number,
  totalParcelas: number,
): Omit<Transaction, "id">[] {
  const firstInstallment = Math.max(1, Math.min(999, Math.floor(parcelaInicial)));
  const total = Math.max(firstInstallment, Math.min(999, Math.floor(totalParcelas)));
  const groupId = t.installment_group_id ?? createInstallmentGroupId();
  const baseMes = t.mesReferencia || t.data.slice(0, 7);
  return Array.from({ length: total - firstInstallment + 1 }, (_, index) => ({
    ...t,
    installment_group_id: groupId,
    valor: t.valor,
    data: addMonths(t.data, index),
    mesReferencia: deslocarMes(baseMes, index),
    parcela: firstInstallment + index,
    totalParcelas: total,
    parcelaInicial: firstInstallment,
    is_paid: false,
  }));
}

export function computeTransactionMesReferencia(
  data: string,
  accountType?: TransactionAccountType | string,
  closingDay: number = 5,
  explicitMes?: string,
): string {
  if (accountType === "CREDIT_CARD") {
    const rawDate = (data || hojeLocal()).slice(0, 10);
    const [, , d] = rawDate.split("-").map(Number);
    const closing = Number(closingDay) || 5;
    return d >= closing ? deslocarMes(rawDate.slice(0, 7), 1) : rawDate.slice(0, 7);
  }
  return explicitMes || (data ? data.slice(0, 7) : mesAtualLocal());
}

// ---------------------------------------------------------------------------
// Loaders / Getters (sync read of in-memory store)
// ---------------------------------------------------------------------------
export function loadTransactions(): Transaction[] {
  return transactionsCache;
}
export function loadCards(): Cartao[] {
  return cardsCache;
}
export function loadBankAccounts(): ContaBancaria[] {
  return bankAccountsCache;
}
export function loadCaixinhas(): Caixinha[] {
  return pocketsCache;
}
export function loadContacts(): Contact[] {
  return contactsCache;
}
export function loadFinanceSettings(): FinanceSettings {
  return settingsCache;
}
export function loadTransactionAccounts(): TransactionAccount[] {
  return transactionAccountsCache;
}
export function getApiStatus(): ApiStatus {
  return apiStatusCache;
}
export function listarContasParaLancamento(): ContasParaLancamento {
  return contasParaLancamentoCache;
}
export function getTransactionAccount(id: string): TransactionAccount | undefined {
  return transactionAccountsCache.find((account) => account.id === id);
}
export function tipoDaContaTransacao(id: string | null | undefined): TransactionAccountType | undefined {
  return id ? getTransactionAccount(id)?.type : undefined;
}

/** Card id a transaction belongs to (strictly account_id matching a real card; never returns "principal"). */
export function cartaoDe(t: Transaction, cards: Cartao[] = cardsCache): string | undefined {
  if (!t.account_id) return undefined;
  return cards.some((card) => card.id === t.account_id) ? t.account_id : undefined;
}

export function cartaoSelecionado(t: Transaction, cardId: string, cards: Cartao[] = cardsCache): boolean {
  if (isTransfer(t)) return false;
  return cartaoDe(t, cards) === cardId;
}

// ---------------------------------------------------------------------------
// React Hooks
// ---------------------------------------------------------------------------
export function useTransactions(): Transaction[] {
  return useSyncExternalStore(subscribe, loadTransactions, () => transactionsCache);
}
export function useCards(): Cartao[] {
  return useSyncExternalStore(subscribe, loadCards, () => cardsCache);
}
export function useBankAccounts(): ContaBancaria[] {
  return useSyncExternalStore(subscribe, loadBankAccounts, () => bankAccountsCache);
}
export function useCaixinhas(): Caixinha[] {
  return useSyncExternalStore(subscribe, loadCaixinhas, () => pocketsCache);
}
export function useContacts(): Contact[] {
  return useSyncExternalStore(subscribe, loadContacts, () => contactsCache);
}
export function useSettings(): FinanceSettings {
  return useSyncExternalStore(subscribe, loadFinanceSettings, () => DEFAULT_SETTINGS);
}
export const useFinanceSettings = useSettings;

export function useTransactionAccounts(): TransactionAccount[] {
  return useSyncExternalStore(subscribe, loadTransactionAccounts, () => transactionAccountsCache);
}
export function useContasParaLancamento(): ContasParaLancamento {
  return useSyncExternalStore(subscribe, listarContasParaLancamento, () => contasParaLancamentoCache);
}
export function useApiStatus(): ApiStatus {
  return useSyncExternalStore(subscribe, getApiStatus, () => apiStatusCache);
}

// ---------------------------------------------------------------------------
// One-time legacy localStorage migration (runs only when old keys exist)
// ---------------------------------------------------------------------------
function readLegacyJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function clearLegacyLocalStorage() {
  try {
    Object.values(LEGACY_KEYS).forEach((key) => localStorage.removeItem(key));
  } catch {
    // ignore storage errors
  }
}

async function migrateLegacyLocalStorageOnce(
  serverAccounts: ApiAccount[],
  serverContacts: Contact[],
  serverPockets: ApiPocket[],
  serverSettings: FinanceSettings,
): Promise<boolean> {
  if (typeof window === "undefined" || typeof localStorage === "undefined") return false;

  const hasAny = Object.values(LEGACY_KEYS).some((k) => localStorage.getItem(k) !== null);
  if (!hasAny) return false;

  const legacyCards = readLegacyJson<Cartao[]>(LEGACY_KEYS.cards) ?? [];
  const legacyBanks = readLegacyJson<ContaBancaria[]>(LEGACY_KEYS.accounts) ?? [];
  const legacyPockets = readLegacyJson<Caixinha[]>(LEGACY_KEYS.pockets) ?? [];
  const legacyContacts = readLegacyJson<Contact[]>(LEGACY_KEYS.contacts) ?? [];
  const legacySettings = readLegacyJson<Partial<FinanceSettings>>(LEGACY_KEYS.settings);

  const accountIds = new Set(serverAccounts.map((a) => a.id));
  const contactIds = new Set(serverContacts.map((c) => c.id));
  const pocketIds = new Set(serverPockets.map((p) => p.id));

  let migrated = false;

  // Migrate cards: enrich existing server cards or create missing ones
  for (const card of legacyCards) {
    const existing = serverAccounts.find(
      (a) => a.id === card.id || (a.type === "CREDIT_CARD" && a.name.toLowerCase() === card.nome.trim().toLowerCase()),
    );
    if (existing) {
      if ((existing.credit_limit ?? 0) === 0 && card.limite > 0) {
        await api.updateAccount(existing.id, {
          credit_limit: card.limite,
          due_day: card.vencimento,
          closing_day: card.fechamento,
        });
        migrated = true;
      }
    } else if (!accountIds.has(card.id)) {
      await api.createAccount({
        id: card.id,
        name: card.nome.trim(),
        type: "CREDIT_CARD",
        closing_day: card.fechamento || 5,
        due_day: card.vencimento || 12,
        credit_limit: card.limite || 0,
      });
      accountIds.add(card.id);
      migrated = true;
    }
  }

  // Migrate bank accounts
  for (const bank of legacyBanks) {
    const existing = serverAccounts.find(
      (a) => a.id === bank.id || (a.type === "CHECKING_ACCOUNT" && a.name.toLowerCase() === bank.nome.trim().toLowerCase()),
    );
    if (existing) {
      const needsEnrich =
        (!existing.institution && bank.instituicao) ||
        ((existing.initial_balance ?? 0) === 0 && bank.saldoInicial !== 0);
      if (needsEnrich) {
        await api.updateAccount(existing.id, {
          institution: bank.instituicao || existing.institution,
          bank_type: bank.tipo || existing.bank_type,
          initial_balance: bank.saldoInicial ?? existing.initial_balance,
        });
        migrated = true;
      }
    } else if (!accountIds.has(bank.id)) {
      await api.createAccount({
        id: bank.id,
        name: bank.nome.trim(),
        type: "CHECKING_ACCOUNT",
        institution: bank.instituicao || "",
        bank_type: bank.tipo || "corrente",
        initial_balance: bank.saldoInicial || 0,
      });
      accountIds.add(bank.id);
      migrated = true;
    }
  }

  // Migrate contacts
  for (const contact of legacyContacts) {
    if (!contactIds.has(contact.id)) {
      const nameMatch = serverContacts.some(
        (c) => c.name.toLowerCase() === contact.name.trim().toLowerCase(),
      );
      if (!nameMatch) {
        await api.createContact({ id: contact.id, name: contact.name.trim() });
        contactIds.add(contact.id);
        migrated = true;
      }
    }
  }

  // Migrate pockets (only when linked account exists on server)
  for (const pocket of legacyPockets) {
    if (!pocketIds.has(pocket.id) && accountIds.has(pocket.contaBancariaId)) {
      await api.createPocket({
        id: pocket.id,
        account_id: pocket.contaBancariaId,
        name: pocket.nome.trim(),
        balance: Number(pocket.saldo) || 0,
      });
      pocketIds.add(pocket.id);
      migrated = true;
    }
  }

  // Migrate monthly spending limit if server is still at default
  const localLimit = Number(legacySettings?.monthly_spending_limit);
  if (
    Number.isFinite(localLimit) &&
    localLimit > 0 &&
    serverSettings.monthly_spending_limit === DEFAULT_SETTINGS.monthly_spending_limit &&
    localLimit !== DEFAULT_SETTINGS.monthly_spending_limit
  ) {
    await api.updateSettings({ monthly_spending_limit: localLimit });
    migrated = true;
  }

  // Remove all legacy keys once migrated
  clearLegacyLocalStorage();
  return migrated;
}

// ---------------------------------------------------------------------------
// Hydration & Sync
// ---------------------------------------------------------------------------
export async function reloadFromServer(): Promise<boolean> {
  try {
    const [apiAccounts, apiContacts, apiPockets, apiSettings, apiTxs] = await Promise.all([
      api.getAccounts(),
      api.getContacts(),
      api.getPockets(),
      api.getSettings(),
      api.getTransactions(),
    ]);

    applyApiAccounts(apiAccounts);
    contactsCache = apiContacts.map((c) => ({ id: c.id, name: c.name }));
    pocketsCache = apiPockets.map(mapApiPocket);
    settingsCache = {
      monthly_spending_limit:
        Number.isFinite(Number(apiSettings.monthly_spending_limit)) && Number(apiSettings.monthly_spending_limit) > 0
          ? Number(apiSettings.monthly_spending_limit)
          : DEFAULT_SETTINGS.monthly_spending_limit,
      default_account_id:
        typeof apiSettings.default_account_id === "string" && apiSettings.default_account_id.trim()
          ? apiSettings.default_account_id
          : null,
    };
    transactionsCache = apiTxs.map(mapApiTransaction);

    setApiStatus({ loaded: true, online: true });
    return true;
  } catch (err) {
    setApiStatus({ loaded: true });
    recordError(err, "Não foi possível conectar ao servidor local (SQLite).");
    return false;
  }
}

export async function initFinanceApiSync(): Promise<void> {
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    try {
      const [apiAccounts, apiContacts, apiPockets, apiSettings, apiTxs] = await Promise.all([
        api.getAccounts(),
        api.getContacts(),
        api.getPockets(),
        api.getSettings(),
        api.getTransactions(),
      ]);

      const normalizedSettings: FinanceSettings = {
        monthly_spending_limit:
          Number.isFinite(Number(apiSettings.monthly_spending_limit)) && Number(apiSettings.monthly_spending_limit) > 0
            ? Number(apiSettings.monthly_spending_limit)
            : DEFAULT_SETTINGS.monthly_spending_limit,
        default_account_id:
          typeof apiSettings.default_account_id === "string" && apiSettings.default_account_id.trim()
            ? apiSettings.default_account_id
            : null,
      };

      const migrated = await migrateLegacyLocalStorageOnce(
        apiAccounts,
        apiContacts,
        apiPockets,
        normalizedSettings,
      );

      if (migrated) {
        await reloadFromServer();
      } else {
        applyApiAccounts(apiAccounts);
        contactsCache = apiContacts.map((c) => ({ id: c.id, name: c.name }));
        pocketsCache = apiPockets.map(mapApiPocket);
        settingsCache = normalizedSettings;
        transactionsCache = apiTxs.map(mapApiTransaction);
        setApiStatus({ loaded: true, online: true });
      }

      // Process recurring subscriptions on server (single source of truth, no local clone race)
      const recur = await api.processRecurring().catch(() => null);
      if (recur && Array.isArray(recur.items) && recur.items.length > 0) {
        const refreshedTxs = await api.getTransactions();
        transactionsCache = refreshedTxs.map(mapApiTransaction);
        notify();
      }
    } catch (err) {
      setApiStatus({ loaded: true });
      recordError(err, "Não foi possível conectar ao servidor local (SQLite).");
    } finally {
      syncInFlight = null;
    }
  })();

  return syncInFlight;
}

export async function processarRecorrencias(targetDate?: string): Promise<number> {
  try {
    const res = await api.processRecurring(targetDate);
    if (res.processedCount > 0) {
      const refreshed = await api.getTransactions();
      transactionsCache = refreshed.map(mapApiTransaction);
      notify();
    }
    return res.processedCount;
  } catch (err) {
    recordError(err, "Falha ao processar recorrências.");
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Transactions CRUD
// ---------------------------------------------------------------------------
export interface AddTransactionOptions {
  parcelas?: number;
  parcelaInicial?: number;
}

export function addTransaction(
  t: NewTransactionInput,
  parcelasOrOpts: number | AddTransactionOptions = 1,
  legacyOptions: { parcelaInicial?: number; valorUnitario?: boolean } = {},
): Promise<boolean> {
  const opts: AddTransactionOptions =
    typeof parcelasOrOpts === "number"
      ? { parcelas: parcelasOrOpts, parcelaInicial: legacyOptions.parcelaInicial }
      : parcelasOrOpts;

  const parcelas = Math.max(1, Math.floor(opts.parcelas ?? 1));
  const parcelaInicial = Math.max(1, Math.floor(opts.parcelaInicial ?? 1));

  const accountId = t.account_id ?? null;
  const selectedAccount = accountId ? getTransactionAccount(accountId) : undefined;
  const isCreditCard = t.tipo !== "transferencia" && selectedAccount?.type === "CREDIT_CARD";
  const card = isCreditCard ? cardsCache.find((c) => c.id === accountId) : undefined;
  const closingDay = selectedAccount?.closing_day ?? card?.fechamento ?? 5;

  const computedMes = computeTransactionMesReferencia(
    t.data,
    t.tipo === "transferencia" ? "CHECKING_ACCOUNT" : selectedAccount?.type,
    closingDay,
    t.mesReferencia,
  );

  const paymentMethod = t.payment_method ?? t.conta ?? (isCreditCard ? "Crédito" : null);
  const isAssinatura = t.categoria === "Assinatura / Fixo";
  const isRecurring = isAssinatura ? (t.is_recurring ?? true) : t.is_recurring;

  const baseTx: Omit<Transaction, "id"> = {
    tipo: t.tipo,
    valor: Number(t.valor),
    descricao: t.descricao,
    categoria: t.tipo === "transferencia" ? CATEGORIA_TRANSFERENCIA : t.categoria,
    data: t.data,
    mesReferencia: computedMes,
    account_id: accountId,
    destination_account_id: t.tipo === "transferencia" ? (t.destination_account_id ?? null) : null,
    payment_method: paymentMethod,
    conta: paymentMethod ?? undefined,
    contact_id: t.tipo === "transferencia" ? null : (t.contact_id ?? null),
    expense_owner: t.tipo !== "transferencia" && t.contact_id ? "Terceiros" : "Próprio",
    is_paid: t.is_paid ?? false,
    ...(isRecurring !== undefined ? { is_recurring: isRecurring } : {}),
    ...(t.asset_value !== undefined ? { asset_value: t.asset_value } : {}),
    ...(t.installment_group_id ? { installment_group_id: t.installment_group_id } : {}),
  };

  const generated =
    t.tipo !== "transferencia" && parcelas > 1
      ? gerarParcelasUnitarias(baseTx, parcelaInicial, parcelas)
      : [baseTx];

  const rows: Transaction[] = generated.map((r) => ({ ...r, id: genId() }));
  const snapshot = transactionsCache;
  transactionsCache = [...rows, ...transactionsCache];
  notify();

  return runMutation(
    async () => {
      const serverTxs = await api.createTransactions(rows.map(toApiTxPayload));
      const list = (Array.isArray(serverTxs) ? serverTxs : [serverTxs]).map(mapApiTransaction);
      const serverMap = new Map(list.map((tx) => [tx.id, tx]));
      transactionsCache = transactionsCache.map((localTx) => serverMap.get(localTx.id) ?? localTx);
      notify();
    },
    () => {
      transactionsCache = snapshot;
      notify();
    },
    "Falha ao salvar lançamento no servidor.",
  );
}

export function addTransfer(input: {
  valor: number;
  data: string;
  origemId: string;
  destinoId: string;
  descricao?: string;
}): Promise<boolean> {
  const origem = bankAccountsCache.find((b) => b.id === input.origemId);
  const destino = bankAccountsCache.find((b) => b.id === input.destinoId);
  if (!origem || !destino || input.origemId === input.destinoId || !(input.valor > 0)) {
    recordError(new Error("Transferência inválida: selecione duas contas bancárias distintas e um valor maior que zero."), "Transferência inválida.");
    return Promise.resolve(false);
  }
  return addTransaction({
    tipo: "transferencia",
    valor: Number(input.valor),
    data: input.data,
    descricao: input.descricao?.trim() || `Transferência ${origem.nome} → ${destino.nome}`,
    categoria: CATEGORIA_TRANSFERENCIA,
    account_id: input.origemId,
    destination_account_id: input.destinoId,
    payment_method: "Transferência",
    is_paid: true,
  });
}

export function updateTransaction(
  id: string,
  patch: TransactionPatch,
  opts: { applyToGroup?: boolean } = {},
): Promise<boolean> {
  const target = transactionsCache.find((t) => t.id === id);
  if (!target) return Promise.resolve(false);

  const snapshot = transactionsCache;
  const applyGroup = Boolean(opts.applyToGroup && target.installment_group_id);
  const groupId = target.installment_group_id;

  const sharedPatch: TransactionPatch = {};
  if (patch.valor !== undefined) sharedPatch.valor = patch.valor;
  if (patch.descricao !== undefined) sharedPatch.descricao = patch.descricao;
  if (patch.categoria !== undefined) sharedPatch.categoria = patch.categoria;
  if (patch.account_id !== undefined) sharedPatch.account_id = patch.account_id;
  if (patch.payment_method !== undefined || patch.conta !== undefined) {
    const pm = patch.payment_method !== undefined ? patch.payment_method : (patch.conta ?? null);
    sharedPatch.payment_method = pm;
    sharedPatch.conta = pm ?? undefined;
  }
  if (patch.contact_id !== undefined) sharedPatch.contact_id = patch.contact_id;
  if (patch.asset_value !== undefined) sharedPatch.asset_value = patch.asset_value;
  if (patch.is_recurring !== undefined) sharedPatch.is_recurring = patch.is_recurring;

  const applyOne = (t: Transaction, p: TransactionPatch): Transaction => {
    const next: Transaction = { ...t, ...p };
    if (p.payment_method !== undefined) next.conta = p.payment_method ?? undefined;
    if (p.conta !== undefined && p.payment_method === undefined) next.payment_method = p.conta ?? null;
    if (next.tipo === "transferencia") next.contact_id = null;
    next.expense_owner = next.tipo !== "transferencia" && next.contact_id ? "Terceiros" : "Próprio";
    if (p.data !== undefined || p.account_id !== undefined || p.mesReferencia !== undefined) {
      const acc = next.account_id ? getTransactionAccount(next.account_id) : undefined;
      next.mesReferencia = computeTransactionMesReferencia(
        next.data,
        next.tipo === "transferencia" ? "CHECKING_ACCOUNT" : acc?.type,
        acc?.closing_day ?? 5,
        p.mesReferencia ?? next.mesReferencia,
      );
    }
    return next;
  };

  transactionsCache = transactionsCache.map((t) => {
    if (t.id === id) return applyOne(t, patch);
    if (applyGroup && t.installment_group_id === groupId) return applyOne(t, sharedPatch);
    return t;
  });
  notify();

  return runMutation(
    async () => {
      if (applyGroup && groupId) {
        const groupPayload: Record<string, unknown> = {};
        if (sharedPatch.descricao !== undefined) groupPayload.description = sharedPatch.descricao;
        if (sharedPatch.valor !== undefined) groupPayload.amount = sharedPatch.valor;
        if (sharedPatch.categoria !== undefined) groupPayload.category = sharedPatch.categoria;
        if (sharedPatch.account_id !== undefined) groupPayload.account_id = sharedPatch.account_id;
        if (sharedPatch.payment_method !== undefined) groupPayload.payment_method = sharedPatch.payment_method;
        if (sharedPatch.contact_id !== undefined) groupPayload.contact_id = sharedPatch.contact_id;
        if (sharedPatch.asset_value !== undefined) groupPayload.asset_value = sharedPatch.asset_value;
        if (sharedPatch.is_recurring !== undefined) groupPayload.is_recurring = sharedPatch.is_recurring;

        if (Object.keys(groupPayload).length > 0) {
          const updatedGroup = await api.updateTransactionGroup(groupId, groupPayload);
          const map = new Map(updatedGroup.map(mapApiTransaction).map((tx) => [tx.id, tx]));
          transactionsCache = transactionsCache.map((tx) => map.get(tx.id) ?? tx);
        }

        const singlePayload: Record<string, unknown> = {};
        if (patch.data !== undefined) singlePayload.date = patch.data;
        if (patch.mesReferencia !== undefined) singlePayload.mesReferencia = patch.mesReferencia;
        if (patch.is_paid !== undefined) singlePayload.is_paid = patch.is_paid;
        if (Object.keys(singlePayload).length > 0) {
          const updatedSingle = mapApiTransaction(await api.updateTransaction(id, singlePayload));
          transactionsCache = transactionsCache.map((tx) => (tx.id === id ? updatedSingle : tx));
        }
        notify();
      } else {
        const payload: Record<string, unknown> = {};
        if (patch.tipo !== undefined) payload.type = patch.tipo;
        if (patch.valor !== undefined) payload.amount = patch.valor;
        if (patch.descricao !== undefined) payload.description = patch.descricao;
        if (patch.categoria !== undefined) payload.category = patch.categoria;
        if (patch.data !== undefined) payload.date = patch.data;
        if (patch.mesReferencia !== undefined) payload.mesReferencia = patch.mesReferencia;
        if (patch.account_id !== undefined) payload.account_id = patch.account_id;
        if (patch.destination_account_id !== undefined) payload.destination_account_id = patch.destination_account_id;
        if (patch.payment_method !== undefined || patch.conta !== undefined) {
          payload.payment_method = patch.payment_method !== undefined ? patch.payment_method : (patch.conta ?? null);
        }
        if (patch.contact_id !== undefined) payload.contact_id = patch.contact_id;
        if (patch.is_paid !== undefined) payload.is_paid = patch.is_paid;
        if (patch.is_recurring !== undefined) payload.is_recurring = patch.is_recurring;
        if (patch.asset_value !== undefined) payload.asset_value = patch.asset_value;

        const updated = mapApiTransaction(await api.updateTransaction(id, payload));
        transactionsCache = transactionsCache.map((tx) => (tx.id === id ? updated : tx));
        notify();
      }
    },
    () => {
      transactionsCache = snapshot;
      notify();
    },
    "Falha ao atualizar lançamento no servidor.",
  );
}

export function updateTransactionsByInstallmentGroupId(
  installmentGroupId: string,
  patch: TransactionPatch,
): Promise<boolean> {
  const snapshot = transactionsCache;
  transactionsCache = transactionsCache.map((t) =>
    t.installment_group_id === installmentGroupId ? { ...t, ...patch } : t,
  );
  notify();

  const payload: Record<string, unknown> = {};
  if (patch.descricao !== undefined) payload.description = patch.descricao;
  if (patch.valor !== undefined) payload.amount = patch.valor;
  if (patch.categoria !== undefined) payload.category = patch.categoria;
  if (patch.account_id !== undefined) payload.account_id = patch.account_id;
  if (patch.payment_method !== undefined || patch.conta !== undefined) {
    payload.payment_method = patch.payment_method !== undefined ? patch.payment_method : (patch.conta ?? null);
  }
  if (patch.contact_id !== undefined) payload.contact_id = patch.contact_id;
  if (patch.asset_value !== undefined) payload.asset_value = patch.asset_value;
  if (patch.is_recurring !== undefined) payload.is_recurring = patch.is_recurring;

  return runMutation(
    async () => {
      const rows = await api.updateTransactionGroup(installmentGroupId, payload);
      const map = new Map(rows.map(mapApiTransaction).map((tx) => [tx.id, tx]));
      transactionsCache = transactionsCache.map((tx) => map.get(tx.id) ?? tx);
      notify();
    },
    () => {
      transactionsCache = snapshot;
      notify();
    },
    "Falha ao atualizar parcelas no servidor.",
  );
}

export function deleteTransaction(id: string): Promise<boolean> {
  const snapshot = transactionsCache;
  transactionsCache = transactionsCache.filter((t) => t.id !== id);
  notify();

  return runMutation(
    () => api.deleteTransaction(id),
    () => {
      transactionsCache = snapshot;
      notify();
    },
    "Falha ao excluir lançamento no servidor.",
  );
}
export const removeTransaction = deleteTransaction;

export function removeTransactionsByInstallmentGroupId(installmentGroupId: string): Promise<boolean> {
  const snapshot = transactionsCache;
  transactionsCache = transactionsCache.filter((t) => t.installment_group_id !== installmentGroupId);
  notify();

  return runMutation(
    () => api.deleteTransactionGroup(installmentGroupId),
    () => {
      transactionsCache = snapshot;
      notify();
    },
    "Falha ao excluir grupo de parcelas no servidor.",
  );
}

export function toggleTransactionPaid(id: string): boolean {
  const tx = transactionsCache.find((t) => t.id === id);
  if (!tx) return false;
  const next = !tx.is_paid;
  void updateTransaction(id, { is_paid: next });
  return next;
}

export function setTransactionPaid(id: string, isPaid: boolean) {
  void updateTransaction(id, { is_paid: isPaid });
}

export function redatarPlano(ids: string[], primeiraData: string) {
  const rows = transactionsCache
    .filter((t) => ids.includes(t.id))
    .sort((a, b) => (a.parcela ?? 0) - (b.parcela ?? 0) || a.data.localeCompare(b.data));
  if (!rows.length || !/^\d{4}-\d{2}-\d{2}$/.test(primeiraData)) return;

  const snapshot = transactionsCache;
  const novaData = new Map(rows.map((t, i) => [t.id, addMonths(primeiraData, i)]));
  transactionsCache = transactionsCache.map((t) =>
    novaData.has(t.id)
      ? { ...t, data: novaData.get(t.id)!, mesReferencia: novaData.get(t.id)!.slice(0, 7) }
      : t,
  );
  notify();

  void runMutation(
    async () => {
      await Promise.all(
        [...novaData].map(([id, data]) =>
          api.updateTransaction(id, { date: data, mesReferencia: data.slice(0, 7) }),
        ),
      );
    },
    () => {
      transactionsCache = snapshot;
      notify();
    },
    "Falha ao redatar parcelas no servidor.",
  );
}

export function anteciparParcelas(
  groupId: string,
  count: number,
  valor: number,
  hoje: Date = new Date(),
): Promise<boolean> {
  const rows = transactionsCache
    .filter((t) => t.installment_group_id === groupId)
    .sort((a, b) => (a.parcela ?? 0) - (b.parcela ?? 0) || a.data.localeCompare(b.data));
  if (!rows.length) return Promise.resolve(false);

  const targetCount = Math.max(0, Math.min(Math.round(count), rows.length));
  if (!targetCount) return Promise.resolve(true);

  const snapshot = transactionsCache;
  const targetIds = new Set(rows.slice(-targetCount).map((t) => t.id));
  const targetDate = hojeLocal(hoje);
  const newValor = Number.isFinite(valor) ? valor : undefined;

  transactionsCache = transactionsCache.map((t) => {
    if (!targetIds.has(t.id)) return t;
    const acc = t.account_id ? getTransactionAccount(t.account_id) : undefined;
    return {
      ...t,
      data: targetDate,
      mesReferencia: computeTransactionMesReferencia(targetDate, acc?.type, acc?.closing_day ?? 5),
      valor: newValor ?? t.valor,
    };
  });
  notify();

  return runMutation(
    async () => {
      const updated = await api.advanceTransactionGroup(groupId, {
        count: targetCount,
        amount: newValor ?? rows[0].valor,
        date: targetDate,
      });
      const map = new Map(updated.map(mapApiTransaction).map((tx) => [tx.id, tx]));
      transactionsCache = transactionsCache.map((tx) => map.get(tx.id) ?? tx);
      notify();
    },
    () => {
      transactionsCache = snapshot;
      notify();
    },
    "Falha ao antecipar parcelas no servidor.",
  );
}

export function cancelarRenovacaoAssinatura(idOrTxOrDesc: string | Transaction): boolean {
  const target =
    typeof idOrTxOrDesc === "string"
      ? transactionsCache.find((t) => t.id === idOrTxOrDesc) ??
        transactionsCache.find(
          (t) =>
            t.categoria === "Assinatura / Fixo" &&
            t.descricao.trim().toLowerCase() === idOrTxOrDesc.trim().toLowerCase(),
        )
      : idOrTxOrDesc;
  if (!target) return false;
  const targetDesc = target.descricao.trim().toLowerCase();
  const matches = transactionsCache
    .filter((t) => t.categoria === "Assinatura / Fixo" && t.descricao.trim().toLowerCase() === targetDesc)
    .sort((a, b) => b.data.localeCompare(a.data));
  const latest = matches[0] ?? target;
  void updateTransaction(latest.id, { is_recurring: false });
  return true;
}

export function reativarRenovacaoAssinatura(idOrTxOrDesc: string | Transaction): boolean {
  const target =
    typeof idOrTxOrDesc === "string"
      ? transactionsCache.find((t) => t.id === idOrTxOrDesc) ??
        transactionsCache.find(
          (t) =>
            t.categoria === "Assinatura / Fixo" &&
            t.descricao.trim().toLowerCase() === idOrTxOrDesc.trim().toLowerCase(),
        )
      : idOrTxOrDesc;
  if (!target) return false;
  const targetDesc = target.descricao.trim().toLowerCase();
  const matches = transactionsCache
    .filter((t) => t.categoria === "Assinatura / Fixo" && t.descricao.trim().toLowerCase() === targetDesc)
    .sort((a, b) => b.data.localeCompare(a.data));
  const latest = matches[0] ?? target;
  void updateTransaction(latest.id, { is_recurring: true });
  return true;
}

// ---------------------------------------------------------------------------
// Contacts CRUD
// ---------------------------------------------------------------------------
export function upsertContact(name: string, id?: string): string {
  const normalizedName = name.trim().replace(/\s+/g, " ");
  const duplicate = contactsCache.find(
    (c) => c.name.toLocaleLowerCase("pt-BR") === normalizedName.toLocaleLowerCase("pt-BR"),
  );
  if (duplicate && duplicate.id !== id) return duplicate.id;

  const snapshot = contactsCache;
  if (id && contactsCache.some((c) => c.id === id)) {
    contactsCache = contactsCache.map((c) => (c.id === id ? { ...c, name: normalizedName } : c));
    notify();
    void runMutation(
      () => api.updateContact(id, { name: normalizedName }),
      () => {
        contactsCache = snapshot;
        notify();
      },
      "Falha ao atualizar contato.",
    );
    return id;
  }

  const targetId = id ?? genId();
  contactsCache = [...contactsCache, { id: targetId, name: normalizedName }];
  notify();
  void runMutation(
    () => api.createContact({ id: targetId, name: normalizedName }),
    () => {
      contactsCache = snapshot;
      notify();
    },
    "Falha ao criar contato.",
  );
  return targetId;
}

export function deleteContact(id: string): boolean {
  if (transactionsCache.some((t) => t.contact_id === id)) return false;
  const snapshot = contactsCache;
  contactsCache = contactsCache.filter((c) => c.id !== id);
  notify();
  void runMutation(
    () => api.deleteContact(id),
    () => {
      contactsCache = snapshot;
      notify();
    },
    "Falha ao excluir contato.",
  );
  return true;
}

// ---------------------------------------------------------------------------
// Cards CRUD
// ---------------------------------------------------------------------------
export function upsertCard(c: Omit<Cartao, "id"> & { id?: string }): string {
  const snapshot = cardsCache;
  const isEdit = Boolean(c.id && cardsCache.some((x) => x.id === c.id));
  const id = c.id ?? genId();
  const nextCard: Cartao = {
    id,
    nome: c.nome.trim(),
    limite: Number(c.limite) || 0,
    fechamento: Number(c.fechamento) || 5,
    vencimento: Number(c.vencimento) || 12,
  };

  cardsCache = isEdit
    ? cardsCache.map((x) => (x.id === id ? nextCard : x))
    : [...cardsCache, nextCard];
  rebuildAccountDerivations();
  notify();

  void runMutation(
    async () => {
      if (isEdit) {
        await api.updateAccount(id, {
          name: nextCard.nome,
          type: "CREDIT_CARD",
          closing_day: nextCard.fechamento,
          due_day: nextCard.vencimento,
          credit_limit: nextCard.limite,
        });
      } else {
        await api.createAccount({
          id,
          name: nextCard.nome,
          type: "CREDIT_CARD",
          closing_day: nextCard.fechamento,
          due_day: nextCard.vencimento,
          credit_limit: nextCard.limite,
        });
      }
    },
    () => {
      cardsCache = snapshot;
      rebuildAccountDerivations();
      notify();
    },
    "Falha ao salvar cartão no servidor.",
  );

  return id;
}

export function deleteCard(id: string): boolean {
  if (transactionsCache.some((t) => t.account_id === id || t.destination_account_id === id)) {
    return false;
  }
  const snapshot = cardsCache;
  cardsCache = cardsCache.filter((c) => c.id !== id);
  rebuildAccountDerivations();
  notify();
  void runMutation(
    () => api.deleteAccount(id),
    () => {
      cardsCache = snapshot;
      rebuildAccountDerivations();
      notify();
    },
    "Falha ao excluir cartão no servidor.",
  );
  return true;
}

// ---------------------------------------------------------------------------
// Bank Accounts CRUD
// ---------------------------------------------------------------------------
export function upsertBankAccount(account: Omit<ContaBancaria, "id"> & { id?: string }): string {
  const snapshot = bankAccountsCache;
  const isEdit = Boolean(account.id && bankAccountsCache.some((x) => x.id === account.id));
  const id = account.id ?? genId();
  const nextAccount: ContaBancaria = {
    id,
    nome: account.nome.trim(),
    instituicao: account.instituicao?.trim() ?? "",
    tipo: account.tipo || "corrente",
    saldoInicial: Number(account.saldoInicial) || 0,
  };

  bankAccountsCache = isEdit
    ? bankAccountsCache.map((x) => (x.id === id ? nextAccount : x))
    : [...bankAccountsCache, nextAccount];
  rebuildAccountDerivations();
  notify();

  void runMutation(
    async () => {
      if (isEdit) {
        await api.updateAccount(id, {
          name: nextAccount.nome,
          type: "CHECKING_ACCOUNT",
          institution: nextAccount.instituicao,
          bank_type: nextAccount.tipo,
          initial_balance: nextAccount.saldoInicial,
        });
      } else {
        await api.createAccount({
          id,
          name: nextAccount.nome,
          type: "CHECKING_ACCOUNT",
          institution: nextAccount.instituicao,
          bank_type: nextAccount.tipo,
          initial_balance: nextAccount.saldoInicial,
        });
      }
    },
    () => {
      bankAccountsCache = snapshot;
      rebuildAccountDerivations();
      notify();
    },
    "Falha ao salvar conta bancária no servidor.",
  );

  return id;
}

export function deleteBankAccount(id: string): boolean {
  if (
    transactionsCache.some((t) => t.account_id === id || t.destination_account_id === id) ||
    pocketsCache.some((p) => p.contaBancariaId === id)
  ) {
    return false;
  }
  const snapshot = bankAccountsCache;
  bankAccountsCache = bankAccountsCache.filter((b) => b.id !== id);
  rebuildAccountDerivations();
  notify();
  void runMutation(
    () => api.deleteAccount(id),
    () => {
      bankAccountsCache = snapshot;
      rebuildAccountDerivations();
      notify();
    },
    "Falha ao excluir conta bancária no servidor.",
  );
  return true;
}

/** Matches strictly by (type + name) so a bank account and a card with the same name never collide. */
export function upsertTransactionAccount(name: string, type: TransactionAccountType): string | null {
  const normalizedName = name.trim().replace(/\s+/g, " ");
  if (!normalizedName) return null;
  const match = transactionAccountsCache.find(
    (account) => account.type === type && account.name.toLowerCase() === normalizedName.toLowerCase(),
  );
  if (match) return match.id;

  if (type === "CREDIT_CARD") {
    return upsertCard({ nome: normalizedName, limite: 5000, fechamento: 5, vencimento: 12 });
  }
  return upsertBankAccount({ nome: normalizedName, instituicao: normalizedName, tipo: "corrente", saldoInicial: 0 });
}

// ---------------------------------------------------------------------------
// Caixinhas (Pockets) CRUD
// ---------------------------------------------------------------------------
export function upsertCaixinha(pocket: Omit<Caixinha, "id"> & { id?: string }): string {
  const snapshot = pocketsCache;
  const isEdit = Boolean(pocket.id && pocketsCache.some((p) => p.id === pocket.id));
  const id = pocket.id ?? genId();
  const nextPocket: Caixinha = {
    id,
    contaBancariaId: pocket.contaBancariaId,
    nome: pocket.nome.trim(),
    saldo: Number(pocket.saldo) || 0,
  };

  pocketsCache = isEdit
    ? pocketsCache.map((p) => (p.id === id ? nextPocket : p))
    : [...pocketsCache, nextPocket];
  notify();

  void runMutation(
    async () => {
      if (isEdit) {
        await api.updatePocket(id, {
          account_id: nextPocket.contaBancariaId,
          name: nextPocket.nome,
          balance: nextPocket.saldo,
        });
      } else {
        await api.createPocket({
          id,
          account_id: nextPocket.contaBancariaId,
          name: nextPocket.nome,
          balance: nextPocket.saldo,
        });
      }
    },
    () => {
      pocketsCache = snapshot;
      notify();
    },
    "Falha ao salvar caixinha no servidor.",
  );

  return id;
}

export function deleteCaixinha(id: string): void {
  const snapshot = pocketsCache;
  pocketsCache = pocketsCache.filter((p) => p.id !== id);
  notify();
  void runMutation(
    () => api.deletePocket(id),
    () => {
      pocketsCache = snapshot;
      notify();
    },
    "Falha ao excluir caixinha no servidor.",
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export function updateSettings(patch: Partial<FinanceSettings>): Promise<boolean> {
  const snapshot = settingsCache;
  const next: FinanceSettings = { ...settingsCache, ...patch };
  if (next.monthly_spending_limit !== undefined && (!Number.isFinite(next.monthly_spending_limit) || next.monthly_spending_limit <= 0)) {
    return Promise.resolve(false);
  }
  settingsCache = next;
  notify();
  return runMutation(
    () => api.updateSettings(patch),
    () => {
      settingsCache = snapshot;
      notify();
    },
    "Falha ao salvar configurações no servidor.",
  );
}

export function updateMonthlySpendingLimit(limit: number): boolean {
  if (!Number.isFinite(limit) || limit <= 0) return false;
  void updateSettings({ monthly_spending_limit: limit });
  return true;
}

// ---------------------------------------------------------------------------
// Pure financial calculations
// ---------------------------------------------------------------------------
export const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Saldo realizado da conta bancária:
 * saldoInicial + receitas - despesas - transferências saindo + transferências entrando
 * Considera apenas lançamentos com data <= hoje (data local).
 */
export function saldoDaConta(
  account: ContaBancaria,
  transactions: Transaction[],
  hoje: string = hojeLocal(),
): number {
  let balance = Number(account.saldoInicial) || 0;
  for (const t of transactions) {
    if (t.data > hoje) continue;
    if (t.tipo === "transferencia") {
      if (t.account_id === account.id) balance -= Number(t.valor);
      if (t.destination_account_id === account.id) balance += Number(t.valor);
    } else if (t.account_id === account.id) {
      if (t.tipo === "receita") balance += Number(t.valor);
      else balance -= Number(t.valor);
    }
  }
  return balance;
}

/** Saldo previsto da conta bancária considerando todas as datas (passadas e futuras). */
export function saldoPrevistoDaConta(account: ContaBancaria, transactions: Transaction[]): number {
  let balance = Number(account.saldoInicial) || 0;
  for (const t of transactions) {
    if (t.tipo === "transferencia") {
      if (t.account_id === account.id) balance -= Number(t.valor);
      if (t.destination_account_id === account.id) balance += Number(t.valor);
    } else if (t.account_id === account.id) {
      if (t.tipo === "receita") balance += Number(t.valor);
      else balance -= Number(t.valor);
    }
  }
  return balance;
}

export function saldoTotalComCaixinhas(accountBalance: number, pockets: Caixinha[]) {
  return accountBalance + pockets.reduce((total, pocket) => total + pocket.saldo, 0);
}

/** Used limit = open invoice + all future installments on this card. */
export function limiteUsado(c: Cartao, txs: Transaction[], cards: Cartao[] = cardsCache, hoje = new Date()) {
  const aberta = faturaAberta(c, hoje);
  return txs
    .filter((t) => cartaoSelecionado(t, c.id, cards) && t.tipo === "despesa" && faturaDe(t, c) >= aberta)
    .reduce((s, t) => s + t.valor, 0);
}

export function totalAReceberGeral(
  contacts?: Contact[] | Contact | null,
  transactions: Transaction[] = transactionsCache,
): number {
  if (contacts && !Array.isArray(contacts)) {
    return transactions
      .filter((t) => t.tipo === "despesa" && t.contact_id === contacts.id && !t.is_paid)
      .reduce((sum, t) => sum + Number(t.valor), 0);
  }
  return transactions
    .filter((t) => t.tipo === "despesa" && (Boolean(t.contact_id) || t.expense_owner === "Terceiros") && !t.is_paid)
    .reduce((sum, t) => sum + Number(t.valor), 0);
}

export function totalAReceberMes(
  contacts: Contact[] | Contact,
  transactions: Transaction[],
  mes: string = mesAtualLocal(),
): number {
  const list = Array.isArray(contacts) ? contacts : [contacts];
  const contactIds = new Set(list.map((c) => c.id));
  return transactions
    .filter(
      (t) =>
        t.tipo === "despesa" &&
        Boolean(t.contact_id) &&
        contactIds.has(t.contact_id!) &&
        (t.mesReferencia || t.data.slice(0, 7)) === mes &&
        !t.is_paid,
    )
    .reduce((sum, t) => sum + t.valor, 0);
}

export function totalAReceber(contacts: Contact[], transactions: Transaction[]) {
  return totalAReceberGeral(contacts, transactions);
}

export interface LongTermPlanSummary {
  parcelaAtual: number;
  totalParcelas: number;
  valorParcela: number;
  totalPago: number;
  saldoDevedor: number;
  percentualConcluido: number;
}

export function resumirPlanoLongoPrazo(transactions: Transaction[], hoje = new Date()): LongTermPlanSummary {
  const sorted = [...transactions].sort((a, b) => (a.parcela ?? 0) - (b.parcela ?? 0));
  const firstInstallment = sorted[0]?.parcelaInicial ?? sorted[0]?.parcela ?? 1;
  const totalParcelas = Math.max(1, ...sorted.map((t) => t.totalParcelas ?? 1));
  const valorParcela = sorted[0]?.valor ?? 0;
  const hojeIso = hojeLocal(hoje);
  const datedInstallments = sorted.filter((t) => t.data <= hojeIso || t.is_paid === true).length;
  const parcelaAtual = Math.min(totalParcelas, firstInstallment - 1 + datedInstallments);
  const totalPago = parcelaAtual * valorParcela;
  const saldoDevedor = Math.max(0, (totalParcelas - parcelaAtual) * valorParcela);

  return {
    parcelaAtual,
    totalParcelas,
    valorParcela,
    totalPago,
    saldoDevedor,
    percentualConcluido: Math.round((parcelaAtual / totalParcelas) * 100),
  };
}

/**
 * Saldo Atual = (receitas realizadas) - (despesas pessoais realizadas).
 * Transferências e despesas de terceiros (contact_id) NUNCA afetam o saldo mensal.
 */
export function calcularSaldoAtual(transactions: Transaction[], hojeIso: string = hojeLocal()): number {
  return transactions
    .filter((t) => t.tipo !== "transferencia" && t.data <= hojeIso && !(t.tipo === "despesa" && t.contact_id))
    .reduce((sum, t) => sum + (t.tipo === "receita" ? t.valor : -t.valor), 0);
}

export function mesReferenciaDe(t: Transaction): string {
  if (t.mesReferencia) return t.mesReferencia;
  const account = t.account_id ? getTransactionAccount(t.account_id) : undefined;
  if (t.tipo !== "transferencia" && account?.type === "CREDIT_CARD") {
    const card = cardsCache.find((c) => c.id === t.account_id);
    const closingDay = account.closing_day ?? card?.fechamento ?? 5;
    return computeTransactionMesReferencia(t.data, "CREDIT_CARD", closingDay);
  }
  return t.data ? t.data.slice(0, 7) : mesAtualLocal();
}

export function transacoesDoMes(transactions: Transaction[], mes: string): Transaction[] {
  return transactions.filter((t) => mesReferenciaDe(t) === mes);
}

export function agruparPorDia(transactions: Transaction[]): { data: string; items: Transaction[] }[] {
  const map = new Map<string, Transaction[]>();
  for (const t of transactions) {
    const list = map.get(t.data);
    if (list) list.push(t);
    else map.set(t.data, [t]);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([data, items]) => ({ data, items }));
}

export function resumoMensal(transactions: Transaction[]) {
  const entradas = transactions.filter((t) => t.tipo === "receita").reduce((s, t) => s + t.valor, 0);
  const saidas = transactions.filter((t) => t.tipo === "despesa").reduce((s, t) => s + t.valor, 0);
  return { entradas, saidas, balanco: entradas - saidas };
}

export function resumoMensalSeparado(transactions: Transaction[]) {
  const gastos = transactions.filter((t) => t.tipo === "despesa" && !t.contact_id).reduce((s, t) => s + t.valor, 0);
  const aReceber = transactions.filter((t) => t.tipo === "despesa" && !!t.contact_id && !t.is_paid).reduce((s, t) => s + t.valor, 0);
  const repasseTerceiros = transactions.filter((t) => t.tipo === "despesa" && !!t.contact_id).reduce((s, t) => s + t.valor, 0);
  const totalGasto = gastos + repasseTerceiros;
  const entradas = transactions.filter((t) => t.tipo === "receita").reduce((s, t) => s + t.valor, 0);
  return { gastos, aReceber, repasseTerceiros, totalGasto, entradas };
}

// ---------------------------------------------------------------------------
// Summary hooks (SQL aggregated)
// ---------------------------------------------------------------------------
export function useDashboardSummary(month = mesAtualLocal()) {
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchSummary = useCallback(async () => {
    try {
      setLoading(true);
      const data = await api.getDashboardSummary(month);
      setSummary(data);
    } catch {
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary]);

  useEffect(() => {
    const listener = () => {
      void fetchSummary();
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [fetchSummary]);

  return { summary, loading, refetch: fetchSummary };
}

export function useThirdPartySummary(month = mesAtualLocal()) {
  const [summary, setSummary] = useState<ThirdPartySummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchSummary = useCallback(async () => {
    try {
      setLoading(true);
      const data = await api.getThirdPartySummary(month);
      setSummary(data);
    } catch {
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary]);

  useEffect(() => {
    const listener = () => {
      void fetchSummary();
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [fetchSummary]);

  return { summary, loading, refetch: fetchSummary };
}

// ---------------------------------------------------------------------------
// Reset (Danger Zone)
// ---------------------------------------------------------------------------
export async function zerarAplicativo(): Promise<boolean> {
  let ok = true;
  if (typeof window !== "undefined") {
    try {
      await api.resetDatabase();
    } catch (err) {
      ok = false;
      recordError(err, "Falha ao zerar banco de dados SQLite.");
    }
    clearLegacyLocalStorage();
  }

  transactionsCache = [];
  contactsCache = [];
  cardsCache = [];
  bankAccountsCache = [];
  pocketsCache = [];
  settingsCache = { ...DEFAULT_SETTINGS };
  rebuildAccountDerivations();
  notify();

  return ok;
}

export const clearAllData = zerarAplicativo;
