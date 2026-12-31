/**
 * Hisab — Exact-Cent USD Splitting, Analytics, Exports & Optimal Subset-Sum Minimum-Transfer Engine
 */

export const MAX_AMOUNT_CENTS = 999_999_999; // $9,999,999.99 max per entry
export const MAX_SHARE_WEIGHT = 1_000_000;
const WEIGHT_SCALE = 1_000_000;

/**
 * Convert dollar input (number or string) to exact integer cents without IEEE-754 half-cent drift.
 * Returns NaN if input is non-numeric, NaN, or non-finite.
 */
export function parseCentsStrict(dollars) {
  if (dollars === null || dollars === undefined || dollars === '') return 0;
  if (typeof dollars === 'boolean') return NaN;
  const raw = String(dollars).trim();
  if (!raw) return 0;

  const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(raw);
  if (match) {
    const sign = match[1] === '-' ? -1 : 1;
    const whole = Number(match[2]);
    const fracStr = (match[3] || '').padEnd(3, '0');
    const cents2 = Number(fracStr.slice(0, 2));
    const thirdDigit = Number(fracStr[2]);
    const furtherNonZero = /[1-9]/.test(fracStr.slice(3));
    let roundedCents = cents2;
    if (thirdDigit > 5 || (thirdDigit === 5 && (furtherNonZero || cents2 >= 0))) {
      roundedCents += 1;
    }
    const total = sign * (whole * 100 + roundedCents);
    return Number.isSafeInteger(total) ? total : NaN;
  }

  const num = Number(raw);
  if (!Number.isFinite(num)) return NaN;
  const scaled = Math.round((Math.abs(num) + 1e-12) * 100) * (num < 0 ? -1 : 1);
  return Number.isSafeInteger(scaled) ? scaled : NaN;
}

export function toCents(dollars, { allowZero = true, allowNegative = false } = {}) {
  const c = parseCentsStrict(dollars);
  if (!Number.isSafeInteger(c)) {
    throw new Error('Enter a valid finite dollar amount.');
  }
  if (!allowNegative && c < 0) {
    throw new Error('Dollar amounts cannot be negative.');
  }
  if (!allowZero && c === 0) {
    throw new Error('Enter an amount greater than $0.00.');
  }
  if (Math.abs(c) > MAX_AMOUNT_CENTS) {
    throw new Error('Amount exceeds maximum limit ($9,999,999.99).');
  }
  return c;
}

export function toDollars(cents) {
  const c = Math.round(Number(cents) || 0);
  return c === 0 ? 0 : c / 100;
}

export function formatUSD(amount, { showPlus = false } = {}) {
  const parsed = parseCentsStrict(amount);
  const cents = Number.isSafeInteger(parsed) ? parsed : 0;
  const abs = (Math.abs(cents) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  if (cents < 0) return `−$${abs}`;
  if (showPlus && cents > 0) return `+$${abs}`;
  return `$${abs}`;
}

/**
 * Distribute `totalCents` across items weighted by `weight` using exact BigInt rational math.
 */
export function allocateByWeights(totalCents, items, seedOffset = 0) {
  const cents = Math.round(Number(totalCents));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_AMOUNT_CENTS) {
    throw new Error('Enter a valid amount between $0.01 and $9,999,999.99.');
  }
  if (!Array.isArray(items)) return [];

  const mergedMap = new Map();
  for (const it of items) {
    if (!it || !it.memberId) continue;
    const w = Number(it.weight ?? 0);
    if (!Number.isFinite(w) || w < 0 || w > MAX_SHARE_WEIGHT) {
      throw new Error('Share weights must be between 0 and 1,000,000.');
    }
    if (w > 0) {
      mergedMap.set(it.memberId, (mergedMap.get(it.memberId) || 0) + w);
    }
  }

  const active = [...mergedMap.entries()].map(([memberId, weight], idx) => ({
    memberId,
    weight,
    scaledWeight: BigInt(Math.max(1, Math.round(weight * WEIGHT_SCALE))),
    idx
  }));

  if (!active.length) return [];

  const totalScaled = active.reduce((s, a) => s + a.scaledWeight, 0n);
  const totalBig = BigInt(cents);
  const n = active.length;
  const rot = ((Math.trunc(Number(seedOffset) || 0) % n) + n) % n;

  const raw = active.map(a => {
    const prod = totalBig * a.scaledWeight;
    const baseCents = Number(prod / totalScaled);
    const rem = prod % totalScaled;
    const tieOrder = (a.idx - rot + n) % n;
    return {
      memberId: a.memberId,
      weight: a.weight,
      cents: baseCents,
      rem,
      tieOrder,
      idx: a.idx
    };
  });

  const leftover = cents - raw.reduce((s, r) => s + r.cents, 0);
  raw.sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.tieOrder - b.tieOrder));
  for (let i = 0; i < leftover; i++) {
    raw[i].cents += 1;
  }
  raw.sort((a, b) => a.idx - b.idx);

  return raw.map(r => ({
    memberId: r.memberId,
    weight: r.weight,
    share: toDollars(r.cents)
  }));
}

