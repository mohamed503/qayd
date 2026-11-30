/**
 * محرك الموظفين والرواتب والسُلف الخفيف (Lite Payroll) المربوط بقنوات الدفع ودفتر القيود (STEP 47B)
 * - السُلفة تُسجّل كعهدة/ذمة على الموظف وتخرج من قناة الدفع بدون تضخيم المصاريف
 * - صرف الراتب يُسجّل إجمالي الراتب كمصروف تشغيلي (رواتب وأجور)، ويخصم السُلف المفتوحة تلقائياً،
 *   ويصرف الصافي فقط من قناة دفع واحدة أو عدة قنوات (دفع مختلط)
 */

import { roundLYD, addLYD, subLYD, sumLYD, clampNonNegative, generateUUID, todayISO } from './money.js';
import { addLedgerEntry, appendAudit } from './finance.js';
import { normalizePaymentAccount, PAYMENT_ACCOUNTS } from './treasury.js';

function normalizeSplits(paymentSplits, amount, payMethod) {
  if (Array.isArray(paymentSplits) && paymentSplits.length > 0) {
    return paymentSplits
      .map((s) => ({
        accountId: normalizePaymentAccount(s.method || s.accountId || 'cash'),
        amount: roundLYD(clampNonNegative(s.amount), 3),
      }))
      .filter((s) => s.amount > 0);
  }
  const amt = roundLYD(clampNonNegative(amount), 3);
  if (amt <= 0) return [];
  return [{ accountId: normalizePaymentAccount(payMethod || 'cash'), amount: amt }];
}

export function upsertEmployee(state, { id = null, name, role = 'موظف', phone = '', baseSalary = 0, active = true } = {}) {
  const cleanName = String(name || '').trim().slice(0, 100);
  if (!cleanName) throw new Error('اسم الموظف مطلوب');
  state.employees = state.employees || [];
  const salary = roundLYD(clampNonNegative(baseSalary), 3);
  if (id) {
    const idx = state.employees.findIndex((e) => e.id === id);
    if (idx !== -1) {
      state.employees[idx] = {
        ...state.employees[idx],
        name: cleanName,
        role: String(role || 'موظف').trim().slice(0, 60),
        phone: String(phone || '').trim().slice(0, 40),
        baseSalary: salary,
        active: Boolean(active),
      };
      return state.employees[idx];
    }
  }
  const emp = {
    id: generateUUID(),
    name: cleanName,
    role: String(role || 'موظف').trim().slice(0, 60),
    phone: String(phone || '').trim().slice(0, 40),
    baseSalary: salary,
    active: Boolean(active),
    createdAt: new Date().toISOString(),
  };
  state.employees.unshift(emp);
  appendAudit(state, { action: 'EMPLOYEE_ADDED', entityType: 'employee', entityId: emp.id, details: `${cleanName} (${salary.toFixed(3)} د.ل)` });
  return emp;
}

export function getEmployeeOpenAdvance(state, employeeId) {
  const advs = (state.employeeAdvances || []).filter((a) => a.employeeId === employeeId);
  return sumLYD(advs.map((a) => Math.max(0, subLYD(a.amount || 0, a.settledAmount || 0))));
}

export function recordEmployeeAdvance(state, {
  employeeId,
  amount = 0,
  payMethod = 'cash',
  paymentSplits = null,
  date = todayISO(),
  note = '',
} = {}) {
  const emp = (state.employees || []).find((e) => e.id === employeeId);
  if (!emp) throw new Error('الموظف غير موجود');
  const splits = normalizeSplits(paymentSplits, amount, payMethod);
  const total = sumLYD(splits.map((s) => s.amount));
  if (total <= 0) throw new Error('مبلغ السُلفة يجب أن يكون أكبر من صفر');

  state.employeeAdvances = state.employeeAdvances || [];
  const adv = {
    id: generateUUID(),
    employeeId: emp.id,
    employeeName: emp.name,
    amount: total,
    settledAmount: 0,
    paymentSplits: splits,
    date,
    note: String(note || '').trim().slice(0, 160),
    createdAt: new Date().toISOString(),
  };
  state.employeeAdvances.unshift(adv);

  for (const sp of splits) {
    addLedgerEntry(state, {
      entryType: 'employee_advance',
      category: 'سُلف موظفين',
      title: `سُلفة للموظف ${emp.name} (${PAYMENT_ACCOUNTS[sp.accountId]?.name || sp.accountId})`,
      amount: sp.amount,
      direction: 'out',
      referenceType: 'employee_advance',
      referenceId: adv.id,
      method: sp.accountId,
      accountId: sp.accountId,
      date,
    });
  }

  appendAudit(state, { action: 'EMPLOYEE_ADVANCE', entityType: 'payroll', entityId: adv.id, details: `${emp.name}: سُلفة ${total.toFixed(3)} د.ل` });
  return adv;
}

