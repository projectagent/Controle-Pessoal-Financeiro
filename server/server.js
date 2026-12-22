import express from 'express';
import cors from 'cors';
import sqlite3 from 'sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultDbPath = path.resolve(__dirname, '../database.sqlite');
const PORT = process.env.PORT || 3001;

const pad = (n) => String(n).padStart(2, '0');

export function localDateIso(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function localMonthIso(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function parseLocalDate(raw) {
  if (!raw) return new Date();
  if (raw instanceof Date) return raw;
  const s = String(raw).slice(0, 10);
  const parts = s.split('-').map(Number);
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  return new Date(raw);
}

export function computeMesReferencia(dateStr, accountType, closingDay, explicitMes) {
  if (accountType === 'CREDIT_CARD') {
    const rawDate = (dateStr || localDateIso()).slice(0, 10);
    const [year, month, day] = rawDate.split('-').map(Number);
    const closing = Number(closingDay) || 5;
    if (day >= closing) {
      const dt = new Date(year, month, 1);
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}`;
    } else {
      return `${year}-${pad(month)}`;
    }
  }
  return explicitMes || (dateStr ? dateStr.slice(0, 7) : localMonthIso());
}

export function serializeAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    closing_day: row.closing_day != null ? Number(row.closing_day) : 5,
    due_day: row.due_day != null ? Number(row.due_day) : 12,
    credit_limit: row.credit_limit != null ? Number(row.credit_limit) : 0,
    institution: row.institution ?? '',
    bank_type: row.bank_type || 'corrente',
    initial_balance: row.initial_balance != null ? Number(row.initial_balance) : 0,
  };
}

export function serializePocket(row) {
  if (!row) return null;
  return {
    id: row.id,
    account_id: row.account_id,
    name: row.name,
    balance: row.balance != null ? Number(row.balance) : 0,
  };
}

export function serializeTransaction(row) {
  if (!row) return null;
  const paymentMethod = row.payment_method || null;
  return {
    id: row.id,
    type: row.type,
    amount: Number(row.amount),
    description: row.description,
    category: row.category,
    date: row.date,
    mesReferencia: row.mesReferencia || (row.date ? row.date.slice(0, 7) : null),
    is_recurring: Boolean(row.is_recurring),
    is_paid: Boolean(row.is_paid),
    current_installment: row.current_installment != null ? Number(row.current_installment) : null,
    total_installments: row.total_installments != null ? Number(row.total_installments) : null,
    installment_start: row.installment_start != null ? Number(row.installment_start) : null,
    asset_value: row.asset_value != null ? Number(row.asset_value) : null,
    installment_group_id: row.installment_group_id || null,
    account_id: row.account_id || null,
    destination_account_id: row.destination_account_id || null,
    payment_method: paymentMethod,
    contact_id: row.contact_id || null,
    // Frontend compatibility aliases:
    tipo: row.type,
    valor: Number(row.amount),
    descricao: row.description,
    categoria: row.category,
    data: row.date,
    conta: paymentMethod || undefined,
    parcela: row.current_installment != null ? Number(row.current_installment) : undefined,
    totalParcelas: row.total_installments != null ? Number(row.total_installments) : undefined,
    parcelaInicial: row.installment_start != null ? Number(row.installment_start) : undefined,
    valorBem: row.asset_value != null ? Number(row.asset_value) : undefined,
    grupoParcelasId: row.installment_group_id || undefined,
    expense_owner: row.contact_id ? 'Terceiros' : 'Próprio',
  };
}

function normalizeNullableNumber(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function normalizeTransactionInput(body) {
  const type = body.type || body.tipo || 'despesa';
  const rawPaymentMethod = body.payment_method !== undefined ? body.payment_method : body.conta;
  return {
    id: body.id || Math.random().toString(36).slice(2) + Date.now().toString(36),
    type,
    amount: Number(body.amount ?? body.valor ?? 0),
    description: String(body.description ?? body.descricao ?? '').trim(),
    category: body.category || body.categoria || (type === 'transferencia' ? 'Transferência' : 'Outros'),
    date: (body.date || body.data || localDateIso()).slice(0, 10),
    mesReferencia: body.mesReferencia || body.mes_referencia || null,
    is_recurring: body.is_recurring ? 1 : 0,
    is_paid: body.is_paid ? 1 : 0,
    current_installment: normalizeNullableNumber(body.current_installment ?? body.parcela),
    total_installments: normalizeNullableNumber(body.total_installments ?? body.totalParcelas),
    installment_start: normalizeNullableNumber(body.installment_start ?? body.parcelaInicial),
    asset_value: normalizeNullableNumber(body.asset_value ?? body.valorBem),
    installment_group_id: body.installment_group_id || body.grupoParcelasId || null,
    account_id: body.account_id || null,
    destination_account_id: body.destination_account_id || null,
    payment_method: rawPaymentMethod ? String(rawPaymentMethod).trim() : null,
    contact_id: type === 'transferencia' ? null : (body.contact_id || null),
  };
}

const DEFAULT_SETTINGS = {
  monthly_spending_limit: 2000,
};

function parseSettingValue(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function createApp(options = {}) {
  const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  const targetDbPath = options.dbPath ?? (options.db ? null : (isTest ? ':memory:' : defaultDbPath));
  const silent = Boolean(options.silent);

  const db = options.db ?? new sqlite3.Database(targetDbPath, (err) => {
    if (err) {
      if (!silent) console.error('Failed to open database at', targetDbPath, err);
    } else {
      if (!silent) console.log(`Connected to SQLite database at: ${targetDbPath}`);
    }
  });

  function runAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
      db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve(this);
      });
    });
  }

  function allAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
      db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });
  }

  function getAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
      db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  }

  function closeDatabase() {
    return new Promise((resolve, reject) => {
      db.close((err) => (err ? reject(err) : resolve()));
    });
  }

  async function ensureColumn(table, column, definition) {
    const cols = await allAsync(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === column)) {
      await runAsync(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  async function initDatabase() {
    await runAsync('PRAGMA foreign_keys = ON;');

    await runAsync(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('CREDIT_CARD', 'CHECKING_ACCOUNT')),
        closing_day INTEGER DEFAULT 5,
        due_day INTEGER DEFAULT 12,
        credit_limit REAL DEFAULT 0,
        institution TEXT DEFAULT '',
        bank_type TEXT DEFAULT 'corrente',
        initial_balance REAL DEFAULT 0
      )
    `);

    await runAsync(`
      CREATE TABLE IF NOT EXISTS contacts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      )
    `);

    await runAsync(`
      CREATE TABLE IF NOT EXISTS pockets (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        name TEXT NOT NULL,
        balance REAL NOT NULL DEFAULT 0
      )
    `);

    await runAsync(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);

    await runAsync(`
      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        amount REAL NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        date TEXT NOT NULL,
        mesReferencia TEXT,
        is_recurring INTEGER DEFAULT 0,
        is_paid INTEGER DEFAULT 0,
        current_installment INTEGER,
        total_installments INTEGER,
        installment_start INTEGER,
        asset_value REAL,
        installment_group_id TEXT,
        account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
        destination_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
        payment_method TEXT,
        contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL
      )
    `);

    // Idempotent migrations for existing databases
    await ensureColumn('accounts', 'closing_day', 'INTEGER DEFAULT 5');
    await ensureColumn('accounts', 'due_day', 'INTEGER DEFAULT 12');
    await ensureColumn('accounts', 'credit_limit', 'REAL DEFAULT 0');
    await ensureColumn('accounts', 'institution', "TEXT DEFAULT ''");
    await ensureColumn('accounts', 'bank_type', "TEXT DEFAULT 'corrente'");
    await ensureColumn('accounts', 'initial_balance', 'REAL DEFAULT 0');

    await ensureColumn('transactions', 'mesReferencia', 'TEXT');
    await ensureColumn('transactions', 'installment_start', 'INTEGER');
    await ensureColumn('transactions', 'destination_account_id', 'TEXT REFERENCES accounts(id) ON DELETE SET NULL');
    await ensureColumn('transactions', 'payment_method', 'TEXT');

    // Retroactive migration for mesReferencia
    const pendingMigration = await allAsync(`
      SELECT t.id, t.date, t.account_id, a.type AS account_type, COALESCE(a.closing_day, 5) AS closing_day
      FROM transactions t
      LEFT JOIN accounts a ON t.account_id = a.id
      WHERE t.mesReferencia IS NULL OR t.mesReferencia = ''
    `);

    for (const row of pendingMigration) {
      const targetYm = computeMesReferencia(row.date, row.account_type, row.closing_day, null);
      await runAsync('UPDATE transactions SET mesReferencia = ? WHERE id = ?', [targetYm, row.id]);
    }
  }

  const app = express();
  app.use(cors());
  app.use(express.json());

  // -------------------------------------------------------------
  // Accounts CRUD
  // -------------------------------------------------------------
  app.get('/api/accounts', async (req, res) => {
    try {
      const rows = await allAsync('SELECT * FROM accounts ORDER BY name ASC');
      res.json(rows.map(serializeAccount));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/accounts', async (req, res) => {
    try {
      const body = req.body || {};
      const name = body.name ?? body.nome;
      const type = body.type;
      if (!name || !type) return res.status(400).json({ error: 'Name and type are required' });
      const id = body.id || Math.random().toString(36).slice(2) + Date.now().toString(36);
      const closingDay = Number(body.closing_day ?? body.closingDay ?? body.fechamento ?? 5) || 5;
      const dueDay = Number(body.due_day ?? body.dueDay ?? body.vencimento ?? 12) || 12;
      const creditLimit = Number(body.credit_limit ?? body.creditLimit ?? body.limite ?? 0) || 0;
      const institution = String(body.institution ?? body.instituicao ?? '').trim();
      const bankType = ['corrente', 'poupanca', 'dinheiro'].includes(body.bank_type ?? body.bankType)
        ? (body.bank_type ?? body.bankType)
        : 'corrente';
      const initialBalance = Number(body.initial_balance ?? body.initialBalance ?? body.saldoInicial ?? 0) || 0;

      await runAsync(
        `INSERT INTO accounts (id, name, type, closing_day, due_day, credit_limit, institution, bank_type, initial_balance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, String(name).trim(), type, closingDay, dueDay, creditLimit, institution, bankType, initialBalance]
      );
      const created = await getAsync('SELECT * FROM accounts WHERE id = ?', [id]);
      res.status(201).json(serializeAccount(created));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/accounts/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const existing = await getAsync('SELECT * FROM accounts WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Account not found' });

      const body = req.body || {};
      const name = body.name ?? body.nome;
      const type = body.type;
      const cDay = body.closing_day ?? body.closingDay ?? body.fechamento;
      const dDay = body.due_day ?? body.dueDay ?? body.vencimento;
      const limit = body.credit_limit ?? body.creditLimit ?? body.limite;
      const institution = body.institution ?? body.instituicao;
      const bankType = body.bank_type ?? body.bankType;
      const initialBalance = body.initial_balance ?? body.initialBalance ?? body.saldoInicial;

      const nextName = name !== undefined ? String(name).trim() : existing.name;
      const nextType = type !== undefined ? type : existing.type;
      const nextClosing = cDay !== undefined && cDay !== null ? Number(cDay) : existing.closing_day;
      const nextDue = dDay !== undefined && dDay !== null ? Number(dDay) : existing.due_day;
      const nextLimit = limit !== undefined && limit !== null ? Number(limit) : existing.credit_limit;
      const nextInst = institution !== undefined ? String(institution).trim() : existing.institution;
      const nextBankType = bankType !== undefined && ['corrente', 'poupanca', 'dinheiro'].includes(bankType)
        ? bankType
        : existing.bank_type;
      const nextInitial = initialBalance !== undefined && initialBalance !== null ? Number(initialBalance) : existing.initial_balance;

      await runAsync(
        `UPDATE accounts SET
          name = ?, type = ?, closing_day = ?, due_day = ?, credit_limit = ?,
          institution = ?, bank_type = ?, initial_balance = ?
         WHERE id = ?`,
        [nextName, nextType, nextClosing, nextDue, nextLimit, nextInst, nextBankType, nextInitial, id]
      );

      if (cDay != null && nextType === 'CREDIT_CARD') {
        const txs = await allAsync('SELECT id, date FROM transactions WHERE account_id = ?', [id]);
        for (const tx of txs) {
          const newMes = computeMesReferencia(tx.date, 'CREDIT_CARD', Number(nextClosing), null);
          await runAsync('UPDATE transactions SET mesReferencia = ? WHERE id = ?', [newMes, tx.id]);
        }
      }

      const updated = await getAsync('SELECT * FROM accounts WHERE id = ?', [id]);
      res.json(serializeAccount(updated));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/accounts/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const existing = await getAsync('SELECT id FROM accounts WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Account not found' });

      const txCountRow = await getAsync(
        'SELECT COUNT(*) AS cnt FROM transactions WHERE account_id = ? OR destination_account_id = ?',
        [id, id]
      );
      const pocketCountRow = await getAsync(
        'SELECT COUNT(*) AS cnt FROM pockets WHERE account_id = ?',
        [id]
      );
      const txCount = Number(txCountRow?.cnt || 0);
      const pocketCount = Number(pocketCountRow?.cnt || 0);
      if (txCount > 0 || pocketCount > 0) {
        return res.status(409).json({
          error: 'Não é possível excluir: existem lançamentos ou caixinhas vinculadas a esta conta.',
          transactions: txCount,
          pockets: pocketCount,
        });
      }

      await runAsync('DELETE FROM accounts WHERE id = ?', [id]);
      res.json({ success: true, id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // Pockets (Caixinhas) CRUD
  // -------------------------------------------------------------
  app.get('/api/pockets', async (req, res) => {
    try {
      const { account_id } = req.query;
      const rows = account_id
        ? await allAsync('SELECT * FROM pockets WHERE account_id = ? ORDER BY name ASC', [account_id])
        : await allAsync('SELECT * FROM pockets ORDER BY name ASC');
      res.json(rows.map(serializePocket));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/pockets', async (req, res) => {
    try {
      const body = req.body || {};
      const accountId = body.account_id ?? body.contaBancariaId;
      const name = body.name ?? body.nome;
      const balance = Number(body.balance ?? body.saldo ?? 0) || 0;
      if (!accountId || !name) return res.status(400).json({ error: 'account_id and name are required' });
      const id = body.id || Math.random().toString(36).slice(2) + Date.now().toString(36);
      await runAsync(
        'INSERT INTO pockets (id, account_id, name, balance) VALUES (?, ?, ?, ?)',
        [id, accountId, String(name).trim(), balance]
      );
      const created = await getAsync('SELECT * FROM pockets WHERE id = ?', [id]);
      res.status(201).json(serializePocket(created));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/pockets/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const existing = await getAsync('SELECT * FROM pockets WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Pocket not found' });
      const body = req.body || {};
      const accountId = body.account_id ?? body.contaBancariaId ?? existing.account_id;
      const name = body.name ?? body.nome ?? existing.name;
      const balance = body.balance !== undefined || body.saldo !== undefined
        ? Number(body.balance ?? body.saldo)
        : existing.balance;
      await runAsync(
        'UPDATE pockets SET account_id = ?, name = ?, balance = ? WHERE id = ?',
        [accountId, String(name).trim(), Number.isFinite(balance) ? balance : 0, id]
      );
      const updated = await getAsync('SELECT * FROM pockets WHERE id = ?', [id]);
      res.json(serializePocket(updated));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/pockets/:id', async (req, res) => {
    try {
      const { id } = req.params;
      await runAsync('DELETE FROM pockets WHERE id = ?', [id]);
      res.json({ success: true, id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // Settings (key/value)
  // -------------------------------------------------------------
  async function readAllSettings() {
    const rows = await allAsync('SELECT key, value FROM settings');
    const result = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      result[row.key] = parseSettingValue(row.value);
    }
    return result;
  }

  app.get('/api/settings', async (req, res) => {
    try {
      res.json(await readAllSettings());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/settings', async (req, res) => {
    try {
      const body = req.body || {};
      for (const [key, value] of Object.entries(body)) {
        if (value === undefined) continue;
        await runAsync(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          [key, JSON.stringify(value)]
        );
      }
      res.json(await readAllSettings());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/settings/:key', async (req, res) => {
    try {
      const { key } = req.params;
      const value = req.body?.value;
      if (value === undefined) return res.status(400).json({ error: 'value is required' });
      await runAsync(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [key, JSON.stringify(value)]
      );
      res.json(await readAllSettings());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // Contacts CRUD
  // -------------------------------------------------------------
  app.get('/api/contacts', async (req, res) => {
    try {
      const rows = await allAsync('SELECT id, name FROM contacts ORDER BY name ASC');
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/contacts', async (req, res) => {
    try {
      const { name } = req.body;
      if (!name) return res.status(400).json({ error: 'Name is required' });
      const id = req.body.id || Math.random().toString(36).slice(2) + Date.now().toString(36);
      await runAsync('INSERT INTO contacts (id, name) VALUES (?, ?)', [id, name.trim()]);
      const created = await getAsync('SELECT * FROM contacts WHERE id = ?', [id]);
      res.status(201).json(created);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/contacts/:id', async (req, res) => {
    try {
      const { name } = req.body;
      const { id } = req.params;
      await runAsync('UPDATE contacts SET name = ? WHERE id = ?', [name.trim(), id]);
      const updated = await getAsync('SELECT * FROM contacts WHERE id = ?', [id]);
      if (!updated) return res.status(404).json({ error: 'Contact not found' });
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/contacts/:id', async (req, res) => {
    try {
      const { id } = req.params;
      await runAsync('DELETE FROM contacts WHERE id = ?', [id]);
      res.json({ success: true, id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // Transactions CRUD
  // -------------------------------------------------------------
  app.get('/api/transactions', async (req, res) => {
    try {
      const { month, contact_id, account_id, category, is_paid, type } = req.query;
      let sql = 'SELECT * FROM transactions WHERE 1=1';
      const params = [];

      if (month) {
        sql += ' AND mesReferencia = ?';
        params.push(month);
      }
      if (contact_id) {
        sql += ' AND contact_id = ?';
        params.push(contact_id);
      }
      if (account_id) {
        sql += ' AND (account_id = ? OR destination_account_id = ?)';
        params.push(account_id, account_id);
      }
      if (category) {
        sql += ' AND category = ?';
        params.push(category);
      }
      if (type) {
        sql += ' AND type = ?';
        params.push(type);
      }
      if (is_paid !== undefined) {
        sql += ' AND is_paid = ?';
        params.push(Number(is_paid));
      }

      sql += ' ORDER BY date DESC, id DESC';
      const rows = await allAsync(sql, params);
      res.json(rows.map(serializeTransaction));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/transactions/:id', async (req, res) => {
    try {
      const row = await getAsync('SELECT * FROM transactions WHERE id = ?', [req.params.id]);
      if (!row) return res.status(404).json({ error: 'Transaction not found' });
      res.json(serializeTransaction(row));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  function validateTransfer(t) {
    if (t.type !== 'transferencia' && t.type !== 'TRANSFER') return null;
    if (!t.account_id || !t.destination_account_id) {
      return 'Transferência exige conta de origem (account_id) e conta de destino (destination_account_id).';
    }
    if (t.account_id === t.destination_account_id) {
      return 'A conta de origem e a conta de destino da transferência devem ser diferentes.';
    }
    return null;
  }

  app.post('/api/transactions', async (req, res) => {
    try {
      const items = Array.isArray(req.body) ? req.body : [req.body];
      const inserted = [];

      for (const raw of items) {
        const t = normalizeTransactionInput(raw);
        const transferError = validateTransfer(t);
        if (transferError) return res.status(400).json({ error: transferError });

        let account = null;
        if (t.account_id) {
          account = await getAsync('SELECT type, COALESCE(closing_day, 5) AS closing_day FROM accounts WHERE id = ?', [t.account_id]);
        }
        t.mesReferencia = computeMesReferencia(
          t.date,
          t.type === 'transferencia' ? 'CHECKING_ACCOUNT' : account?.type,
          account?.closing_day,
          raw.mesReferencia || raw.mes_referencia
        );

        await runAsync(
          `INSERT INTO transactions (
            id, type, amount, description, category, date, mesReferencia,
            is_recurring, is_paid, current_installment, total_installments,
            installment_start, asset_value, installment_group_id,
            account_id, destination_account_id, payment_method, contact_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            t.id,
            t.type,
            t.amount,
            t.description,
            t.category,
            t.date,
            t.mesReferencia,
            t.is_recurring,
            t.is_paid,
            t.current_installment,
            t.total_installments,
            t.installment_start,
            t.asset_value,
            t.installment_group_id,
            t.account_id,
            t.destination_account_id,
            t.payment_method,
            t.contact_id,
          ]
        );
        const row = await getAsync('SELECT * FROM transactions WHERE id = ?', [t.id]);
        inserted.push(serializeTransaction(row));
      }

      if (Array.isArray(req.body)) {
        res.status(201).json(inserted);
      } else {
        res.status(201).json(inserted[0]);
      }
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/transactions/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const existing = await getAsync('SELECT * FROM transactions WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Transaction not found' });

      const body = req.body || {};
      const merged = { ...existing, ...body, id };
      // Preserve explicit null clears for nullable fields
      if (body.account_id === null) merged.account_id = null;
      if (body.destination_account_id === null) merged.destination_account_id = null;
      if (body.contact_id === null) merged.contact_id = null;
      if (body.asset_value === null || body.valorBem === null) {
        merged.asset_value = null;
        merged.valorBem = null;
      }
      if (body.payment_method === null || body.conta === null) {
        merged.payment_method = null;
        merged.conta = null;
      }

      const normalized = normalizeTransactionInput(merged);
      const transferError = validateTransfer(normalized);
      if (transferError) return res.status(400).json({ error: transferError });

      const hasDateOrAccountChange =
        body.date !== undefined ||
        body.data !== undefined ||
        body.account_id !== undefined ||
        body.mesReferencia !== undefined ||
        body.mes_referencia !== undefined;

      if (hasDateOrAccountChange || !existing.mesReferencia) {
        let account = null;
        if (normalized.account_id) {
          account = await getAsync('SELECT type, COALESCE(closing_day, 5) AS closing_day FROM accounts WHERE id = ?', [normalized.account_id]);
        }
        normalized.mesReferencia = computeMesReferencia(
          normalized.date,
          normalized.type === 'transferencia' ? 'CHECKING_ACCOUNT' : account?.type,
          account?.closing_day,
          body.mesReferencia || body.mes_referencia || existing.mesReferencia
        );
      } else {
        normalized.mesReferencia = existing.mesReferencia;
      }

      await runAsync(
        `UPDATE transactions SET
          type = ?, amount = ?, description = ?, category = ?, date = ?, mesReferencia = ?,
          is_recurring = ?, is_paid = ?, current_installment = ?, total_installments = ?,
          installment_start = ?, asset_value = ?, installment_group_id = ?,
          account_id = ?, destination_account_id = ?, payment_method = ?, contact_id = ?
        WHERE id = ?`,
        [
          normalized.type,
          normalized.amount,
          normalized.description,
          normalized.category,
          normalized.date,
          normalized.mesReferencia,
          normalized.is_recurring,
          normalized.is_paid,
          normalized.current_installment,
          normalized.total_installments,
          normalized.installment_start,
          normalized.asset_value,
          normalized.installment_group_id,
          normalized.account_id,
          normalized.destination_account_id,
          normalized.payment_method,
          normalized.contact_id,
          id,
        ]
      );

      const updated = await getAsync('SELECT * FROM transactions WHERE id = ?', [id]);
      res.json(serializeTransaction(updated));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/transactions/:id', async (req, res) => {
    try {
      const { id } = req.params;
      await runAsync('DELETE FROM transactions WHERE id = ?', [id]);
      res.json({ success: true, id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Update an entire group of installments
  app.put('/api/transactions/group/:installment_group_id', async (req, res) => {
    try {
      const { installment_group_id } = req.params;
      const body = req.body || {};
      const fields = [];
      const params = [];

      if (body.description !== undefined || body.descricao !== undefined) {
        const desc = String(body.description ?? body.descricao ?? '').trim();
        if (desc) {
          fields.push('description = ?');
          params.push(desc);
        }
      }
      if (body.amount !== undefined || body.valor !== undefined) {
        fields.push('amount = ?');
        params.push(Number(body.amount ?? body.valor));
      }
      if (body.category !== undefined || body.categoria !== undefined) {
        const cat = String(body.category ?? body.categoria ?? '').trim();
        if (cat) {
          fields.push('category = ?');
          params.push(cat);
        }
      }
      if (body.contact_id !== undefined) {
        fields.push('contact_id = ?');
        params.push(body.contact_id || null);
      }
      if (body.account_id !== undefined) {
        fields.push('account_id = ?');
        params.push(body.account_id || null);
      }
      if (body.payment_method !== undefined || body.conta !== undefined) {
        const pm = body.payment_method !== undefined ? body.payment_method : body.conta;
        fields.push('payment_method = ?');
        params.push(pm ? String(pm).trim() : null);
      }
      if (body.asset_value !== undefined || body.valorBem !== undefined) {
        const av = body.asset_value !== undefined ? body.asset_value : body.valorBem;
        fields.push('asset_value = ?');
        params.push(normalizeNullableNumber(av));
      }
      if (body.is_recurring !== undefined) {
        fields.push('is_recurring = ?');
        params.push(body.is_recurring ? 1 : 0);
      }

      if (fields.length > 0) {
        params.push(installment_group_id);
        await runAsync('UPDATE transactions SET ' + fields.join(', ') + ' WHERE installment_group_id = ?', params);
      }

      if (body.account_id !== undefined) {
        const account = body.account_id
          ? await getAsync('SELECT type, COALESCE(closing_day, 5) AS closing_day FROM accounts WHERE id = ?', [body.account_id])
          : null;
        const rowsToUpdate = await allAsync('SELECT id, date FROM transactions WHERE installment_group_id = ?', [installment_group_id]);
        for (const r of rowsToUpdate) {
          const newMes = computeMesReferencia(r.date, account?.type, account?.closing_day, null);
          await runAsync('UPDATE transactions SET mesReferencia = ? WHERE id = ?', [newMes, r.id]);
        }
      }

      const rows = await allAsync('SELECT * FROM transactions WHERE installment_group_id = ?', [installment_group_id]);
      res.json(rows.map(serializeTransaction));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Advance (antecipar) last N installments of a group
  app.post('/api/transactions/group/:installment_group_id/advance', async (req, res) => {
    try {
      const { installment_group_id } = req.params;
      const body = req.body || {};
      const rows = await allAsync(
        'SELECT * FROM transactions WHERE installment_group_id = ? ORDER BY COALESCE(current_installment, 0) ASC, date ASC',
        [installment_group_id]
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Installment group not found' });

      const count = Math.max(0, Math.min(Math.round(Number(body.count ?? 0)), rows.length));
      if (!count) return res.json(rows.map(serializeTransaction));

      const targetDate = (body.date || body.data || localDateIso()).slice(0, 10);
      const rawAmount = body.amount ?? body.valor;
      const hasAmount = rawAmount !== undefined && rawAmount !== null && Number.isFinite(Number(rawAmount));
      const newAmount = hasAmount ? Number(rawAmount) : null;

      const targets = rows.slice(-count);
      const accountCache = new Map();

      for (const row of targets) {
        let account = null;
        if (row.account_id) {
          if (!accountCache.has(row.account_id)) {
            accountCache.set(
              row.account_id,
              await getAsync('SELECT type, COALESCE(closing_day, 5) AS closing_day FROM accounts WHERE id = ?', [row.account_id])
            );
          }
          account = accountCache.get(row.account_id);
        }
        const nextMes = computeMesReferencia(targetDate, account?.type, account?.closing_day, null);
        await runAsync(
          'UPDATE transactions SET date = ?, mesReferencia = ?, amount = COALESCE(?, amount) WHERE id = ?',
          [targetDate, nextMes, newAmount, row.id]
        );
      }

      const updated = await allAsync(
        'SELECT * FROM transactions WHERE installment_group_id = ? ORDER BY COALESCE(current_installment, 0) ASC, date ASC',
        [installment_group_id]
      );
      res.json(updated.map(serializeTransaction));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Delete an entire group of installments
  app.delete('/api/transactions/group/:installment_group_id', async (req, res) => {
    try {
      const { installment_group_id } = req.params;
      const result = await runAsync('DELETE FROM transactions WHERE installment_group_id = ?', [installment_group_id]);
      res.json({ success: true, installment_group_id, changes: result.changes });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Toggle paid status
  app.patch('/api/transactions/:id/toggle-paid', async (req, res) => {
    try {
      const { id } = req.params;
      const current = await getAsync('SELECT is_paid FROM transactions WHERE id = ?', [id]);
      if (!current) return res.status(404).json({ error: 'Transaction not found' });

      const nextPaid = current.is_paid ? 0 : 1;
      await runAsync('UPDATE transactions SET is_paid = ? WHERE id = ?', [nextPaid, id]);
      const updated = await getAsync('SELECT * FROM transactions WHERE id = ?', [id]);
      res.json(serializeTransaction(updated));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Toggle recurring status
  app.patch('/api/transactions/:id/toggle-recurring', async (req, res) => {
    try {
      const { id } = req.params;
      const current = await getAsync('SELECT is_recurring FROM transactions WHERE id = ?', [id]);
      if (!current) return res.status(404).json({ error: 'Transaction not found' });

      const nextRecurring = current.is_recurring ? 0 : 1;
      await runAsync('UPDATE transactions SET is_recurring = ? WHERE id = ?', [nextRecurring, id]);
      const updated = await getAsync('SELECT * FROM transactions WHERE id = ?', [id]);
      res.json(serializeTransaction(updated));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Process recurring subscriptions from previous month
  app.post('/api/transactions/process-recurring', async (req, res) => {
    try {
      const rawTarget = req.body?.targetDate || req.body?.date;
      const now = parseLocalDate(rawTarget);
      const curYear = now.getFullYear();
      const curMonth = now.getMonth(); // 0-based
      const prevDate = new Date(curYear, curMonth - 1, 1);
      const prevYm = `${prevDate.getFullYear()}-${pad(prevDate.getMonth() + 1)}`;
      const curYm = `${curYear}-${pad(curMonth + 1)}`;
      const maxDays = new Date(curYear, curMonth + 1, 0).getDate();

      const prevRecurring = await allAsync(
        `SELECT * FROM transactions 
         WHERE category = 'Assinatura / Fixo' AND is_recurring = 1 AND date LIKE ?`,
        [`${prevYm}%`]
      );

      const created = [];
      const accountCache = new Map();

      for (const t of prevRecurring) {
        const exists = await getAsync(
          `SELECT id FROM transactions 
           WHERE description = ? AND category = 'Assinatura / Fixo' AND date LIKE ?`,
          [t.description, `${curYm}%`]
        );

        if (!exists) {
          const origDay = Number(t.date.slice(8, 10)) || 1;
          const targetDay = Math.min(origDay, maxDays);
          const newDate = `${curYm}-${pad(targetDay)}`;
          const newId = Math.random().toString(36).slice(2) + Date.now().toString(36);

          let account = null;
          if (t.account_id) {
            if (!accountCache.has(t.account_id)) {
              const acc = await getAsync(
                'SELECT type, COALESCE(closing_day, 5) AS closing_day FROM accounts WHERE id = ?',
                [t.account_id]
              );
              accountCache.set(t.account_id, acc);
            }
            account = accountCache.get(t.account_id);
          }

          const mesReferencia = computeMesReferencia(newDate, account?.type, account?.closing_day);

          await runAsync(
            `INSERT INTO transactions (
              id, type, amount, description, category, date, mesReferencia,
              is_recurring, is_paid, account_id, payment_method, contact_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
            [newId, t.type, t.amount, t.description, t.category, newDate, mesReferencia, t.account_id, t.payment_method, t.contact_id]
          );

          const row = await getAsync('SELECT * FROM transactions WHERE id = ?', [newId]);
          created.push(serializeTransaction(row));
        }
      }

      res.json({ success: true, processedCount: created.length, items: created });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // -------------------------------------------------------------
  // Dedicated Dashboard and Third-Party SQL Aggregation Endpoints
  // (Transfers are intentionally excluded from all sums!)
  // -------------------------------------------------------------
  app.get('/api/dashboard/summary', async (req, res) => {
    try {
      const month = req.query.month || localMonthIso();

      const balanceResult = await getAsync(`
        SELECT 
          COALESCE(SUM(CASE WHEN (type = 'receita' OR type = 'INCOME') THEN amount ELSE 0 END), 0) AS total_income_all_time,
          COALESCE(SUM(CASE WHEN (type = 'despesa' OR type = 'EXPENSE') AND contact_id IS NULL THEN amount ELSE 0 END), 0) AS total_expenses_all_time
        FROM transactions
      `);

      const monthlyResult = await getAsync(
        `
        SELECT
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.contact_id IS NULL THEN t.amount ELSE 0 END), 0) AS personal_expenses,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.contact_id IS NULL AND a.type = 'CREDIT_CARD' THEN t.amount ELSE 0 END), 0) AS total_cartao,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.contact_id IS NULL AND COALESCE(a.type, '') != 'CREDIT_CARD' THEN t.amount ELSE 0 END), 0) AS total_debito_contas,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.contact_id IS NOT NULL AND t.is_paid = 0 THEN t.amount ELSE 0 END), 0) AS third_party_pending,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.contact_id IS NOT NULL THEN t.amount ELSE 0 END), 0) AS third_party_total,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') THEN t.amount ELSE 0 END), 0) AS total_expenses,
          COALESCE(SUM(CASE WHEN (t.type = 'receita' OR t.type = 'INCOME') THEN t.amount ELSE 0 END), 0) AS total_income
        FROM transactions t
        LEFT JOIN accounts a ON t.account_id = a.id
        WHERE t.mesReferencia = ?
      `,
        [month]
      );

      const categoriesResult = await allAsync(
        `
        SELECT TRIM(category) AS category, SUM(amount) AS total
        FROM transactions
        WHERE (type = 'despesa' OR type = 'EXPENSE') AND contact_id IS NULL AND mesReferencia = ?
        GROUP BY TRIM(category)
        ORDER BY total DESC
      `,
        [month]
      );

      const historyResult = await allAsync(
        `
        SELECT 
          mesReferencia AS month,
          COALESCE(SUM(CASE WHEN (type = 'receita' OR type = 'INCOME') THEN amount ELSE 0 END), 0) AS income,
          COALESCE(SUM(CASE WHEN (type = 'despesa' OR type = 'EXPENSE') AND contact_id IS NULL THEN amount ELSE 0 END), 0) AS expense
        FROM transactions
        WHERE mesReferencia <= ?
        GROUP BY mesReferencia
        ORDER BY month DESC
        LIMIT 6
      `,
        [month]
      );

      const monthlyIncome = Number(monthlyResult.total_income || 0);
      const monthlyPersonalExpenses = Number(monthlyResult.personal_expenses || 0);
      const monthlyBalance = Number(monthlyIncome - monthlyPersonalExpenses);

      res.json({
        month,
        current_balance: monthlyBalance,
        total_income_all_time: Number(balanceResult.total_income_all_time || 0),
        total_expenses_all_time: Number(balanceResult.total_expenses_all_time || 0),
        total_cartao: Number(monthlyResult.total_cartao || 0),
        total_debito_contas: Number(monthlyResult.total_debito_contas || 0),
        monthly: {
          personal_expenses: monthlyPersonalExpenses,
          total_cartao: Number(monthlyResult.total_cartao || 0),
          total_debito_contas: Number(monthlyResult.total_debito_contas || 0),
          third_party_pending: Number(monthlyResult.third_party_pending || 0),
          third_party_total: Number(monthlyResult.third_party_total || 0),
          total_expenses: Number(monthlyResult.total_expenses || 0),
          total_income: monthlyIncome,
          balance: monthlyBalance,
        },
        categories: categoriesResult.map((c) => ({
          categoria: c.category,
          category: c.category,
          total: Number(c.total),
        })),
        history: historyResult.reverse().map((h) => ({
          month: h.month,
          income: Number(h.income),
          expense: Number(h.expense),
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/third-party/summary', async (req, res) => {
    try {
      const month = req.query.month || localMonthIso();

      const contactsSummary = await allAsync(
        `
        SELECT 
          c.id,
          c.name,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.is_paid = 0 THEN t.amount ELSE 0 END), 0) AS total_a_receber_geral,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.is_paid = 0 AND t.mesReferencia = ? THEN t.amount ELSE 0 END), 0) AS total_a_receber_mes,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') AND t.is_paid = 1 THEN t.amount ELSE 0 END), 0) AS total_pago_historico,
          COALESCE(SUM(CASE WHEN (t.type = 'despesa' OR t.type = 'EXPENSE') THEN t.amount ELSE 0 END), 0) AS total_geral,
          COUNT(t.id) as total_transacoes
        FROM contacts c
        LEFT JOIN transactions t ON c.id = t.contact_id
        GROUP BY c.id, c.name
        ORDER BY c.name ASC
      `,
        [month]
      );

      const overall = await getAsync(
        `
        SELECT 
          COALESCE(SUM(CASE WHEN (type = 'despesa' OR type = 'EXPENSE') AND contact_id IS NOT NULL AND is_paid = 0 THEN amount ELSE 0 END), 0) AS total_a_receber_geral,
          COALESCE(SUM(CASE WHEN (type = 'despesa' OR type = 'EXPENSE') AND contact_id IS NOT NULL AND is_paid = 0 AND mesReferencia = ? THEN amount ELSE 0 END), 0) AS total_a_receber_mes
        FROM transactions
      `,
        [month]
      );

      res.json({
        month,
        total_a_receber_geral: Number(overall.total_a_receber_geral || 0),
        total_a_receber_mes: Number(overall.total_a_receber_mes || 0),
        contacts: contactsSummary.map((item) => ({
          id: item.id,
          name: item.name,
          total_a_receber_geral: Number(item.total_a_receber_geral),
          total_a_receber_mes: Number(item.total_a_receber_mes),
          total_pago_historico: Number(item.total_pago_historico),
          total_geral: Number(item.total_geral),
          total_transacoes: Number(item.total_transacoes),
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Database Reset (Danger Zone)
  async function handleDatabaseReset(req, res) {
    try {
      await runAsync('PRAGMA foreign_keys = OFF;');
      await runAsync('DELETE FROM transactions;');
      await runAsync('DELETE FROM pockets;');
      await runAsync('DELETE FROM contacts;');
      await runAsync('DELETE FROM accounts;');
      await runAsync('DELETE FROM settings;');
      await runAsync('PRAGMA foreign_keys = ON;');
      await runAsync('VACUUM;');
      if (!silent) console.log('Database operational tables cleared.');
      res.json({
        success: true,
        message: 'Todos os dados foram apagados com sucesso.',
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      if (!silent) console.error('Failed to reset database:', err);
      res.status(500).json({ error: err.message });
    }
  }

  app.delete('/api/database/reset', handleDatabaseReset);
  app.post('/api/database/reset', handleDatabaseReset);

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });

  return {
    app,
    db,
    initDatabase,
    closeDatabase,
    runAsync,
    allAsync,
    getAsync,
  };
}

const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
const defaultInstance = createApp({
  dbPath: isTestEnv ? ':memory:' : defaultDbPath,
  silent: isTestEnv,
});

export const app = defaultInstance.app;
export const db = defaultInstance.db;
export const initDatabase = defaultInstance.initDatabase;
export const closeDatabase = defaultInstance.closeDatabase;
export const runAsync = defaultInstance.runAsync;
export const allAsync = defaultInstance.allAsync;
export const getAsync = defaultInstance.getAsync;

export default createApp;

const isMain = Boolean(
  process.argv[1] &&
  (path.resolve(process.argv[1]) === path.resolve(__filename) ||
   process.argv[1].endsWith('server.js')) &&
  process.env.NODE_ENV !== 'test' &&
  !process.env.VITEST
);

if (isMain) {
  defaultInstance.initDatabase()
    .then(() => {
      defaultInstance.app.listen(PORT, () => {
        console.log(`Backend server running on http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Database initialization failed:', err);
      process.exit(1);
    });
}