export function inspectExactInputs(totalAmount, memberInputs) {
  const totalCents = toCents(totalAmount, { allowZero: false, allowNegative: false });
  if (!Array.isArray(memberInputs)) {
    throw new Error('Select at least one person to split between.');
  }

  const byMember = new Map();
  for (const m of memberInputs) {
    if (!m || !m.memberId) continue;
    if (m.exact === '' || m.exact === null || m.exact === undefined) continue;
    const c = parseCentsStrict(m.exact);
    if (!Number.isSafeInteger(c) || c < 0 || c > MAX_AMOUNT_CENTS) {
      throw new Error('Exact amounts must be valid non-negative dollar values.');
    }
    if (c > 0) {
      byMember.set(m.memberId, (byMember.get(m.memberId) || 0) + c);
    }
  }

  const entries = [...byMember.entries()].map(([memberId, cents]) => ({ memberId, cents }));
  const sumCents = entries.reduce((s, e) => s + e.cents, 0);
  return {
    totalCents,
    sumCents,
    remainingCents: totalCents - sumCents,
    entries
  };
}

/**
 * Validate Percentage (`%`) split inputs in basis points (`100% === 10000` bps).
 */
export function inspectPercentInputs(memberInputs) {
  if (!Array.isArray(memberInputs)) {
    throw new Error('Select at least one person to split between.');
  }
  const byMember = new Map();
  for (const m of memberInputs) {
    if (!m || !m.memberId) continue;
    if (m.percent === '' || m.percent === null || m.percent === undefined) continue;
    const rawStr = String(m.percent).trim();
    if (!rawStr) continue;
    if (!/^\d+(?:\.\d{1,2})?$/.test(rawStr)) {
      throw new Error('Percentages must be non-negative numbers with at most 2 decimal places.');
    }
    const bps = parseCentsStrict(rawStr); // 2-decimal precision -> 100.00% = 10000 bps
    if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000) {
      throw new Error('Percentages must be between 0% and 100%.');
    }
    if (bps > 0) {
      byMember.set(m.memberId, (byMember.get(m.memberId) || 0) + bps);
    }
  }
  const entries = [...byMember.entries()].map(([memberId, bps]) => ({
    memberId,
    bps,
    percent: bps / 100
  }));
  const sumBps = entries.reduce((s, e) => s + e.bps, 0);
  return {
    sumBps,
    remainingBps: 10000 - sumBps,
    entries
  };
}

/**
 * Build validated splits array for 'equal', 'shares', 'exact', or 'percent' split modes
 */
