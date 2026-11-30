import test from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyProjectState } from '../src/core/migration.js';
import {
  createOpeningBalancesEntry,
  createManualJournalEntry,
  queryJournalBook,
  computeMultiCurrencyBalances,
  buildCoaTreeWithBalances,
} from '../src/core/accounting-vouchers.js';

test('STEP 112-R3 [1/4]: Strict exchangeRate validation rejects 0, negative, or NaN rates on Opening & Manual entries', () => {
  const state = createEmptyProjectState({ name: 'اختبار سعر الصرف' });
  for (const badRate of [0, -5, 'abc']) {
    assert.throws(
      () => createOpeningBalancesEntry(state, {
        currency: 'USD',
        exchangeRate: badRate,
        lines: [{ accountCode: '1110', debitLYD: 100, creditLYD: 0 }],
      }),
      (err) => err.code === 'INVALID_EXCHANGE_RATE' && err.statusCode === 400
    );
    assert.throws(
      () => createManualJournalEntry(state, {
        currency: 'EUR',
        exchangeRate: badRate,
        lines: [
          { accountCode: '1110', debitLYD: 100, creditLYD: 0 },
          { accountCode: '4100', debitLYD: 0, creditLYD: 100 },
        ],
      }),
      (err) => err.code === 'INVALID_EXCHANGE_RATE' && err.statusCode === 400
    );
  }
});

test('STEP 112-R3 [2/4]: Normal-balance sign consistency for byCurrency.net on credit-normal accounts (2110 / 4100)', () => {
  const state = createEmptyProjectState({ name: 'اختبار اتجاه الأرصدة متعددة العملات' });
  createManualJournalEntry(state, {
    entryDate: '2026-11-10',
    description: 'مبيعة بالدولار',
    currency: 'USD',
    exchangeRate: 5,
    lines: [
      { accountCode: '1120', debitLYD: 200, creditLYD: 0 }, // 200 USD * 5 = 1000 LYD
      { accountCode: '4100', debitLYD: 0, creditLYD: 200 },
    ],
  });

  const split = computeMultiCurrencyBalances(state, { mode: 'split' });
  const bank = split.rows.find((r) => r.code === '1120');
  const rev = split.rows.find((r) => r.code === '4100');

  assert.equal(bank.balanceLYD, 1000);
  assert.equal(bank.byCurrency.USD.net, 200);
  assert.equal(rev.balanceLYD, 1000);
  assert.equal(rev.byCurrency.USD.net, 200); // Credit-normal positive net matches balanceLYD!
});

test('STEP 112-R3 [3/4]: Bottom-Up DFS COA Tree rolls up byCurrency totals cleanly into parent nodes (1100 & 1000)', () => {
  const state = createEmptyProjectState({ name: 'اختبار تجميع العملات التصاعدي DFS' });
  createOpeningBalancesEntry(state, {
    entryDate: '2026-11-01',
    currency: 'USD',
    exchangeRate: 5,
    lines: [
      { accountCode: '1110', debitLYD: 100, creditLYD: 0 }, // $100 -> 500 LYD
      { accountCode: '1120', debitLYD: 300, creditLYD: 0 }, // $300 -> 1500 LYD
    ],
    autoBalanceTo3190: true,
  });

  const treeRes = buildCoaTreeWithBalances(state);
  const assets = treeRes.tree.find((n) => n.code === '1000');
  const currentAssets = assets.children.find((n) => n.code === '1100');

  assert.equal(currentAssets.balanceLYD, 2000);
  assert.equal(currentAssets.byCurrency.USD.net, 400);
  assert.equal(assets.balanceLYD, 2000);
  assert.equal(assets.byCurrency.USD.net, 400);
});

test('STEP 112-R3 [4/4]: Linear O(B+L) performance — 400 sealed journal batches queried & hash-verified in < 250ms', () => {
  const state = createEmptyProjectState({ name: 'اختبار أداء اليومية' });
  for (let i = 0; i < 400; i += 1) {
    createManualJournalEntry(state, {
      entryDate: '2026-11-15',
      description: `قيد اختبار أداء #${i + 1}`,
      costCenterId: i % 2 === 0 ? 'CC-MAIN' : 'CC-ONLINE',
      lines: [
        { accountCode: '1110', debitLYD: 10, creditLYD: 0 },
        { accountCode: '4100', debitLYD: 0, creditLYD: 10 },
      ],
    });
  }
  const t0 = performance.now();
  const book = queryJournalBook(state, { costCenterId: 'CC-ONLINE' });
  const elapsedMs = performance.now() - t0;

  assert.equal(book.summary.count, 200);
  assert.equal(book.summary.totalDebitLYD, 2000);
  assert.equal(book.summary.isBalanced, true);
  assert.equal(book.hashChain.valid, true);
  assert.equal(book.hashChain.totalSealed, 400);
  assert.ok(elapsedMs < 250, `Expected linear O(B+L) query under 250ms, got ${elapsedMs.toFixed(1)}ms`);
});
