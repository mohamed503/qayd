import test from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyProjectState } from '../src/core/migration.js';
import { postBalancedJournalBatch, reverseJournalBatch } from '../src/core/coa.js';
import {
  updateAccountingSettings,
  createManualJournalEntry,
  reverseAccountingJournal,
  verifyJournalHashChain,
} from '../src/core/accounting-vouchers.js';

test('STEP 112-R1 [1/4]: Unified Period Lock Guard blocks direct postBalancedJournalBatch & reverseJournalBatch in coa.js', () => {
  const state = createEmptyProjectState({ name: 'اختبار قفل الفترة الموحد' });
  updateAccountingSettings(state, { lockDate: '2026-10-31' });

  // Legacy/direct COA posting on or before lockDate MUST fail with 409 PERIOD_LOCKED
  assert.throws(
    () => postBalancedJournalBatch(state, {
      entryDate: '2026-10-15',
      sourceType: 'sale',
      sourceId: 'sale-locked-1',
      description: 'مبيعة في فترة مقفلة',
      lines: [
        { accountCode: '1110', debitLYD: 250, creditLYD: 0 },
        { accountCode: '4100', debitLYD: 0, creditLYD: 250 },
      ],
    }),
    (err) => err.code === 'PERIOD_LOCKED' && err.statusCode === 409
  );

  // Posting after lockDate succeeds, then locking past it blocks direct reversal
  const ok = postBalancedJournalBatch(state, {
    entryDate: '2026-11-05',
    sourceType: 'sale',
    sourceId: 'sale-open-1',
    description: 'مبيعة في فترة مفتوحة',
    lines: [
      { accountCode: '1110', debitLYD: 300, creditLYD: 0 },
      { accountCode: '4100', debitLYD: 0, creditLYD: 300 },
    ],
  });
  updateAccountingSettings(state, { lockDate: '2026-11-10' });
  assert.throws(
    () => reverseJournalBatch(state, { batchId: ok.batch.id, reason: 'محاولة عكس بعد الإقفال', reversalDate: '2026-11-15' }),
    (err) => err.code === 'PERIOD_LOCKED' && err.statusCode === 409
  );
});

test('STEP 112-R1 [2/4]: Strict Calendar Date Validation rejects malformed or impossible dates (e.g. 2026-02-30)', () => {
  const state = createEmptyProjectState({ name: 'اختبار التواريخ' });
  updateAccountingSettings(state, { lockDate: '2026-10-31' });

  for (const badDate of ['not-a-date', '2026-02-30', '2026-13-01', '99/99/2026']) {
    assert.throws(
      () => createManualJournalEntry(state, {
        entryDate: badDate,
        description: 'تاريخ غير صالح',
        lines: [
          { accountCode: '1110', debitLYD: 10, creditLYD: 0 },
          { accountCode: '3100', debitLYD: 0, creditLYD: 10 },
        ],
      }),
      (err) => err.code === 'INVALID_ENTRY_DATE' && err.statusCode === 400
    );
  }
});

test('STEP 112-R1 [3/4]: Reversal stamps exact requested reversalDate (not hardcoded todayISO) and maintains hash chain', () => {
  const state = createEmptyProjectState({ name: 'اختبار تاريخ العكس' });
  const orig = createManualJournalEntry(state, {
    entryDate: '2026-11-02',
    description: 'قيد أصلي',
    lines: [
      { accountCode: '5220', debitLYD: 400, creditLYD: 0 },
      { accountCode: '1110', debitLYD: 0, creditLYD: 400 },
    ],
  });

  const rev = reverseAccountingJournal(state, {
    batchId: orig.batch.id,
    reason: 'تصحيح خطأ إدخال',
    reversalDate: '2026-11-08',
  });
  assert.equal(rev.reversalBatch.entryDate, '2026-11-08');
  assert.equal(rev.lines[0].date, '2026-11-08');
  assert.equal(verifyJournalHashChain(state).valid, true);
});

test('STEP 112-R1 [4/4]: SHA-256 Hash Chain detects tampering with costCenterId, currency, or description', () => {
  const state = createEmptyProjectState({ name: 'اختبار كشف التلاعب بالوصف ومركز التكلفة' });
  const entry = createManualJournalEntry(state, {
    entryDate: '2026-11-12',
    description: 'مصروف تسويق',
    currency: 'LYD',
    costCenterId: 'CC-ONLINE',
    lines: [
      { accountCode: '5230', debitLYD: 200, creditLYD: 0 },
      { accountCode: '1110', debitLYD: 0, creditLYD: 200 },
    ],
  });
  assert.equal(verifyJournalHashChain(state).valid, true);

  // Tamper costCenterId
  entry.batch.costCenterId = 'CC-MAIN';
  assert.equal(verifyJournalHashChain(state).valid, false);
  entry.batch.costCenterId = 'CC-ONLINE';
  assert.equal(verifyJournalHashChain(state).valid, true);

  // Tamper description
  entry.batch.description = 'مصروف معدل خفية';
  assert.equal(verifyJournalHashChain(state).valid, false);
});