export function buildSplits(totalAmount, splitMode, memberInputs, seedOffset = 0) {
  const totalCents = toCents(totalAmount, { allowZero: false, allowNegative: false });
  if (!Array.isArray(memberInputs) || !memberInputs.length) {
    throw new Error('Select at least one person to split between.');
  }

  const uniqueInputs = [];
  const seen = new Set();
  for (const m of memberInputs) {
    if (!m || !m.memberId || seen.has(m.memberId)) continue;
    seen.add(m.memberId);
    uniqueInputs.push(m);
  }

  if (splitMode === 'equal') {
    const chosen = uniqueInputs.filter(m => Boolean(m.included));
    if (!chosen.length) throw new Error('Select at least one person to split between.');
    return allocateByWeights(
      totalCents,
      chosen.map(m => ({ memberId: m.memberId, weight: 1 })),
      seedOffset
    );
  }

  if (splitMode === 'shares') {
    for (const m of uniqueInputs) {
      if (m.shares === '' || m.shares === null || m.shares === undefined) continue;
      const s = Number(m.shares);
      if (!Number.isFinite(s) || s < 0 || s > MAX_SHARE_WEIGHT) {
        throw new Error('Shares must be valid non-negative numbers.');
      }
    }
    const chosen = uniqueInputs.filter(m => Number(m.shares) > 0);
    if (!chosen.length) throw new Error('Give at least one person 1 or more shares.');
    return allocateByWeights(
      totalCents,
      chosen.map(m => ({ memberId: m.memberId, weight: Number(m.shares) })),
      seedOffset
    );
  }

  if (splitMode === 'exact') {
    const { sumCents, remainingCents, entries } = inspectExactInputs(totalAmount, uniqueInputs);
    if (!entries.length) {
      throw new Error('Enter exact dollar amounts for at least one person.');
    }
    if (remainingCents !== 0) {
      throw new Error(
        `Exact amounts add up to ${formatUSD(toDollars(sumCents))} (${
          remainingCents > 0
            ? `${formatUSD(toDollars(remainingCents))} left`
            : `${formatUSD(toDollars(Math.abs(remainingCents)))} over`
        } of ${formatUSD(toDollars(totalCents))}).`
      );
    }
    return entries.map(e => ({
      memberId: e.memberId,
      weight: 1,
      share: toDollars(e.cents)
    }));
  }

  if (splitMode === 'percent') {
    const { sumBps, remainingBps, entries } = inspectPercentInputs(uniqueInputs);
    if (!entries.length) {
      throw new Error('Enter percentages for at least one person.');
    }
    if (remainingBps !== 0) {
      const sumPct = (sumBps / 100).toFixed(2);
      const diffPct = (Math.abs(remainingBps) / 100).toFixed(2);
      throw new Error(
        `Percentages add up to ${sumPct}% (${diffPct}% ${
          remainingBps > 0 ? 'short of' : 'over'
        } 100%).`
      );
    }
    return allocateByWeights(
      totalCents,
      entries.map(e => ({ memberId: e.memberId, weight: e.percent })),
      seedOffset
    );
  }

  throw new Error('Unknown split mode.');
}

/**
 * Compute full group summary, category & person expenditure breakdowns, and optimal transfers.
 */
