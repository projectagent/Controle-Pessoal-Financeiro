let apiBaseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3001';

export function getApiBaseUrl(): string {
  return apiBaseUrl;
}

export function setApiBaseUrl(url: string) {
  apiBaseUrl = url.replace(/\/+$/, '');
}

export interface ApiAccount {
  id: string;
  name: string;
  type: 'CREDIT_CARD' | 'CHECKING_ACCOUNT';
  closing_day?: number;
  due_day?: number;
  credit_limit?: number;
  institution?: string;
  bank_type?: 'corrente' | 'poupanca' | 'dinheiro';
  initial_balance?: number;
}

export interface ApiPocket {
  id: string;
  account_id: string;
  name: string;
  balance: number;
}

export interface ApiContact {
  id: string;
  name: string;
}

export type ApiTxType = 'despesa' | 'receita' | 'transferencia';

export interface ApiTransaction {
  id: string;
  type: ApiTxType;
  amount: number;
  description: string;
  category: string;
  date: string;
  mesReferencia?: string | null;
  is_recurring: boolean;
  is_paid: boolean;
  current_installment?: number | null;
  total_installments?: number | null;
  installment_start?: number | null;
  asset_value?: number | null;
  installment_group_id?: string | null;
  account_id?: string | null;
  destination_account_id?: string | null;
  payment_method?: string | null;
  contact_id?: string | null;
  // Aliases for component convenience:
  tipo: ApiTxType;
  valor: number;
  descricao: string;
  categoria: string;
  data: string;
  conta?: string;
  parcela?: number;
  totalParcelas?: number;
  parcelaInicial?: number;
  valorBem?: number;
  grupoParcelasId?: string;
  expense_owner: 'Terceiros' | 'Próprio';
}

export interface ApiSettings {
  monthly_spending_limit: number;
  [key: string]: unknown;
}

export interface DashboardSummaryResponse {
  month: string;
  current_balance: number;
  total_income_all_time: number;
  total_expenses_all_time: number;
  total_cartao?: number;
  total_debito_contas?: number;
  monthly: {
    personal_expenses: number;
    total_cartao?: number;
    total_debito_contas?: number;
    third_party_pending: number;
    third_party_total: number;
    total_expenses: number;
    total_income: number;
    balance: number;
  };
  categories: Array<{
    categoria: string;
    category?: string;
    total: number;
  }>;
  history: Array<{
    month: string;
    income: number;
    expense: number;
  }>;
}

export interface ThirdPartyContactSummary {
  id: string;
  name: string;
  total_a_receber_geral: number;
  total_a_receber_mes: number;
  total_pago_historico: number;
  total_geral: number;
  total_transacoes: number;
}

export interface ThirdPartySummaryResponse {
  month: string;
  total_a_receber_geral: number;
  total_a_receber_mes: number;
  contacts: ThirdPartyContactSummary[];
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const url = `${apiBaseUrl}${path}`;
  const response = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    let message = errorBody || response.statusText;
    try {
      const parsed = JSON.parse(errorBody);
      if (parsed?.error) message = parsed.error;
    } catch {
      // keep raw text
    }
    throw new ApiError(response.status, `API error ${response.status}: ${message}`);
  }

  return response.json();
}