export function payEmployeeSalary(state, {
  employeeId,
  month = todayISO().slice(0, 7), // YYYY-MM
  grossSalary = null,
  deductAdvance = null,
  payMethod = 'cash',
  paymentSplits = null,
  date = todayISO(),
  note = '',
} = {}) {
  const emp = (state.employees || []).find((e) => e.id === employeeId);
  if (!emp) throw new Error('الموظف غير موجود');
  const cleanMonth = String(month || todayISO().slice(0, 7)).slice(0, 7);

  state.salaryPayments = state.salaryPayments || [];
  if (state.salaryPayments.some((p) => p.employeeId === emp.id && p.month === cleanMonth)) {
    throw new Error(`تم صرف راتب ${emp.name} لشهر ${cleanMonth} مسبقاً`);
  }

  const gross = roundLYD(clampNonNegative(grossSalary != null ? grossSalary : emp.baseSalary), 3);
  if (gross <= 0) throw new Error('قيمة الراتب يجب أن تكون أكبر من صفر');

  const openAdv = getEmployeeOpenAdvance(state, emp.id);
  const reqDeduct = deductAdvance != null ? roundLYD(clampNonNegative(deductAdvance), 3) : openAdv;
  const actualDeduct = Math.min(openAdv, reqDeduct, gross);
  const netPaid = roundLYD(Math.max(0, subLYD(gross, actualDeduct)), 3);

  const splits = netPaid > 0 ? normalizeSplits(paymentSplits, netPaid, payMethod) : [];
  const splitsTotal = sumLYD(splits.map((s) => s.amount));
  if (netPaid > 0 && Math.abs(splitsTotal - netPaid) > 0.001) {
    throw new Error(`مجموع قنوات صرف الراتب (${splitsTotal.toFixed(3)} د.ل) يجب أن يساوي الصافي المستحق (${netPaid.toFixed(3)} د.ل)`);
  }

  // تسوية السُلف المفتوحة FIFO
  let remToSettle = actualDeduct;
  const openAdvsList = (state.employeeAdvances || [])
    .filter((a) => a.employeeId === emp.id && subLYD(a.amount || 0, a.settledAmount || 0) > 0)
    .reverse();
  for (const a of openAdvsList) {
    if (remToSettle <= 0) break;
    const avail = subLYD(a.amount || 0, a.settledAmount || 0);
    const take = Math.min(avail, remToSettle);
    a.settledAmount = addLYD(a.settledAmount || 0, take);
    remToSettle = subLYD(remToSettle, take);
  }

  const rec = {
    id: generateUUID(),
    employeeId: emp.id,
    employeeName: emp.name,
    month: cleanMonth,
    grossSalary: gross,
    deductedAdvance: actualDeduct,
    netPaid,
    paymentSplits: splits,
    date,
    note: String(note || '').trim().slice(0, 160),
    createdAt: new Date().toISOString(),
  };
  state.salaryPayments.unshift(rec);

  // تسجيل كامل الراتب الإجمالي كمصروف تشغيلي (رواتب وأجور) في قائمة الدخل
  state.expenses = state.expenses || [];
  state.expenses.unshift({
    id: generateUUID(),
    title: `راتب ${emp.name} (${cleanMonth})`,
    amount: gross,
    cat: 'رواتب وأجور',
    date,
    note: actualDeduct > 0 ? `خصم سُلفة: ${actualDeduct.toFixed(3)} د.ل · صافي مصروف: ${netPaid.toFixed(3)} د.ل` : '',
  });

  // صرف الصافي النقدي/المصرفي من القنوات المختارة فقط (لأن السُلفة خرجت مسبقاً وقت صرفها)
  for (const sp of splits) {
    addLedgerEntry(state, {
      entryType: 'salary',
      category: 'رواتب وأجور',
      title: `صرف راتب ${emp.name} (${cleanMonth}) — ${PAYMENT_ACCOUNTS[sp.accountId]?.name || sp.accountId}`,
      amount: sp.amount,
      direction: 'out',
      referenceType: 'salary_payment',
      referenceId: rec.id,
      method: sp.accountId,
      accountId: sp.accountId,
      date,
    });
  }

  appendAudit(state, {
    action: 'SALARY_PAID',
    entityType: 'payroll',
    entityId: rec.id,
    details: `${emp.name} (${cleanMonth}): إجمالي ${gross.toFixed(3)} · خصم سُلف ${actualDeduct.toFixed(3)} · صافي ${netPaid.toFixed(3)} د.ل`,
  });
  return rec;
}

export function getPayrollSummary(state) {
  const employees = (state.employees || []).map((e) => {
    const openAdvanceLYD = getEmployeeOpenAdvance(state, e.id);
    const paidList = (state.salaryPayments || []).filter((p) => p.employeeId === e.id);
    const totalGrossPaidLYD = sumLYD(paidList.map((p) => p.grossSalary || 0));
    return { ...e, openAdvanceLYD, salaryCount: paidList.length, totalGrossPaidLYD };
  });
  return {
    employees,
    totalMonthlyPayrollLYD: sumLYD(employees.filter((e) => e.active).map((e) => e.baseSalary || 0)),
    totalOpenAdvancesLYD: sumLYD(employees.map((e) => e.openAdvanceLYD)),
    salaryPayments: state.salaryPayments || [],
    employeeAdvances: state.employeeAdvances || [],
  };
}