export function calculateGroupSummary(group, categories = []) {
  if (!group || !Array.isArray(group.members)) {
    return {
      totalSpent: 0,
      expenseCount: 0,
      paymentCount: 0,
      maxAbsBalance: 0,
      memberStats: [],
      categoryStats: [],
      settlements: []
    };
  }

  const catLookup = new Map((categories || []).map(c => [c.id, c]));
  const catTotals = new Map();

  const statsMap = new Map();
  for (const m of group.members) {
    if (!m || !m.id) continue;
    statsMap.set(m.id, {
      member: m,
      paidCents: 0,
      shareCents: 0,
      sentPaymentCents: 0,
      receivedPaymentCents: 0,
      expenseCount: 0,
      paymentCount: 0,
      netCents: 0,
      hasActivity: false
    });
  }

  const ensureMemberStat = memberId => {
    if (statsMap.has(memberId)) return statsMap.get(memberId);
    const placeholder = {
      member: {
        id: String(memberId),
        userId: null,
        name: 'Former Member',
        phone: '',
        color: '#64748B',
        isFormer: true
      },
      paidCents: 0,
      shareCents: 0,
      sentPaymentCents: 0,
      receivedPaymentCents: 0,
      expenseCount: 0,
      paymentCount: 0,
      netCents: 0,
      hasActivity: true
    };
    statsMap.set(memberId, placeholder);
    return placeholder;
  };

  let totalSpentCents = 0;
  let expenseCount = 0;
  let paymentCount = 0;

  for (const entry of group.entries || []) {
    if (!entry) continue;

    if (entry.type === 'payment') {
      const c = parseCentsStrict(entry.amount);
      if (
        !Number.isSafeInteger(c) ||
        c <= 0 ||
        !entry.fromMemberId ||
        !entry.toMemberId ||
        entry.fromMemberId === entry.toMemberId
      ) {
        continue;
      }
      paymentCount += 1;
      const from = ensureMemberStat(entry.fromMemberId);
      const to = ensureMemberStat(entry.toMemberId);
      from.sentPaymentCents += c;
      to.receivedPaymentCents += c;
      from.paymentCount += 1;
      to.paymentCount += 1;
      from.hasActivity = true;
      to.hasActivity = true;
      continue;
    }

    const rawExpCents = parseCentsStrict(entry.amount);
    if (!Number.isSafeInteger(rawExpCents) || rawExpCents <= 0) continue;

    const validSplits = [];
    let splitSumCents = 0;
    for (const sp of entry.splits || []) {
      if (!sp || !sp.memberId) continue;
      const sc = parseCentsStrict(sp.share);
      if (!Number.isSafeInteger(sc) || sc < 0) continue;
      validSplits.push({ memberId: sp.memberId, cents: sc });
      splitSumCents += sc;
    }
    if (!validSplits.length) continue;

    const validPayers = [];
    let paidSumCents = 0;
    if (Array.isArray(entry.paidByList) && entry.paidByList.length > 0) {
      for (const p of entry.paidByList) {
        if (!p || !p.memberId) continue;
        const pc = parseCentsStrict(p.amount);
        if (Number.isSafeInteger(pc) && pc > 0) {
          validPayers.push({ memberId: p.memberId, cents: pc });
          paidSumCents += pc;
        }
      }
    }
    if (!validPayers.length && entry.paidBy) {
      validPayers.push({ memberId: entry.paidBy, cents: rawExpCents });
      paidSumCents = rawExpCents;
    }
    if (!validPayers.length) continue;

    const canonicalCents = paidSumCents;
    if (splitSumCents !== canonicalCents) {
      const delta = canonicalCents - splitSumCents;
      validSplits[0].cents = Math.max(0, validSplits[0].cents + delta);
    }

    totalSpentCents += canonicalCents;
    expenseCount += 1;

    // Category aggregation for Total Expenditure chart
    const catId = entry.categoryId || 'general';
    const catObj = catLookup.get(catId) || {
      id: catId,
      name: 'General',
      icon: '🧾',
      color: '#64748B'
    };
    const prevCat = catTotals.get(catObj.id) || { category: catObj, cents: 0, count: 0 };
    prevCat.cents += canonicalCents;
    prevCat.count += 1;
    catTotals.set(catObj.id, prevCat);

    const touchedMembers = new Set();
    for (const p of validPayers) {
      const st = ensureMemberStat(p.memberId);
      st.paidCents += p.cents;
      st.hasActivity = true;
      touchedMembers.add(p.memberId);
    }
    for (const sp of validSplits) {
      const st = ensureMemberStat(sp.memberId);
      st.shareCents += sp.cents;
      st.hasActivity = true;
      if (sp.cents > 0) touchedMembers.add(sp.memberId);
    }
    for (const mid of touchedMembers) {
      ensureMemberStat(mid).expenseCount += 1;
    }
  }

  const memberStats = [];
  let maxAbsCents = 0;

  for (const st of statsMap.values()) {
    st.netCents =
      st.paidCents - st.shareCents + st.sentPaymentCents - st.receivedPaymentCents;
    maxAbsCents = Math.max(maxAbsCents, Math.abs(st.netCents));
    const netPaymentCents = st.sentPaymentCents - st.receivedPaymentCents;
    const sharePct = totalSpentCents > 0 ? (st.shareCents / totalSpentCents) * 100 : 0;
    memberStats.push({
      member: st.member,
      totalPaid: toDollars(st.paidCents),
      totalShare: toDollars(st.shareCents),
      sharePct,
      netPayments: toDollars(netPaymentCents),
      netPaymentCents,
      expenseCount: st.expenseCount,
      paymentCount: st.paymentCount,
      net: toDollars(st.netCents),
      netCents: st.netCents,
      hasActivity: st.hasActivity
    });
  }

  const categoryStats = [...catTotals.values()]
    .sort((a, b) => b.cents - a.cents)
    .map(c => ({
      category: c.category,
      amount: toDollars(c.cents),
      cents: c.cents,
      count: c.count,
      pct: totalSpentCents > 0 ? (c.cents / totalSpentCents) * 100 : 0
    }));

  const settlements = computeMinTransfers(memberStats);

  return {
    totalSpent: toDollars(totalSpentCents),
    expenseCount,
    paymentCount,
    maxAbsBalance: toDollars(maxAbsCents),
    memberStats,
    categoryStats,
    settlements
  };
}

