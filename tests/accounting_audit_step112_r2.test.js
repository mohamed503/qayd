import test from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyProjectState } from '../src/core/migration.js';
import {
  createReceiptVoucher,
  createPaymentVoucher,
  reverseAccountingJournal,
  verifyJournalHashChain,
} from '../src/core/accounting-vouchers.js';

test('STEP 112-R2 [1/4]: Atomicity — failed Receipt/Payment voucher NEVER mutates FIFO invoice paidAmount', () => {
  const state = createEmptyProjectState({ name: 'اختبار ذرية FIFO' });
  state.customers = [{ id: 'c1', name: 'زبون الذرية' }];
  state.invoices = [
    { id: 'inv-a', invoiceNo: 'INV-A', customerId: 'c1', currency: 'LYD', total: 500, paidAmount: 0, date: '2026-11-01' },
  ];

  // Trigger COA failure (non-posting parent account 1100)
  assert.throws(
    () => createReceiptVoucher(state, {
      customerId: 'c1',
      treasuryAccountCode: '1100', // non-posting parent!
      amount: 300,
      currency: 'LYD',
      entryDate: '2026-11-05',
    }),
    (err) => err.code === 'ERR_NON_POSTING_ACCOUNT'
  );

  // Invoice MUST remain completely untouched
  assert.equal(state.invoices[0].paidAmount, 0);
  assert.equal(state.invoices[0].paymentStatus, undefined);
});

test('STEP 112-R2 [2/4]: Reversing Receipt & Payment Vouchers automatically restores FIFO allocated invoices & supplier bills', () => {
  const state = createEmptyProjectState({ name: 'اختبار عكس FIFO' });
  state.customers = [{ id: 'c1', name: 'بقالة الطيبة' }];
  state.invoices = [
    { id: 'inv-1', invoiceNo: 'INV-104', customerId: 'c1', currency: 'USD', total: 100, paidAmount: 0, date: '2026-11-01' },
    { id: 'inv-2', invoiceNo: 'INV-119', customerId: 'c1', currency: 'USD', total: 100, paidAmount: 0, date: '2026-11-05' },
  ];

  const rv = createReceiptVoucher(state, {
    customerId: 'c1',
    treasuryAccountCode: '1120',
    amount: 150,
    currency: 'USD',
    exchangeRate: 5,
    entryDate: '2026-11-10',
  });
  assert.equal(state.invoices[0].paymentStatus, 'paid');
  assert.equal(state.invoices[1].paymentStatus, 'partial');
  assert.equal(state.invoices[1].paidAmount, 50);

  // Reverse the receipt voucher -> BOTH invoices must revert to unpaid (0 paid)
  const rev = reverseAccountingJournal(state, {
    batchId: rv.journal.batch.id,
    reason: 'إلغاء حوالة مرتجعة من الصرافة',
    reversalDate: '2026-11-11',
  });
  assert.equal(rev.restoredAllocations.length, 2);
  assert.equal(state.invoices[0].paidAmount, 0);
  assert.equal(state.invoices[0].remainingAmount, 100);
  assert.equal(state.invoices[0].paymentStatus, 'unpaid');
  assert.equal(state.invoices[1].paidAmount, 0);
  assert.equal(state.invoices[1].remainingAmount, 100);
  assert.equal(state.invoices[1].paymentStatus, 'unpaid');
  assert.equal(verifyJournalHashChain(state).valid, true);

  // Also test Payment Voucher FIFO rollback on supplier bill
  state.suppliers = [{ id: 's1', name: 'شركة المتوسط' }];
  state.purchases = [
    { id: 'pur-1', supplierId: 's1', currency: 'LYD', total: 400, paidAmount: 0, date: '2026-11-03' },
  ];
  const pv = createPaymentVoucher(state, {
    supplierId: 's1',
    debitAccountCode: '2110',
    treasuryAccountCode: '1110',
    amount: 250,
    currency: 'LYD',
    entryDate: '2026-11-12',
  });
  assert.equal(state.purchases[0].paidAmount, 250);
  assert.equal(state.purchases[0].paymentStatus, 'partial');

  reverseAccountingJournal(state, {
    batchId: pv.journal.batch.id,
    reason: 'تصحيح دفعة مورد',
    reversalDate: '2026-11-13',
  });
  assert.equal(state.purchases[0].paidAmount, 0);
  assert.equal(state.purchases[0].remainingAmount, 400);
  assert.equal(state.purchases[0].paymentStatus, 'unpaid');
});

test('STEP 112-R2 [3/4]: Same-Account Debit/Credit Guard rejects self-posting vouchers (422)', () => {
  const state = createEmptyProjectState({ name: 'اختبار منع الترحيل الذاتي' });
  assert.throws(
    () => createReceiptVoucher(state, { treasuryAccountCode: '1110', creditAccountCode: '1110', amount: 100, currency: 'LYD' }),
    (err) => err.code === 'SAME_DEBIT_CREDIT_ACCOUNT' && err.statusCode === 422
  );
  assert.throws(
    () => createPaymentVoucher(state, { debitAccountCode: '1110', treasuryAccountCode: '1110', amount: 100, currency: 'LYD' }),
    (err) => err.code === 'SAME_DEBIT_CREDIT_ACCOUNT' && err.statusCode === 422
  );
});

test('STEP 112-R2 [4/4]: Overpayment explicitly surfaces advanceCredit & hasOverpayment flag', () => {
  const state = createEmptyProjectState({ name: 'اختبار الدفعة المقدمة' });
  state.customers = [{ id: 'c2', name: 'زبون الجملة' }];
  state.invoices = [
    { id: 'inv-x', invoiceNo: 'INV-X', customerId: 'c2', currency: 'USD', total: 200, paidAmount: 0, date: '2026-11-01' },
  ];
  const { voucher } = createReceiptVoucher(state, {
    customerId: 'c2',
    treasuryAccountCode: '1120',
    amount: 260,
    currency: 'USD',
    exchangeRate: 5,
    entryDate: '2026-11-14',
  });
  assert.equal(voucher.allocations[0].allocatedAmount, 200);
  assert.equal(voucher.unallocatedAmount, 60);
  assert.equal(voucher.advanceCredit, 60);
  assert.equal(voucher.hasOverpayment, true);
});