export const api = {
  // Health
  async health(): Promise<{ status: string; time: string }> {
    return request<{ status: string; time: string }>('/api/health');
  },

  // Accounts
  async getAccounts(): Promise<ApiAccount[]> {
    return request<ApiAccount[]>('/api/accounts');
  },
  async createAccount(account: {
    id?: string;
    name: string;
    type: 'CREDIT_CARD' | 'CHECKING_ACCOUNT';
    closing_day?: number;
    due_day?: number;
    credit_limit?: number;
    institution?: string;
    bank_type?: 'corrente' | 'poupanca' | 'dinheiro';
    initial_balance?: number;
  }): Promise<ApiAccount> {
    return request<ApiAccount>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(account),
    });
  },
  async updateAccount(id: string, account: Partial<ApiAccount>): Promise<ApiAccount> {
    return request<ApiAccount>(`/api/accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(account),
    });
  },
  async deleteAccount(id: string): Promise<{ success: boolean; id: string }> {
    return request<{ success: boolean; id: string }>(`/api/accounts/${id}`, {
      method: 'DELETE',
    });
  },

  // Pockets (Caixinhas)
  async getPockets(accountId?: string): Promise<ApiPocket[]> {
    const qs = accountId ? `?account_id=${encodeURIComponent(accountId)}` : '';
    return request<ApiPocket[]>(`/api/pockets${qs}`);
  },
  async createPocket(pocket: { id?: string; account_id: string; name: string; balance: number }): Promise<ApiPocket> {
    return request<ApiPocket>('/api/pockets', {
      method: 'POST',
      body: JSON.stringify(pocket),
    });
  },
  async updatePocket(id: string, pocket: Partial<Omit<ApiPocket, 'id'>>): Promise<ApiPocket> {
    return request<ApiPocket>(`/api/pockets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(pocket),
    });
  },
  async deletePocket(id: string): Promise<{ success: boolean; id: string }> {
    return request<{ success: boolean; id: string }>(`/api/pockets/${id}`, {
      method: 'DELETE',
    });
  },

  // Settings
  async getSettings(): Promise<ApiSettings> {
    return request<ApiSettings>('/api/settings');
  },
  async updateSettings(patch: Partial<ApiSettings>): Promise<ApiSettings> {
    return request<ApiSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  // Contacts
  async getContacts(): Promise<ApiContact[]> {
    return request<ApiContact[]>('/api/contacts');
  },
  async createContact(contact: { id?: string; name: string }): Promise<ApiContact> {
    return request<ApiContact>('/api/contacts', {
      method: 'POST',
      body: JSON.stringify(contact),
    });
  },
  async updateContact(id: string, contact: { name: string }): Promise<ApiContact> {
    return request<ApiContact>(`/api/contacts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(contact),
    });
  },
  async deleteContact(id: string): Promise<{ success: boolean; id: string }> {
    return request<{ success: boolean; id: string }>(`/api/contacts/${id}`, {
      method: 'DELETE',
    });
  },

  // Transactions
  async getTransactions(params?: {
    month?: string;
    contact_id?: string;
    account_id?: string;
    category?: string;
    type?: ApiTxType;
    is_paid?: number;
  }): Promise<ApiTransaction[]> {
    const query = new URLSearchParams();
    if (params?.month) query.set('month', params.month);
    if (params?.contact_id) query.set('contact_id', params.contact_id);
    if (params?.account_id) query.set('account_id', params.account_id);
    if (params?.category) query.set('category', params.category);
    if (params?.type) query.set('type', params.type);
    if (params?.is_paid !== undefined) query.set('is_paid', String(params.is_paid));
    const qs = query.toString();
    return request<ApiTransaction[]>(`/api/transactions${qs ? `?${qs}` : ''}`);
  },

  async createTransactions(items: Record<string, unknown>[] | Record<string, unknown>): Promise<ApiTransaction | ApiTransaction[]> {
    return request<ApiTransaction | ApiTransaction[]>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify(items),
    });
  },

  async updateTransaction(id: string, patch: Record<string, unknown>): Promise<ApiTransaction> {
    return request<ApiTransaction>(`/api/transactions/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  async deleteTransaction(id: string): Promise<{ success: boolean; id: string }> {
    return request<{ success: boolean; id: string }>(`/api/transactions/${id}`, {
      method: 'DELETE',
    });
  },

  async updateTransactionGroup(groupId: string, patch: Record<string, unknown>): Promise<ApiTransaction[]> {
    return request<ApiTransaction[]>(`/api/transactions/group/${encodeURIComponent(groupId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  async advanceTransactionGroup(
    groupId: string,
    payload: { count: number; amount: number; date: string }
  ): Promise<ApiTransaction[]> {
    return request<ApiTransaction[]>(`/api/transactions/group/${encodeURIComponent(groupId)}/advance`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async deleteTransactionGroup(groupId: string): Promise<{ success: boolean; changes: number }> {
    return request<{ success: boolean; changes: number }>(`/api/transactions/group/${encodeURIComponent(groupId)}`, {
      method: 'DELETE',
    });
  },

  async togglePaid(id: string): Promise<ApiTransaction> {
    return request<ApiTransaction>(`/api/transactions/${id}/toggle-paid`, {
      method: 'PATCH',
    });
  },

  async toggleRecurring(id: string): Promise<ApiTransaction> {
    return request<ApiTransaction>(`/api/transactions/${id}/toggle-recurring`, {
      method: 'PATCH',
    });
  },

  async processRecurring(targetDate?: string): Promise<{ success: boolean; processedCount: number; items: ApiTransaction[] }> {
    return request<{ success: boolean; processedCount: number; items: ApiTransaction[] }>(
      '/api/transactions/process-recurring',
      {
        method: 'POST',
        body: targetDate ? JSON.stringify({ targetDate }) : undefined,
      }
    );
  },

  // Dedicated SQL aggregated summaries
  async getDashboardSummary(month?: string): Promise<DashboardSummaryResponse> {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    return request<DashboardSummaryResponse>(`/api/dashboard/summary${qs}`);
  },

  async getThirdPartySummary(month?: string): Promise<ThirdPartySummaryResponse> {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    return request<ThirdPartySummaryResponse>(`/api/third-party/summary${qs}`);
  },

  // Reset database (Danger Zone)
  async resetDatabase(): Promise<{ success: boolean; message: string }> {
    return request<{ success: boolean; message: string }>('/api/database/reset', {
      method: 'DELETE',
    });
  },
};