function settleZeroSumComponent(nodes) {
  const debtors = [];
  const creditors = [];
  for (const n of nodes) {
    if (n.cents < 0) debtors.push({ member: n.member, cents: -n.cents });
    else if (n.cents > 0) creditors.push({ member: n.member, cents: n.cents });
  }

  const cmpDeterministic = (a, b) =>
    b.cents - a.cents || String(a.member.id || '').localeCompare(String(b.member.id || ''));

  const out = [];
  while (debtors.length > 0 && creditors.length > 0) {
    debtors.sort(cmpDeterministic);
    creditors.sort(cmpDeterministic);
    if (debtors[0].cents <= 0 || creditors[0].cents <= 0) break;

    const pay = Math.min(debtors[0].cents, creditors[0].cents);
    out.push({
      from: debtors[0].member,
      to: creditors[0].member,
      amount: toDollars(pay)
    });
    debtors[0].cents -= pay;
    creditors[0].cents -= pay;
  }
  return out;
}

/**
 * Optimal Minimum-Transfer Algorithm via exact O(m * 2^m) Zero-Sum Prefix-Chain Bitmask DP
 */
export function computeMinTransfers(memberStats) {
  if (!Array.isArray(memberStats)) return [];

  const nonZero = [];
  for (const s of memberStats) {
    const c = Math.round(Number(s.netCents) || 0);
    if (c !== 0 && s.member) {
      nonZero.push({ member: s.member, cents: c });
    }
  }
  if (!nonZero.length) return [];

  // Sort canonically by member.id first so every synced phone computes identical transfer pairs!
  nonZero.sort((a, b) => String(a.member.id || '').localeCompare(String(b.member.id || '')));

  const totalNet = nonZero.reduce((acc, x) => acc + x.cents, 0);
  if (totalNet !== 0) {
    return settleZeroSumComponent(nonZero);
  }

  const transfers = [];
  const used = new Array(nonZero.length).fill(false);

  // Step 1: Exact 2-person opposite pair cancellation (`+c` + `-c` === 0 -> 1 transfer)
  for (let i = 0; i < nonZero.length; i++) {
    if (used[i] || nonZero[i].cents >= 0) continue;
    for (let j = 0; j < nonZero.length; j++) {
      if (used[j] || nonZero[j].cents <= 0) continue;
      if (nonZero[i].cents + nonZero[j].cents === 0) {
        transfers.push({
          from: nonZero[i].member,
          to: nonZero[j].member,
          amount: toDollars(nonZero[j].cents)
        });
        used[i] = true;
        used[j] = true;
        break;
      }
    }
  }

  const rem = nonZero.filter((_, idx) => !used[idx]);
  const m = rem.length;
  if (m === 0) return transfers;

  // Step 2: Exact O(m * 2^m) Zero-Sum Prefix-Chain Bitmask DP for m <= 17
  if (m <= 17) {
    const size = 1 << m;
    const sumArr = new Float64Array(size);
    for (let bit = 0; bit < m; bit++) {
      const bitMask = 1 << bit;
      const val = rem[bit].cents;
      for (let mask = 0; mask < bitMask; mask++) {
        sumArr[mask | bitMask] = sumArr[mask] + val;
      }
    }

    const dp = new Int16Array(size);
    const prevBit = new Uint8Array(size);

    for (let mask = 1; mask < size; mask++) {
      let best = -1;
      let bestBit = 0;
      for (let bit = 0; bit < m; bit++) {
        if (mask & (1 << bit)) {
          const prev = dp[mask ^ (1 << bit)];
          if (prev > best) {
            best = prev;
            bestBit = bit;
          }
        }
      }
      dp[mask] = best + (sumArr[mask] === 0 ? 1 : 0);
      prevBit[mask] = bestBit;
    }

    let cur = size - 1;
    let lastZeroMask = cur;
    while (cur > 0) {
      const nextCur = cur ^ (1 << prevBit[cur]);
      if (sumArr[nextCur] === 0) {
        const componentMask = lastZeroMask ^ nextCur;
        const compNodes = [];
        for (let i = 0; i < m; i++) {
          if (componentMask & (1 << i)) compNodes.push(rem[i]);
        }
        transfers.push(...settleZeroSumComponent(compNodes));
        lastZeroMask = nextCur;
      }
      cur = nextCur;
    }
    return transfers;
  }

  // Step 3: Large-group fallback (m > 17)
  const remUsed = new Array(m).fill(false);
  for (let i = 0; i < m; i++) {
    if (remUsed[i]) continue;
    for (let j = i + 1; j < m && !remUsed[i]; j++) {
      if (remUsed[j]) continue;
      for (let k = j + 1; k < m; k++) {
        if (remUsed[k]) continue;
        if (rem[i].cents + rem[j].cents + rem[k].cents === 0) {
          transfers.push(...settleZeroSumComponent([rem[i], rem[j], rem[k]]));
          remUsed[i] = remUsed[j] = remUsed[k] = true;
          break;
        }
      }
    }
  }

  const leftoverNodes = rem.filter((_, idx) => !remUsed[idx]);
  if (leftoverNodes.length > 0) {
    transfers.push(...settleZeroSumComponent(leftoverNodes));
  }
  return transfers;
}

export function buildShareableSummary(group, summary) {
  const lines = [
    `${group.name} — Summary`,
    `Total Group Spend: ${formatUSD(summary.totalSpent)}`,
    ``,
    `Balances:`
  ];
  for (const s of summary.memberStats) {
    const settleNote =
      s.netPaymentCents > 0
        ? `, settled +${formatUSD(s.netPayments)}`
        : s.netPaymentCents < 0
          ? `, received ${formatUSD(Math.abs(s.netPayments))}`
          : '';
    lines.push(
      `• ${s.member.name}: ${formatUSD(s.net, { showPlus: true })} (paid ${formatUSD(
        s.totalPaid
      )}, share ${formatUSD(s.totalShare)}${settleNote})`
    );
  }
  lines.push(``);
  if (summary.settlements.length === 0 && summary.maxAbsBalance === 0) {
    lines.push(`All settled up! ($0.00 owed)`);
  } else if (summary.settlements.length > 0) {
    lines.push(`Suggested Transfers to Settle Up:`);
    for (const t of summary.settlements) {
      lines.push(`→ ${t.from.name} pays ${t.to.name} ${formatUSD(t.amount)}`);
    }
  }
  return lines.join('\n');
}

/**
 * Safe CSV cell serializer:
 * - Preserves real signed decimal numbers (`-30.00`) as numeric cells so `SUM()` works in Excel/Sheets!
 * - Neutralizes formula-injection prefixes (`=`, `+`, `-`, `@`, `|`, leading whitespace + formula) on text cells.
 */
function csvCell(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val.toFixed(2);
  }
  let str = String(val ?? '');
  const isPureDecimal = /^[+-]?\d+(?:\.\d+)?$/.test(str);
  if (!isPureDecimal && (/^\s*[=+\-@|]/.test(str) || /^[\t\r\n]/.test(str))) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Export complete Excel/CSV Group Summary Report (with UTF-8 BOM)
 */
export function buildGroupCSV(group, summary, categories = []) {
  const catMap = new Map((categories || []).map(c => [c.id, c.name]));
  const memMap = new Map((group.members || []).map(m => [m.id, m.name]));
  const rows = [];

  rows.push([`${group.name} — Expense Summary (USD)`]);
  rows.push(['Group Code', group.code, 'Total Group Spend', summary.totalSpent.toFixed(2)]);
  rows.push([]);

  rows.push(['MEMBER BALANCES']);
  rows.push(['Member', 'Total Paid ($)', 'Total Share ($)', 'Net Settlements ($)', 'Net Balance ($)']);
  for (const s of summary.memberStats) {
    rows.push([
      s.member.name,
      s.totalPaid.toFixed(2),
      s.totalShare.toFixed(2),
      s.netPayments.toFixed(2),
      s.net.toFixed(2)
    ]);
  }
  rows.push([]);

  rows.push(['SUGGESTED TRANSFERS TO SETTLE UP']);
  if (!summary.settlements.length) {
    rows.push(['All settled up ($0.00 owed)']);
  } else {
    rows.push(['From', 'To', 'Amount ($)']);
    for (const t of summary.settlements) {
      rows.push([t.from.name, t.to.name, t.amount.toFixed(2)]);
    }
  }
  rows.push([]);

  rows.push(['ALL LOGGED ENTRIES']);
  rows.push(['Date', 'Type', 'Title', 'Category', 'Amount ($)', 'Paid By / From', 'Split For / To', 'Notes']);

  const sorted = [...(group.entries || [])].sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || ''))
  );
  for (const e of sorted) {
    if (e.type === 'payment') {
      rows.push([
        e.date || '',
        'Payment',
        'Settlement Payment',
        '—',
        Number(e.amount || 0).toFixed(2),
        memMap.get(e.fromMemberId) || 'Former Member',
        memMap.get(e.toMemberId) || 'Former Member',
        e.notes || ''
      ]);
    } else {
      const paidByStr =
        Array.isArray(e.paidByList) && e.paidByList.length > 1
          ? e.paidByList
              .map(p => `${memMap.get(p.memberId) || 'Former Member'} ($${Number(p.amount).toFixed(2)})`)
              .join('; ')
          : memMap.get(e.paidBy) || 'Former Member';
      const splitStr = (e.splits || [])
        .map(s => `${memMap.get(s.memberId) || 'Former Member'} ($${Number(s.share).toFixed(2)})`)
        .join('; ');
      rows.push([
        e.date || '',
        'Expense',
        e.title || '',
        catMap.get(e.categoryId) || 'General',
        Number(e.amount || 0).toFixed(2),
        paidByStr,
        splitStr,
        e.notes || ''
      ]);
    }
  }

  return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}
