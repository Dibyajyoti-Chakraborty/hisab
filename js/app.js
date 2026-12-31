/**
 * Hisab — Minimal Group Expense Controller (USD + Live Multi-Phone Sync)
 */

import {
  DEMO_USER_IDS,
  formatPhone,
  formatUSD,
  initials,
  localISODate,
  normalizePhone,
  safeHexColor,
  store
} from './store.js';
import {
  allocateByWeights,
  buildGroupCSV,
  buildShareableSummary,
  buildSplits,
  calculateGroupSummary,
  inspectExactInputs,
  inspectPercentInputs,
  MAX_AMOUNT_CENTS,
  parseCentsStrict,
  toCents,
  toDollars
} from './math.js';

const state = {
  authMode: 'signin', // 'signin' | 'signup'
  activeGroupId: null,
  modalGroupId: null, // Locked group ID for open modals
  editingBaseUpdatedAt: '',
  seedOffset: 0,
  activeTab: 'overview', // 'overview' | 'expenses'
  fabOpen: false,
  overflowOpen: false,
  chartMode: 'person', // 'person' | 'category'
  expenseSearch: '',
  expenseCategoryFilter: 'all',
  lastCatSelectSig: '',
  splitMode: 'equal', // 'equal' | 'shares' | 'exact' | 'percent'
  splitDraft: [], // [{ memberId, name, color, included, shares, exact, percent }]
  multiPayerDraft: {}, // { [memberId]: amount }
  stagedGroupMembers: [] // [{ userId, name, phone, color }]
};

let lastModalTrigger = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeColor(c) {
  return safeHexColor(c, 'default');
}

function hashIdOffset(str) {
  let h = 0;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function formatDateHeading(isoDate) {
  const now = new Date();
  const today = localISODate(now);
  const yDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = localISODate(yDate);

  if (isoDate === today) return 'Today';
  if (isoDate === yesterday) return 'Yesterday';
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!parts) return String(isoDate || '');
  const parsed = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function copyTextToClipboard(text, successMessage) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      showToast(successMessage);
      return;
    }
  } catch {
    // Fall through
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) {
      showToast(successMessage);
      return;
    }
  } catch {
    // Fall through
  }

  window.prompt('Copy text below:', text);
}

// ============================================================================
// Top-Level Render Cycle
// ============================================================================

function render() {
  const me = store.getCurrentUser();
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('app-view');

  // If a `#sync=...` invite link was opened, prompt explicit 1-click user consent in `#modal-cloud`
  if (store.pendingSyncInvite && document.getElementById('modal-cloud').classList.contains('hidden')) {
    setTimeout(() => {
      if (store.pendingSyncInvite) openCloudModal({ fromInvite: true });
    }, 10);
  }

  if (!me) {
    const openNonCloudModal = document.querySelector(
      '.modal-overlay:not(.hidden):not(#modal-cloud)'
    );
    if (openNonCloudModal) {
      closeAllModals({ restoreFocus: false });
    }
    closeDrawer();
    closeFab();
    closeOverflowMenu();
    authView.classList.remove('hidden');
    appView.classList.add('hidden');
    renderAuthView();
    return;
  }

  authView.classList.add('hidden');
  appView.classList.remove('hidden');

  const myGroups = store.getMyGroups();
  if (!state.activeGroupId || !myGroups.some(g => g.id === state.activeGroupId)) {
    state.activeGroupId = myGroups[0]?.id || null;
    state.expenseSearch = '';
    state.expenseCategoryFilter = 'all';
  }

  if (state.modalGroupId && !myGroups.some(g => g.id === state.modalGroupId)) {
    closeAllModals({ restoreFocus: false });
  }

  renderSidebar(me, myGroups);
  renderMainArea(me, myGroups);

  // Live-refresh open read-only/search modals when background cloud poll delivers updates
  const personModal = document.getElementById('modal-person');
  if (personModal && !personModal.classList.contains('hidden')) {
    renderPhoneSearchResults(document.getElementById('person-search-phone').value);
  }
  const chartsModal = document.getElementById('modal-charts');
  if (chartsModal && !chartsModal.classList.contains('hidden')) {
    renderChartsContent();
  }
  const summaryModal = document.getElementById('modal-summary');
  if (summaryModal && !summaryModal.classList.contains('hidden')) {
    renderSummaryModalContent();
  }
}

// ============================================================================
// Auth View (Phone Number + PIN)
// ============================================================================

function renderAuthView() {
  const isSignup = state.authMode === 'signup';
  const signInTab = document.getElementById('tab-signin');
  const signUpTab = document.getElementById('tab-signup');
  const nameInput = document.getElementById('auth-name');

  signInTab.classList.toggle('active', !isSignup);
  signInTab.setAttribute('aria-selected', String(!isSignup));
  signUpTab.classList.toggle('active', isSignup);
  signUpTab.setAttribute('aria-selected', String(isSignup));

  document.getElementById('signup-name-field').classList.toggle('hidden', !isSignup);
  nameInput.required = isSignup;
  document.getElementById('auth-submit-btn').textContent = isSignup ? 'Create Account' : 'Sign In';

  const demoBox = document.getElementById('demo-accounts-box');
  const demoUsers = store.db.users.filter(u => u.isDemo && DEMO_USER_IDS.has(u.id));
  if (store.cloud.enabled || !demoUsers.length) {
    demoBox.classList.add('hidden');
  } else {
    demoBox.classList.remove('hidden');
    document.getElementById('demo-user-pills').innerHTML = demoUsers
      .map(
        u => `
        <button type="button" class="demo-pill" data-demo-login="${esc(u.id)}">
          ${esc(u.name)} · ${esc(formatPhone(u.phone))}
        </button>
      `
      )
      .join('');
  }

  const syncDot = document.getElementById('auth-sync-dot');
  const syncLabel = document.getElementById('auth-sync-label');
  if (store.cloud.enabled) {
    const isOffline = store.syncState === 'offline';
    syncDot.className = `sync-dot ${isOffline ? 'offline' : 'live'}`;
    syncLabel.textContent = isOffline
      ? 'Cloud Sync Offline · Check Settings'
      : 'Live Cloud Sync Connected';
  } else {
    syncDot.className = 'sync-dot';
    syncLabel.textContent = 'Offline Mode · Connect Cloud Sync';
  }
}

// ============================================================================
// Sidebar (User Profile + Groups List)
// ============================================================================

function renderSidebar(me, myGroups) {
  const avatar = document.getElementById('me-avatar');
  avatar.textContent = initials(me.name);
  avatar.style.background = safeColor(me.color);

  document.getElementById('me-name').textContent = me.name;
  document.getElementById('me-phone').textContent = formatPhone(me.phone);

  document.getElementById('cloud-status-label').textContent = !store.cloud.enabled
    ? 'Cloud Sync (Optional)'
    : store.syncState === 'offline'
      ? 'Cloud Sync: Offline ⚠'
      : 'Live Cloud Sync ●';

  const list = document.getElementById('group-list');
  if (!myGroups.length) {
    list.innerHTML = `<p style="padding:12px;font-size:0.82rem;color:#526277;">No groups yet.</p>`;
    return;
  }

  list.innerHTML = myGroups
    .map(g => {
      const summary = calculateGroupSummary(g, store.getGroupCategories(g.id));
      const myStat = summary.memberStats.find(
        s => s.member.userId === me.id || normalizePhone(s.member.phone) === me.phone
      );
      const netCents = myStat ? myStat.netCents : 0;
      const net = myStat ? myStat.net : 0;
      const cls = netCents > 0 ? 'pos' : netCents < 0 ? 'neg' : '';
      const activeCls = g.id === state.activeGroupId ? 'active' : '';
      return `
        <button type="button" class="group-nav-item ${activeCls}" data-select-group="${esc(g.id)}">
          <span>${esc(g.name)}</span>
          <span class="group-nav-meta ${cls}">${formatUSD(net, { showPlus: true })}</span>
        </button>
      `;
    })
    .join('');
}

// ============================================================================
// Main Group View (Overview & Expenses Tabs)
// ============================================================================

function renderMainArea(me, myGroups) {
  const group = store.getGroup(state.activeGroupId);
  const noGroupEl = document.getElementById('no-group-state');
  const overviewPanel = document.getElementById('panel-overview');
  const expensesPanel = document.getElementById('panel-expenses');
  const tabsBar = document.getElementById('group-tabs');
  const topbarActions = document.getElementById('topbar-actions');
  const fabContainer = document.getElementById('fab-container');
  const codeBtn = document.getElementById('active-group-code');
  const syncNowBtn = document.getElementById('btn-sync-now');

  document.querySelectorAll('.view-tab').forEach(btn => {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (!group || !myGroups.length) {
    document.getElementById('active-group-name').textContent = 'Welcome to Hisab';
    codeBtn.classList.add('hidden');
    topbarActions.classList.add('hidden');
    tabsBar.classList.add('hidden');
    fabContainer.classList.add('hidden');
    overviewPanel.classList.add('hidden');
    expensesPanel.classList.add('hidden');
    noGroupEl.classList.remove('hidden');
    return;
  }

  noGroupEl.classList.add('hidden');
  topbarActions.classList.remove('hidden');
  syncNowBtn.classList.toggle('hidden', !store.cloud.enabled);
  tabsBar.classList.remove('hidden');
  fabContainer.classList.remove('hidden');

  document.getElementById('active-group-name').textContent = group.name;
  codeBtn.textContent = group.code;
  codeBtn.setAttribute('aria-label', `Copy group join code ${group.code}`);
  codeBtn.classList.remove('hidden');

  overviewPanel.classList.toggle('hidden', state.activeTab !== 'overview');
  expensesPanel.classList.toggle('hidden', state.activeTab !== 'expenses');

  const categories = store.getGroupCategories(group.id);
  const summary = calculateGroupSummary(group, categories);
  renderOverviewTab(me, group, summary);
  renderExpensesTab(group, categories);
}

function renderOverviewTab(me, group, summary) {
  document.getElementById('kpi-total-spend').textContent = formatUSD(summary.totalSpent);
  document.getElementById('kpi-member-count').textContent = String(group.members.length);

  const myStat = summary.memberStats.find(
    s => s.member.userId === me.id || normalizePhone(s.member.phone) === me.phone
  );
  const myNetCents = myStat ? myStat.netCents : 0;
  const myNet = myStat ? myStat.net : 0;
  const myBalEl = document.getElementById('kpi-my-balance');
  myBalEl.textContent = formatUSD(myNet, { showPlus: true });
  myBalEl.className = `kpi-value ${myNetCents > 0 ? 'pos' : myNetCents < 0 ? 'neg' : ''}`;

  // 1. Member Balances with Centered Bidirectional Zero-Axis Bars
  const maxAbs = Math.max(summary.maxAbsBalance, 0.01);
  const balancesEl = document.getElementById('balances-list');

  balancesEl.innerHTML = summary.memberStats
    .map(st => {
      const m = st.member;
      const isMe = m.userId === me.id || (m.phone && normalizePhone(m.phone) === me.phone);
      const cls = st.netCents > 0 ? 'pos' : st.netCents < 0 ? 'neg' : 'zero';
      const pct = st.netCents === 0 ? 0 : Math.max(6, Math.round((Math.abs(st.net) / maxAbs) * 100));
      const leftWidth = st.netCents < 0 ? pct : 0;
      const rightWidth = st.netCents > 0 ? pct : 0;
      const phoneLabel = m.phone ? `${formatPhone(m.phone)} · ` : '';
      const settleLabel =
        st.netPaymentCents > 0
          ? ` · Settled +${formatUSD(st.netPayments)}`
          : st.netPaymentCents < 0
            ? ` · Received ${formatUSD(Math.abs(st.netPayments))}`
            : '';

      const innerContent = `
        <div class="balance-top">
          <div class="avatar" style="background:${safeColor(m.color)}">${esc(initials(m.name))}</div>
          <div class="balance-person">
            <div class="balance-name-line">
              <span class="balance-name">${esc(m.name)}</span>
              ${isMe ? '<span class="you-tag">YOU</span>' : ''}
            </div>
            <div class="balance-sub">${esc(phoneLabel)}Paid ${formatUSD(st.totalPaid)} · Share ${formatUSD(st.totalShare)}${esc(settleLabel)}</div>
          </div>
          <div class="balance-amount ${cls}">${formatUSD(st.net, { showPlus: true })}</div>
        </div>
        <div class="balance-dual-track" aria-hidden="true">
          <div class="balance-dual-left">
            <div class="balance-bar-fill neg" style="width:${leftWidth}%"></div>
          </div>
          <div class="balance-dual-axis"></div>
          <div class="balance-dual-right">
            <div class="balance-bar-fill pos" style="width:${rightWidth}%"></div>
          </div>
        </div>
      `;

      if (m.isFormer) {
        return `<div class="balance-row static">${innerContent}</div>`;
      }
      return `<button type="button" class="balance-row" data-member-detail="${esc(m.id)}">${innerContent}</button>`;
    })
    .join('');

  // 2. Overall Minimum Transfers (Settle Up)
  const transfersEl = document.getElementById('transfers-list');
  if (summary.memberStats.length < 2) {
    transfersEl.innerHTML = `<div class="settled-banner" style="background:#f8fafc;color:#526277;">Only you are in this group — click <strong>+ Add Person</strong> above to add friends by phone number.</div>`;
    return;
  }

  if (!group.entries.length) {
    transfersEl.innerHTML = `<div class="settled-banner" style="background:#f8fafc;color:#526277;">No expenses yet — tap the orange <strong>+</strong> button to log an expense.</div>`;
    return;
  }

  if (!summary.settlements.length && summary.maxAbsBalance === 0) {
    transfersEl.innerHTML = `<div class="settled-banner">✓ Everyone is settled up ($0.00 owed)</div>`;
    return;
  }

  transfersEl.innerHTML = summary.settlements
    .map(
      t => `
      <div class="transfer-item">
        <div class="transfer-people">
          <span class="avatar sm" style="background:${safeColor(t.from.color)}">${esc(initials(t.from.name))}</span>
          <strong>${esc(t.from.name)}</strong>
          <span class="transfer-arrow" aria-hidden="true">→</span>
          <span class="avatar sm" style="background:${safeColor(t.to.color)}">${esc(initials(t.to.name))}</span>
          <strong>${esc(t.to.name)}</strong>
        </div>
        <div class="transfer-right">
          <span class="transfer-amt">${formatUSD(t.amount)}</span>
          <button
            type="button"
            class="btn-settle"
            data-settle-from="${esc(t.from.id)}"
            data-settle-to="${esc(t.to.id)}"
            data-settle-amount="${esc(t.amount.toFixed(2))}"
            aria-label="Settle ${formatUSD(t.amount)} from ${esc(t.from.name)} to ${esc(t.to.name)}"
          >
            Settle
          </button>
        </div>
      </div>
    `
    )
    .join('');
}

function renderExpensesTab(group, categories) {
  const filterBar = document.getElementById('expenses-filter-bar');
  const feedEl = document.getElementById('expenses-list');
  const searchEl = document.getElementById('expense-search-input');

  if (searchEl && searchEl.value !== state.expenseSearch) {
    searchEl.value = state.expenseSearch;
  }

  if (!group.entries.length) {
    filterBar.classList.add('hidden');
    feedEl.innerHTML = `
      <div class="empty-expenses">
        <p style="font-weight:600;color:#1e293b;margin-bottom:4px;">No expenses — add an expense by pressing the + button below</p>
        <p style="font-size:0.85rem;">All logged expenses and payments appear here grouped by date.</p>
      </div>
    `;
    return;
  }

  filterBar.classList.remove('hidden');
  const catFilterSel = document.getElementById('expense-category-filter');
  const catSig = categories.map(c => `${c.id}:${c.name}`).join('|');
  if (catSig !== state.lastCatSelectSig) {
    state.lastCatSelectSig = catSig;
    catFilterSel.innerHTML =
      `<option value="all">All Categories</option>` +
      `<option value="__payments__">Payments Only</option>` +
      categories
        .map(c => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</option>`)
        .join('');
  }
  const nextVal = [...catFilterSel.options].some(o => o.value === state.expenseCategoryFilter)
    ? state.expenseCategoryFilter
    : 'all';
  if (catFilterSel.value !== nextVal) catFilterSel.value = nextVal;

  const catMap = new Map(categories.map(c => [c.id, c]));
  const memberMap = new Map(group.members.map(m => [m.id, m]));
  const q = state.expenseSearch.trim().toLowerCase();
  const catFilter = catFilterSel.value;

  const filtered = group.entries.filter(item => {
    if (catFilter === '__payments__' && item.type !== 'payment') return false;
    if (catFilter !== 'all' && catFilter !== '__payments__') {
      if (item.type !== 'expense') return false;
      if ((item.categoryId || 'general') !== catFilter) return false;
    }
    if (!q) return true;

    const amtStr = Number(item.amount || 0).toFixed(2);
    if (item.type === 'payment') {
      const f = (memberMap.get(item.fromMemberId)?.name || '').toLowerCase();
      const t = (memberMap.get(item.toMemberId)?.name || '').toLowerCase();
      return (
        'payment'.includes(q) ||
        f.includes(q) ||
        t.includes(q) ||
        amtStr.includes(q) ||
        (item.notes || '').toLowerCase().includes(q)
      );
    }

    const catName = (catMap.get(item.categoryId || 'general')?.name || 'general').toLowerCase();
    const payerMatch = Array.isArray(item.paidByList) && item.paidByList.length > 0
      ? item.paidByList.some(p => (memberMap.get(p.memberId)?.name || '').toLowerCase().includes(q))
      : (memberMap.get(item.paidBy)?.name || '').toLowerCase().includes(q);
    const splitMatch = (item.splits || []).some(s =>
      (memberMap.get(s.memberId)?.name || '').toLowerCase().includes(q)
    );

    return (
      (item.title || '').toLowerCase().includes(q) ||
      (item.notes || '').toLowerCase().includes(q) ||
      catName.includes(q) ||
      amtStr.includes(q) ||
      payerMatch ||
      splitMatch
    );
  });

  if (!filtered.length) {
    feedEl.innerHTML = `<div class="empty-expenses"><p>No matching entries found.</p></div>`;
    return;
  }

  const today = localISODate();
  const sorted = [...filtered].sort((a, b) => {
    const da = a.date || today;
    const db = b.date || today;
    if (db !== da) return db.localeCompare(da);
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });

  const byDate = new Map();
  for (const e of sorted) {
    const d = e.date || today;
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push(e);
  }

  feedEl.innerHTML = [...byDate.entries()]
    .map(([dateKey, items]) => {
      const rowsHtml = items
        .map(item => {
          if (item.type === 'payment') {
            const fromName = memberMap.get(item.fromMemberId)?.name || 'Former Member';
            const toName = memberMap.get(item.toMemberId)?.name || 'Former Member';
            const noteStr = item.notes ? ` · ${item.notes}` : '';
            return `
              <button type="button" class="entry-row" data-edit-payment="${esc(item.id)}">
                <div class="entry-badge payment" aria-hidden="true">⇄</div>
                <div class="entry-info">
                  <div class="entry-title">${esc(fromName)} paid ${esc(toName)}</div>
                  <div class="entry-meta">Recorded payment${esc(noteStr)}</div>
                </div>
                <div class="entry-amount payment">${formatUSD(item.amount)}</div>
              </button>
            `;
          }

          let payerLabel = 'Former Member';
          if (Array.isArray(item.paidByList) && item.paidByList.length > 1) {
            payerLabel = `${item.paidByList.length} people`;
          } else if (Array.isArray(item.paidByList) && item.paidByList.length === 1) {
            payerLabel = memberMap.get(item.paidByList[0].memberId)?.name || 'Former Member';
          } else {
            payerLabel = memberMap.get(item.paidBy)?.name || 'Former Member';
          }

          const uniqueSplitIds = new Set((item.splits || []).map(s => s.memberId));
          const allIncluded =
            group.members.length > 0 &&
            uniqueSplitIds.size === group.members.length &&
            group.members.every(m => uniqueSplitIds.has(m.id));
          const modeNote =
            item.splitMode && item.splitMode !== 'equal' ? ` (${item.splitMode})` : '';
          const forLabel = allIncluded
            ? `All (${group.members.length})${modeNote}`
            : [...uniqueSplitIds]
                .map(id => memberMap.get(id)?.name || 'Former Member')
                .join(', ') + modeNote;

          const cat = catMap.get(item.categoryId || 'general') || { icon: '🧾', name: 'General' };
          const noteSuffix = item.notes ? ` · ${item.notes}` : '';

          return `
            <button type="button" class="entry-row" data-edit-expense="${esc(item.id)}">
              <div class="entry-badge expense" aria-hidden="true">${esc(cat.icon)}</div>
              <div class="entry-info">
                <div class="entry-title">${esc(item.title)}</div>
                <div class="entry-meta">By ${esc(payerLabel)} · For ${esc(forLabel)}${esc(noteSuffix)}</div>
              </div>
              <div class="entry-amount">${formatUSD(item.amount)}</div>
            </button>
          `;
        })
        .join('');

      return `
        <div>
          <div class="date-group-label">${esc(formatDateHeading(dateKey))}</div>
          <div class="date-group-card">${rowsHtml}</div>
        </div>
      `;
    })
    .join('');
}

// ============================================================================
// Expense Modal (Equal, Shares, Exact $, % Percent, Categories & Multi-Payer)
// ============================================================================

function populateCategoryDropdown(groupId, selectedId = 'general') {
  const cats = store.getGroupCategories(groupId);
  const sel = document.getElementById('exp-category');
  sel.innerHTML = cats
    .map(c => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</option>`)
    .join('');
  sel.value = cats.some(c => c.id === selectedId) ? selectedId : 'general';
}

function allocateEqualPercentStrings(draftRows) {
  const active = draftRows.filter(r => r.included);
  if (!active.length) return;
  const splitBps = allocateByWeights(
    10000,
    active.map(r => ({ memberId: r.memberId, weight: 1 })),
    0
  );
  const bpsMap = new Map(splitBps.map(s => [s.memberId, Math.round(s.share * 100)]));
  for (const r of draftRows) {
    if (!r.included) {
      r.percent = '';
    } else {
      const bps = bpsMap.get(r.memberId) || 0;
      r.percent = (bps / 100).toFixed(bps % 100 === 0 ? 0 : 2);
    }
  }
}

function openExpenseModal(editId = null) {
  const triggerBeforeClose = resolveMenuParentTrigger(document.activeElement);
  closeFab();
  closeOverflowMenu();
  const group = store.getGroup(state.activeGroupId);
  if (!group) return;

  state.modalGroupId = group.id;
  const modal = document.getElementById('modal-expense');
  document.getElementById('exp-error').classList.add('hidden');

  const existing = editId ? group.entries.find(e => e.id === editId && e.type === 'expense') : null;
  state.editingBaseUpdatedAt = existing ? String(existing.updatedAt || '') : '';
  state.seedOffset = existing ? hashIdOffset(existing.id) : group.entries.length;

  document.getElementById('modal-expense-title').textContent = existing ? 'Edit Expense' : 'New Expense';
  document.getElementById('exp-edit-id').value = existing ? existing.id : '';
  document.getElementById('btn-delete-expense').classList.toggle('hidden', !existing);

  const auditEl = document.getElementById('exp-audit-meta');
  if (existing && (existing.createdBy || existing.updatedBy)) {
    const parts = [];
    if (existing.createdBy) parts.push(`Added by ${existing.createdBy}`);
    if (existing.updatedBy) parts.push(`Last edited by ${existing.updatedBy}`);
    auditEl.textContent = parts.join(' · ');
    auditEl.classList.remove('hidden');
  } else {
    auditEl.classList.add('hidden');
  }

  const me = store.getCurrentUser();
  const myMember = group.members.find(
    m => m.userId === me?.id || (m.phone && normalizePhone(m.phone) === me?.phone)
  );

  populateCategoryDropdown(group.id, existing?.categoryId || 'general');

  const paidSelect = document.getElementById('exp-paid-by');
  paidSelect.innerHTML =
    group.members
      .map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`)
      .join('') +
    (group.members.length >= 2 ? `<option value="__multi__">Multiple people...</option>` : '');

  const currentMemberIds = new Set(group.members.map(m => m.id));
  state.multiPayerDraft = {};
  for (const m of group.members) state.multiPayerDraft[m.id] = '';

  if (existing) {
    document.getElementById('exp-title').value = existing.title;
    document.getElementById('exp-amount').value = existing.amount;
    document.getElementById('exp-date').value = existing.date || localISODate();
    document.getElementById('exp-notes').value = existing.notes || '';

    const validExistingPayers = Array.isArray(existing.paidByList)
      ? existing.paidByList.filter(p => currentMemberIds.has(p.memberId) && Number(p.amount) > 0)
      : [];

    if (validExistingPayers.length > 1 && group.members.length >= 2) {
      paidSelect.value = '__multi__';
      for (const p of validExistingPayers) {
        const prev = Number(state.multiPayerDraft[p.memberId]) || 0;
        state.multiPayerDraft[p.memberId] = toDollars(toCents(prev) + toCents(p.amount));
      }
    } else {
      const candidatePayer =
        validExistingPayers[0]?.memberId ||
        (currentMemberIds.has(existing.paidBy) ? existing.paidBy : group.members[0]?.id);
      paidSelect.value = candidatePayer;
    }

    state.splitMode = existing.splitMode || 'equal';
    const splitMap = new Map();
    for (const s of existing.splits || []) {
      if (!currentMemberIds.has(s.memberId)) continue;
      const prev = splitMap.get(s.memberId);
      if (prev) {
        prev.share = toDollars(toCents(prev.share) + toCents(s.share));
        prev.weight = Math.round(((Number(prev.weight) || 1) + (Number(s.weight) || 1)) * 100) / 100;
      } else {
        splitMap.set(s.memberId, { ...s });
      }
    }

    state.splitDraft = group.members.map(m => {
      const sp = splitMap.get(m.id);
      // Only map stored weight into `shares` if saved in `shares` mode; otherwise default 1x!
      const numShares = sp
        ? existing.splitMode === 'shares'
          ? Math.max(1, Math.round(Number(sp.weight) || 1))
          : 1
        : 0;
      const numExact = sp && Number.isFinite(Number(sp.share)) ? Number(sp.share) : '';
      // Only pre-fill `percent` from stored weight when saved in `percent` mode (avoids 99.99%/100.01% rounding errors!)
      const pctVal =
        sp && existing.splitMode === 'percent' && Number.isFinite(Number(sp.weight))
          ? Number(sp.weight)
          : '';
      return {
        memberId: m.id,
        name: m.name,
        color: safeColor(m.color),
        included: Boolean(sp),
        shares: numShares,
        exact: numExact,
        percent: pctVal
      };
    });
  } else {
    document.getElementById('exp-title').value = '';
    document.getElementById('exp-amount').value = '';
    document.getElementById('exp-date').value = localISODate();
    document.getElementById('exp-notes').value = '';
    paidSelect.value = myMember?.id || group.members[0]?.id || '';
    state.splitMode = 'equal';
    state.splitDraft = group.members.map(m => ({
      memberId: m.id,
      name: m.name,
      color: safeColor(m.color),
      included: true,
      shares: 1,
      exact: '',
      percent: ''
    }));
  }

  renderMultiPayerBox(group);
  renderSplitRows();
  openModal(modal, '#exp-title', triggerBeforeClose);
}

function renderMultiPayerBox(group) {
  const paidVal = document.getElementById('exp-paid-by').value;
  const box = document.getElementById('multi-payer-box');
  const rowsEl = document.getElementById('multi-payer-rows');
  if (paidVal !== '__multi__') {
    box.classList.add('hidden');
    rowsEl.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  rowsEl.innerHTML = group.members
    .map(
      m => `
      <div class="split-row">
        <div class="split-person">
          <span class="avatar sm" style="background:${safeColor(m.color)}">${esc(initials(m.name))}</span>
          <span>${esc(m.name)}</span>
        </div>
        <div class="split-control">
          <span>$</span>
          <input
            type="number"
            step="0.01"
            min="0"
            max="9999999.99"
            placeholder="0.00"
            aria-label="Amount paid by ${esc(m.name)}"
            data-multipayer-id="${esc(m.id)}"
            value="${esc(state.multiPayerDraft[m.id] ?? '')}"
          />
        </div>
      </div>
    `
    )
    .join('');
  updateMultiPayerStatus();
}

function updateMultiPayerStatus() {
  const statusEl = document.getElementById('multi-payer-total');
  const targetCents = parseCentsStrict(document.getElementById('exp-amount').value);
  let sumCents = 0;
  let hasInvalid = false;

  for (const inp of document.querySelectorAll('[data-multipayer-id]')) {
    if (inp.validity?.badInput) {
      hasInvalid = true;
      break;
    }
  }

  for (const val of Object.values(state.multiPayerDraft)) {
    if (hasInvalid) break;
    if (val === '' || val === null || val === undefined) continue;
    const c = parseCentsStrict(val);
    if (!Number.isSafeInteger(c) || c < 0 || c > MAX_AMOUNT_CENTS) {
      hasInvalid = true;
      break;
    }
    sumCents += c;
  }

  if (hasInvalid) {
    statusEl.textContent = 'Invalid dollar input';
    statusEl.style.color = '#c0392b';
    return;
  }

  if (Number.isSafeInteger(targetCents) && targetCents > 0) {
    const diff = targetCents - sumCents;
    if (diff === 0) {
      statusEl.textContent = `✓ Paid sum: ${formatUSD(toDollars(sumCents))}`;
      statusEl.style.color = '#1e8449';
    } else {
      statusEl.textContent = `Paid: ${formatUSD(toDollars(sumCents))} (${
        diff > 0
          ? `${formatUSD(toDollars(diff))} left`
          : `${formatUSD(toDollars(Math.abs(diff)))} over`
      })`;
      statusEl.style.color = '#c0392b';
    }
  } else {
    statusEl.textContent = `Paid sum: ${formatUSD(toDollars(sumCents))}`;
    statusEl.style.color = '#526277';
  }
}

function computeSplitPreviewMap() {
  const amountCents = parseCentsStrict(document.getElementById('exp-amount').value);
  const validAmount =
    Number.isSafeInteger(amountCents) && amountCents > 0 && amountCents <= MAX_AMOUNT_CENTS;
  if (!validAmount || state.splitMode === 'exact') return new Map();

  const amount = toDollars(amountCents);
  try {
    const calc = buildSplits(amount, state.splitMode, state.splitDraft, state.seedOffset);
    return new Map(calc.map(c => [c.memberId, c.share]));
  } catch {
    // In `percent` mode while typing (before reaching 100%), still compute live individual `amount * pct / 100` previews!
    if (state.splitMode === 'percent') {
      const approxMap = new Map();
      for (const r of state.splitDraft) {
        const bps = parseCentsStrict(r.percent);
        if (Number.isSafeInteger(bps) && bps > 0 && bps <= 10000) {
          approxMap.set(r.memberId, toDollars(Math.round((amountCents * bps) / 10000)));
        }
      }
      return approxMap;
    }
    return new Map();
  }
}

function updateSplitPreviewsInPlace() {
  const previewMap = computeSplitPreviewMap();
  document.querySelectorAll('[data-split-preview]').forEach(span => {
    const mid = span.dataset.splitPreview;
    span.textContent = previewMap.has(mid) ? formatUSD(previewMap.get(mid)) : '';
  });
}

function renderSplitRows() {
  document.querySelectorAll('[data-split-mode]').forEach(btn => {
    const active = btn.dataset.splitMode === state.splitMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const amountCents = parseCentsStrict(document.getElementById('exp-amount').value);
  const validAmount =
    Number.isSafeInteger(amountCents) && amountCents > 0 && amountCents <= MAX_AMOUNT_CENTS;
  const previewMap = computeSplitPreviewMap();

  const rowsEl = document.getElementById('exp-split-rows');
  rowsEl.innerHTML = state.splitDraft
    .map(row => {
      const safeShares = Math.max(0, Math.trunc(Number(row.shares) || 0));
      let controlHtml = '';
      if (state.splitMode === 'equal') {
        const shareTxt =
          row.included && validAmount ? formatUSD(previewMap.get(row.memberId) || 0) : '';
        controlHtml = `
          <span data-split-preview="${esc(row.memberId)}" style="color:#526277;font-size:0.8rem;">${esc(shareTxt)}</span>
          <input
            type="checkbox"
            aria-label="Include ${esc(row.name)} in split"
            data-split-check="${esc(row.memberId)}"
            ${row.included ? 'checked' : ''}
          />
        `;
      } else if (state.splitMode === 'shares') {
        const shareTxt =
          safeShares > 0 && validAmount ? formatUSD(previewMap.get(row.memberId) || 0) : '$0.00';
        controlHtml = `
          <span data-split-preview="${esc(row.memberId)}" style="color:#526277;font-size:0.78rem;margin-right:4px;">${esc(shareTxt)}</span>
          <button type="button" class="stepper-btn" aria-label="Decrease shares for ${esc(row.name)}" data-share-step="-1" data-member="${esc(row.memberId)}">−</button>
          <strong style="min-width:24px;text-align:center;">${safeShares}x</strong>
          <button type="button" class="stepper-btn" aria-label="Increase shares for ${esc(row.name)}" data-share-step="1" data-member="${esc(row.memberId)}">+</button>
        `;
      } else if (state.splitMode === 'percent') {
        const shareTxt =
          previewMap.has(row.memberId) && validAmount
            ? formatUSD(previewMap.get(row.memberId))
            : '';
        controlHtml = `
          <span data-split-preview="${esc(row.memberId)}" style="color:#526277;font-size:0.78rem;">${esc(shareTxt)}</span>
          <input
            type="number"
            step="0.01"
            min="0"
            max="100"
            placeholder="0"
            aria-label="Percentage share for ${esc(row.name)}"
            data-split-percent="${esc(row.memberId)}"
            value="${esc(row.percent)}"
          />
          <span>%</span>
        `;
      } else {
        controlHtml = `
          <span>$</span>
          <input
            type="number"
            step="0.01"
            min="0"
            max="9999999.99"
            placeholder="0.00"
            aria-label="Exact dollar share for ${esc(row.name)}"
            data-split-exact="${esc(row.memberId)}"
            value="${esc(row.exact)}"
          />
        `;
      }

      return `
        <div class="split-row">
          <div class="split-person">
            <span class="avatar sm" style="background:${safeColor(row.color)}">${esc(initials(row.name))}</span>
            <span>${esc(row.name)}</span>
          </div>
          <div class="split-control">${controlHtml}</div>
        </div>
      `;
    })
    .join('');

  updateSplitHint();
}

function updateSplitHint() {
  const hintEl = document.getElementById('exp-split-hint');
  if (state.splitMode === 'percent') {
    for (const inp of document.querySelectorAll('[data-split-percent]')) {
      if (inp.validity?.badInput) {
        hintEl.textContent = 'Enter a valid percentage';
        hintEl.style.color = '#c0392b';
        return;
      }
    }
    try {
      const { remainingBps } = inspectPercentInputs(state.splitDraft);
      if (remainingBps === 0) {
        hintEl.textContent = '✓ Percentages add up to 100%';
        hintEl.style.color = '#1e8449';
      } else {
        const diff = (Math.abs(remainingBps) / 100).toFixed(2);
        hintEl.textContent =
          remainingBps > 0 ? `${diff}% left to reach 100%` : `${diff}% over 100%`;
        hintEl.style.color = '#c0392b';
      }
    } catch (err) {
      hintEl.textContent = err.message;
      hintEl.style.color = '#c0392b';
    }
    return;
  }

  if (state.splitMode !== 'exact') {
    hintEl.textContent = '';
    return;
  }

  for (const inp of document.querySelectorAll('[data-split-exact]')) {
    if (inp.validity?.badInput) {
      hintEl.textContent = 'Enter a valid dollar amount';
      hintEl.style.color = '#c0392b';
      return;
    }
  }

  const rawAmt = document.getElementById('exp-amount').value;
  const targetCents = parseCentsStrict(rawAmt);
  if (!Number.isSafeInteger(targetCents) || targetCents <= 0 || targetCents > MAX_AMOUNT_CENTS) {
    const partialSum = state.splitDraft.reduce((s, r) => {
      const c = parseCentsStrict(r.exact);
      return Number.isSafeInteger(c) && c > 0 ? s + c : s;
    }, 0);
    hintEl.textContent = partialSum > 0 ? `Assigned: ${formatUSD(toDollars(partialSum))}` : '';
    hintEl.style.color = '#526277';
    return;
  }

  try {
    const { remainingCents } = inspectExactInputs(toDollars(targetCents), state.splitDraft);
    if (remainingCents === 0) {
      hintEl.textContent = '✓ Exact amounts match total';
      hintEl.style.color = '#1e8449';
    } else {
      hintEl.textContent =
        remainingCents > 0
          ? `${formatUSD(toDollars(remainingCents))} left to assign`
          : `${formatUSD(toDollars(Math.abs(remainingCents)))} over total`;
      hintEl.style.color = '#c0392b';
    }
  } catch (err) {
    hintEl.textContent = err.message;
    hintEl.style.color = '#c0392b';
  }
}

// ============================================================================
// Payment Modal, Person Detail Modal, Expenditure Donut Chart & Summary Export
// ============================================================================

function openPaymentModal({ editId = null, fromId = null, toId = null, amount = '' } = {}) {
  const triggerBeforeClose = resolveMenuParentTrigger(document.activeElement);
  closeFab();
  closeOverflowMenu();
  const group = store.getGroup(state.activeGroupId);
  if (!group) return;

  const summary = calculateGroupSummary(group, store.getGroupCategories(group.id));
  const peopleForPayment = summary.memberStats.map(s => s.member);
  if (peopleForPayment.length < 2) {
    showToast('Add at least 2 people to record a payment.');
    return;
  }

  state.modalGroupId = group.id;
  const existing = editId ? group.entries.find(e => e.id === editId && e.type === 'payment') : null;
  document.getElementById('modal-payment-title').textContent = existing
    ? 'Edit Payment'
    : 'New Payment';
  document.getElementById('pay-edit-id').value = existing ? existing.id : '';
  document.getElementById('btn-delete-payment').classList.toggle('hidden', !existing);
  document.getElementById('pay-error').classList.add('hidden');

  const opts = peopleForPayment
    .map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`)
    .join('');
  const fromSel = document.getElementById('pay-from');
  const toSel = document.getElementById('pay-to');
  fromSel.innerHTML = opts;
  toSel.innerHTML = opts;

  if (existing) {
    fromSel.value = existing.fromMemberId;
    toSel.value = existing.toMemberId;
    document.getElementById('pay-amount').value = existing.amount;
    document.getElementById('pay-date').value = existing.date || localISODate();
    document.getElementById('pay-notes').value = existing.notes || '';
  } else {
    fromSel.value = fromId || peopleForPayment[0].id;
    toSel.value = toId || peopleForPayment[1].id;
    document.getElementById('pay-amount').value = amount || '';
    document.getElementById('pay-date').value = localISODate();
    document.getElementById('pay-notes').value = '';
  }

  openModal(
    document.getElementById('modal-payment'),
    amount ? '#btn-save-payment' : '#pay-amount',
    triggerBeforeClose
  );
}

function openMemberDetailModal(memberId) {
  const group = store.getGroup(state.activeGroupId);
  if (!group) return;
  const summary = calculateGroupSummary(group, store.getGroupCategories(group.id));
  const st = summary.memberStats.find(s => s.member.id === memberId);
  if (!st || st.member.isFormer) return;

  state.modalGroupId = group.id;
  const me = store.getCurrentUser();
  const isMe =
    st.member.userId === me?.id ||
    (st.member.phone && normalizePhone(st.member.phone) === me?.phone);

  document.getElementById('modal-member-detail-title').textContent = st.member.name;
  document.getElementById('detail-member-id').value = st.member.id;
  document.getElementById('detail-member-name').value = st.member.name;
  document.getElementById('detail-member-error').classList.add('hidden');

  const cls = st.netCents > 0 ? 'pos' : st.netCents < 0 ? 'neg' : '';
  document.getElementById('detail-member-stats').innerHTML = `
    <div class="stat-tile">
      <div class="stat-tile-label">Net Balance</div>
      <div class="stat-tile-val kpi-value ${cls}">${formatUSD(st.net, { showPlus: true })}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Phone</div>
      <div class="stat-tile-val" style="font-size:0.86rem;">${esc(
        st.member.phone ? formatPhone(st.member.phone) : 'Not linked'
      )}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Total Paid</div>
      <div class="stat-tile-val">${formatUSD(st.totalPaid)}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Total Share</div>
      <div class="stat-tile-val">${formatUSD(st.totalShare)}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Expenses Involved</div>
      <div class="stat-tile-val">${st.expenseCount}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Payments Logged</div>
      <div class="stat-tile-val">${st.paymentCount}</div>
    </div>
  `;

  const canRem = !isMe && store.canRemoveMember(group, st.member.id);
  document.getElementById('btn-detail-remove').classList.toggle('hidden', !canRem);

  openModal(document.getElementById('modal-member-detail'), '#detail-member-name');
}

function openChartsModal() {
  const triggerBeforeClose = resolveMenuParentTrigger(document.activeElement);
  closeOverflowMenu();
  const group = store.getGroup(state.activeGroupId);
  if (!group) return;
  state.modalGroupId = group.id;
  renderChartsContent();
  openModal(document.getElementById('modal-charts'), null, triggerBeforeClose);
}

function renderChartsContent() {
  const group = store.getGroup(state.modalGroupId || state.activeGroupId);
  if (!group) return;
  const categories = store.getGroupCategories(group.id);
  const summary = calculateGroupSummary(group, categories);

  document.querySelectorAll('[data-chart-mode]').forEach(btn => {
    const active = btn.dataset.chartMode === state.chartMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  const wrap = document.getElementById('chart-donut-wrap');
  const legend = document.getElementById('chart-legend-list');

  if (summary.totalSpent <= 0) {
    wrap.innerHTML = `<p class="helper-note" style="padding:20px 0;">No expenses logged yet.</p>`;
    legend.innerHTML = '';
    return;
  }

  const slices =
    state.chartMode === 'person'
      ? summary.memberStats
          .filter(s => s.totalShare > 0 || s.totalPaid > 0)
          .sort((a, b) => b.totalShare - a.totalShare || b.totalPaid - a.totalPaid)
          .map(s => ({
            label: s.member.name,
            sub: `Paid out-of-pocket: ${formatUSD(s.totalPaid)}`,
            rightPrefix: 'Share ',
            amount: s.totalShare,
            pct: s.sharePct,
            color: safeColor(s.member.color)
          }))
      : summary.categoryStats.map(c => ({
          label: `${c.category.icon} ${c.category.name}`,
          sub: `${c.count} expense${c.count === 1 ? '' : 's'}`,
          rightPrefix: '',
          amount: c.amount,
          pct: c.pct,
          color: safeColor(c.category.color)
        }));

  const nonZeroSlices = slices.filter(s => s.pct > 0);
  const radius = 64;
  const circumference = 2 * Math.PI * radius;
  let circlesHtml = '';

  if (nonZeroSlices.length === 1) {
    circlesHtml = `<circle cx="84" cy="84" r="${radius}" fill="transparent" stroke="${nonZeroSlices[0].color}" stroke-width="24" />`;
  } else {
    let offset = 0;
    circlesHtml = nonZeroSlices
      .map(sl => {
        const rawLen = (sl.pct / 100) * circumference;
        const visibleLen = Math.max(0.5, rawLen - 1.5);
        const svgSeg = `<circle cx="84" cy="84" r="${radius}" fill="transparent" stroke="${sl.color}" stroke-width="24" stroke-dasharray="${visibleLen.toFixed(
          2
        )} ${circumference.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(
          2
        )}" transform="rotate(-90 84 84)" />`;
        offset += rawLen;
        return svgSeg;
      })
      .join('');
  }

  wrap.innerHTML = `
    <div style="text-align:center;">
      <svg width="168" height="168" viewBox="0 0 168 168" role="img" aria-label="Total expenditure donut chart">
        <circle cx="84" cy="84" r="${radius}" fill="transparent" stroke="#f1f5f9" stroke-width="24" />
        ${circlesHtml}
        <text x="84" y="80" text-anchor="middle" font-size="11" fill="#526277" font-weight="600">TOTAL</text>
        <text x="84" y="98" text-anchor="middle" font-size="14" fill="#1e293b" font-weight="700">${esc(
          formatUSD(summary.totalSpent)
        )}</text>
      </svg>
      <div class="helper-note">${
        state.chartMode === 'person'
          ? 'Breakdown by each person’s consumption share'
          : 'Breakdown of total spending by category'
      }</div>
    </div>
  `;

  legend.innerHTML = slices
    .map(
      sl => `
      <div class="legend-row">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <span class="legend-swatch" style="background:${sl.color}"></span>
          <div style="min-width:0;">
            <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(
              sl.label
            )}</div>
            <div style="font-size:0.75rem;color:#526277;">${esc(sl.sub)}</div>
          </div>
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <strong>${esc(sl.rightPrefix)}${formatUSD(sl.amount)}</strong>
          <div style="font-size:0.74rem;color:#526277;">${sl.pct.toFixed(1)}%</div>
        </div>
      </div>
    `
    )
    .join('');
}

function openSummaryModal() {
  const triggerBeforeClose = resolveMenuParentTrigger(document.activeElement);
  closeOverflowMenu();
  const group = store.getGroup(state.activeGroupId);
  if (!group) return;
  state.modalGroupId = group.id;
  renderSummaryModalContent();
  openModal(document.getElementById('modal-summary'), '#btn-export-pdf', triggerBeforeClose);
}

function renderSummaryModalContent() {
  const group = store.getGroup(state.modalGroupId || state.activeGroupId);
  if (!group) return;
  const summary = calculateGroupSummary(group, store.getGroupCategories(group.id));
  document.getElementById('summary-preview-box').textContent = buildShareableSummary(
    group,
    summary
  );
}

function downloadGroupCSV() {
  const group = store.getGroup(state.modalGroupId || state.activeGroupId);
  if (!group) return;
  const cats = store.getGroupCategories(group.id);
  const summary = calculateGroupSummary(group, cats);
  const csv = buildGroupCSV(group, summary, cats);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const slug = group.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'hisab';
  a.href = url;
  a.download = `Summary-${slug}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Downloaded Excel/CSV summary!');
}

function printGroupPDFSummary() {
  const group = store.getGroup(state.modalGroupId || state.activeGroupId);
  if (!group) return;
  const cats = store.getGroupCategories(group.id);
  const catMap = new Map(cats.map(c => [c.id, c]));
  const memMap = new Map(group.members.map(m => [m.id, m.name]));
  const summary = calculateGroupSummary(group, cats);

  const balancesRows = summary.memberStats
    .map(
      s => `
      <tr>
        <td>${esc(s.member.name)}</td>
        <td style="text-align:right">${formatUSD(s.totalPaid)}</td>
        <td style="text-align:right">${formatUSD(s.totalShare)}</td>
        <td style="text-align:right">${formatUSD(s.netPayments, { showPlus: true })}</td>
        <td style="text-align:right;font-weight:700;color:${
          s.netCents > 0 ? '#1e8449' : s.netCents < 0 ? '#c0392b' : '#475569'
        }">${formatUSD(s.net, { showPlus: true })}</td>
      </tr>`
    )
    .join('');

  const transferRows = summary.settlements.length
    ? summary.settlements
        .map(
          t =>
            `<li><strong>${esc(t.from.name)}</strong> pays <strong>${esc(
              t.to.name
            )}</strong>: <strong>${formatUSD(t.amount)}</strong></li>`
        )
        .join('')
    : `<li>All settled up ($0.00 owed)</li>`;

  const entryRows = [...group.entries]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .map(e => {
      if (e.type === 'payment') {
        return `<tr>
          <td>${esc(e.date || '')}</td>
          <td>Payment: ${esc(memMap.get(e.fromMemberId) || 'Former Member')} → ${esc(
            memMap.get(e.toMemberId) || 'Former Member'
          )}</td>
          <td>—</td>
          <td>—</td>
          <td style="text-align:right">${formatUSD(e.amount)}</td>
        </tr>`;
      }
      const cat = catMap.get(e.categoryId || 'general');
      const payerStr =
        Array.isArray(e.paidByList) && e.paidByList.length > 1
          ? e.paidByList
              .map(p => `${memMap.get(p.memberId) || 'Former Member'} (${formatUSD(p.amount)})`)
              .join(', ')
          : memMap.get(e.paidBy) || 'Former Member';
      const forStr = (e.splits || [])
        .map(s => memMap.get(s.memberId) || 'Former Member')
        .join(', ');
      return `<tr>
        <td>${esc(e.date || '')}</td>
        <td>${esc(e.title)} <span style="color:#64748b;font-size:12px;">(By ${esc(
          payerStr
        )})</span></td>
        <td>${esc(forStr)}</td>
        <td>${esc(cat ? cat.name : 'General')}</td>
        <td style="text-align:right">${formatUSD(e.amount)}</td>
      </tr>`;
    })
    .join('');

  const docHtml = `<!DOCTYPE html>
  <html lang="en"><head><meta charset="UTF-8" /><title>${esc(group.name)} — Summary</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 32px; color: #1e293b; }
    h1 { color: #263849; margin-bottom: 4px; }
    h2 { font-size: 15px; margin-top: 24px; color: #263849; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12.5px; }
    th, td { padding: 8px; border-bottom: 1px solid #e2e8f0; text-align: left; }
    ul { margin-top: 8px; padding-left: 20px; font-size: 14px; line-height: 1.6; }
  </style></head><body>
    <h1>${esc(group.name)}</h1>
    <p style="color:#64748b;font-size:13px;">Group Code: ${esc(
      group.code
    )} · Total Group Expenditure: <strong>${formatUSD(summary.totalSpent)}</strong></p>
    <h2>Suggested Payments to Settle Up</h2>
    <ul>${transferRows}</ul>
    <h2>Member Balances</h2>
    <table><thead><tr><th>Person</th><th style="text-align:right">Paid</th><th style="text-align:right">Share</th><th style="text-align:right">Settled</th><th style="text-align:right">Net Balance</th></tr></thead><tbody>${balancesRows}</tbody></table>
    <h2>Expenses &amp; Payments</h2>
    <table><thead><tr><th>Date</th><th>Description</th><th>For</th><th>Category</th><th style="text-align:right">Amount</th></tr></thead><tbody>${entryRows}</tbody></table>
  </body></html>`;

  const win = window.open('', '_blank', 'width=820,height=900');
  if (win) {
    win.opener = null;
    win.document.open();
    win.document.write(docHtml);
    win.document.close();
    setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        // ignore
      }
    }, 150);
    return;
  }

  // Fallback for popup-blocked mobile browsers / standalone PWAs: print via hidden iframe!
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const idoc = iframe.contentWindow?.document;
  if (idoc) {
    idoc.open();
    idoc.write(docHtml);
    idoc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => iframe.remove(), 2000);
    }, 150);
  }
}

// ============================================================================
// Search by Phone Number / Add Person & Create/Join Group Modals
// ============================================================================

function openPersonModal() {
  const triggerBeforeClose = resolveMenuParentTrigger(document.activeElement);
  closeFab();
  closeDrawer();
  closeOverflowMenu();
  const group = store.getGroup(state.activeGroupId);
  state.modalGroupId = group ? group.id : null;

  document.getElementById('modal-person-title').textContent = group
    ? `Add Person to ${group.name}`
    : 'Search People by Phone';
  document.getElementById('person-search-phone').value = '';
  document.getElementById('manual-person-name').value = '';
  document.getElementById('manual-person-phone').value = '';
  document.getElementById('person-include-existing').checked = false;
  document.getElementById('person-error').classList.add('hidden');
  document.getElementById('form-manual-person').classList.toggle('hidden', !group);
  document.getElementById('manual-person-divider').classList.toggle('hidden', !group);
  document
    .getElementById('midtrip-equal-wrap')
    .classList.toggle(
      'hidden',
      !group || !group.entries.some(e => e.type === 'expense' && e.splitMode === 'equal')
    );

  renderPhoneSearchResults('');
  openModal(document.getElementById('modal-person'), '#person-search-phone', triggerBeforeClose);
  if (store.cloud.enabled) {
    store.pollCloud().catch(() => {});
  }
}

function renderPhoneSearchResults(query) {
  const container = document.getElementById('phone-search-results');
  const group = store.getGroup(state.modalGroupId || state.activeGroupId);
  const trimmed = String(query || '').trim();

  if (!trimmed) {
    container.innerHTML = `<p class="helper-note">Enter phone digits (e.g. <code>555</code>) or a name above to search registered users.</p>`;
    return;
  }

  const matches = store.searchByPhone(trimmed);
  if (!matches.length) {
    container.innerHTML = `<p class="helper-note">No registered user found matching "${esc(
      trimmed
    )}".${group ? ' You can add them manually below!' : ''}</p>`;
    return;
  }

  container.innerHTML = matches
    .map(u => {
      const inGroup = group?.members.some(
        m => m.userId === u.id || (m.phone && normalizePhone(m.phone) === u.phone)
      );
      let actionHtml = '';
      if (group) {
        actionHtml = inGroup
          ? `<span style="font-size:0.76rem;color:#1e8449;font-weight:600;">In group ✓</span>`
          : `<button type="button" class="btn btn-primary btn-sm" data-add-found-user="${esc(
              u.id
            )}">+ Add</button>`;
      } else {
        actionHtml = `<button type="button" class="btn btn-primary btn-sm" data-start-group-user="${esc(
          u.id
        )}">New Group</button>`;
      }

      return `
        <div class="search-result-row">
          <div class="search-result-meta">
            <span class="avatar sm" style="background:${safeColor(u.color)}">${esc(
              initials(u.name)
            )}</span>
            <div>
              <div style="font-weight:600;font-size:0.88rem;">${esc(u.name)}</div>
              <div class="search-result-phone">${esc(formatPhone(u.phone))}</div>
            </div>
          </div>
          ${actionHtml}
        </div>
      `;
    })
    .join('');
}

function openGroupModal(mode = 'create') {
  const triggerBeforeClose = resolveMenuParentTrigger(document.activeElement);
  closeFab();
  closeDrawer();
  closeOverflowMenu();
  state.modalGroupId = null;
  const isCreate = mode === 'create';
  document.getElementById('modal-group-title').textContent = isCreate
    ? 'New Group'
    : 'Join Group with Code';
  document.getElementById('form-create-group').classList.toggle('hidden', !isCreate);
  document.getElementById('form-join-group').classList.toggle('hidden', isCreate);
  document.getElementById('group-create-error').classList.add('hidden');
  document.getElementById('group-join-error').classList.add('hidden');

  state.stagedGroupMembers = [];
  document.getElementById('new-group-name').value = '';
  document.getElementById('group-member-search').value = '';
  document.getElementById('join-code-input').value = '';
  renderGroupPhoneMatches('');
  renderStagedMembers();

  openModal(
    document.getElementById('modal-group'),
    isCreate ? '#new-group-name' : '#join-code-input',
    triggerBeforeClose
  );
}

function renderGroupPhoneMatches(query) {
  const el = document.getElementById('group-phone-matches');
  if (!query.trim()) {
    el.innerHTML = '';
    return;
  }
  const matches = store
    .searchByPhone(query)
    .filter(u => !state.stagedGroupMembers.some(s => s.userId === u.id));

  el.innerHTML = matches
    .map(
      u => `
      <div class="search-result-row">
        <div class="search-result-meta">
          <span class="avatar sm" style="background:${safeColor(u.color)}">${esc(
            initials(u.name)
          )}</span>
          <div>
            <div style="font-weight:600;font-size:0.85rem;">${esc(u.name)}</div>
            <div class="search-result-phone">${esc(formatPhone(u.phone))}</div>
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-stage-user="${esc(
          u.id
        )}">+ Add</button>
      </div>
    `
    )
    .join('');
}

function stageRawMemberInput(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) return false;
  const me = store.getCurrentUser();

  // Unicode-aware letter check (`\p{L}`) so non-Latin names (Hindi, Chinese, Arabic, Cyrillic, etc.) work cleanly!
  const purePhone = !/\p{L}/u.test(raw);
  let parsedName = raw;
  let parsedDigits = '';

  if (purePhone) {
    parsedDigits = normalizePhone(raw);
    if (parsedDigits.length < 7 || parsedDigits.length > 15) {
      throw new Error('Enter 7–15 phone digits, or type a name.');
    }
    parsedName = formatPhone(parsedDigits);
  } else {
    const trailingPhoneMatch = /^(.+?)\s+([+()\d][\d\s().+-]{5,})$/u.exec(raw);
    if (trailingPhoneMatch) {
      const candDigits = normalizePhone(trailingPhoneMatch[2]);
      if (candDigits.length >= 7 && candDigits.length <= 15) {
        parsedName = trailingPhoneMatch[1].trim();
        parsedDigits = candDigits;
      }
    }
  }

  const matchedUser = parsedDigits ? store.db.users.find(u => u.phone === parsedDigits) : null;

  if (me) {
    if (
      (matchedUser && matchedUser.id === me.id) ||
      (parsedDigits && parsedDigits === me.phone) ||
      (!parsedDigits && parsedName.toLowerCase() === me.name.toLowerCase())
    ) {
      throw new Error('You are automatically included in the group.');
    }
  }

  if (matchedUser) {
    if (!state.stagedGroupMembers.some(s => s.userId === matchedUser.id)) {
      state.stagedGroupMembers.push({
        userId: matchedUser.id,
        name: matchedUser.name,
        phone: matchedUser.phone,
        color: matchedUser.color
      });
    }
    return true;
  }

  const isDup = state.stagedGroupMembers.some(
    s =>
      (parsedDigits && s.phone && normalizePhone(s.phone) === parsedDigits) ||
      s.name.toLowerCase() === parsedName.toLowerCase()
  );
  if (isDup) {
    throw new Error(`${parsedName} is already added.`);
  }

  state.stagedGroupMembers.push({
    userId: null,
    name: parsedName.slice(0, 60),
    phone: parsedDigits,
    color: null
  });
  return true;
}

function renderStagedMembers() {
  const el = document.getElementById('staged-members');
  el.innerHTML = state.stagedGroupMembers
    .map(
      (m, idx) => `
      <span class="staged-pill">
        ${esc(m.name)}${
          m.phone && m.name !== formatPhone(m.phone) ? ` (${esc(formatPhone(m.phone))})` : ''
        }
        <button type="button" data-unstage-idx="${idx}" aria-label="Remove ${esc(m.name)}">✕</button>
      </span>
    `
    )
    .join('');
}

// ============================================================================
// UI Helpers (Drawer, Overflow Menu, FAB, Accessible Modals & Focus Trap)
// ============================================================================

function resolveMenuParentTrigger(el) {
  if (!el || typeof el.closest !== 'function') return el;
  if (el.closest('#fab-menu')) return document.getElementById('fab-main');
  if (el.closest('#group-overflow-menu')) return document.getElementById('btn-group-menu');
  if (
    el.closest('#sidebar') &&
    window.matchMedia &&
    window.matchMedia('(max-width: 768px)').matches
  ) {
    return document.getElementById('btn-menu');
  }
  return el;
}

function openDrawer() {
  closeFab();
  closeOverflowMenu();
  document.getElementById('sidebar').classList.add('open');
  document.getElementById('drawer-backdrop').classList.remove('hidden');
  document.getElementById('btn-menu').setAttribute('aria-expanded', 'true');
}

function closeDrawer({ restoreToggleFocus = false } = {}) {
  const sidebar = document.getElementById('sidebar');
  const menuBtn = document.getElementById('btn-menu');
  if (restoreToggleFocus && sidebar?.contains(document.activeElement)) {
    menuBtn?.focus?.();
  }
  sidebar?.classList.remove('open');
  document.getElementById('drawer-backdrop')?.classList.add('hidden');
  menuBtn?.setAttribute('aria-expanded', 'false');
}

function toggleOverflowMenu() {
  closeFab();
  state.overflowOpen = !state.overflowOpen;
  const menu = document.getElementById('group-overflow-menu');
  menu.classList.toggle('hidden', !state.overflowOpen);
  document.getElementById('btn-group-menu').setAttribute('aria-expanded', String(state.overflowOpen));
  if (state.overflowOpen) {
    setTimeout(() => menu.querySelector('[role="menuitem"]')?.focus?.(), 15);
  }
}

function closeOverflowMenu({ restoreToggleFocus = false } = {}) {
  state.overflowOpen = false;
  const menu = document.getElementById('group-overflow-menu');
  const btn = document.getElementById('btn-group-menu');
  if (restoreToggleFocus && menu?.contains(document.activeElement)) {
    btn?.focus?.();
  }
  menu?.classList.add('hidden');
  btn?.setAttribute('aria-expanded', 'false');
}

function toggleFab() {
  closeOverflowMenu();
  state.fabOpen = !state.fabOpen;
  const fabBtn = document.getElementById('fab-main');
  fabBtn.classList.toggle('open', state.fabOpen);
  fabBtn.setAttribute('aria-expanded', String(state.fabOpen));
  const menu = document.getElementById('fab-menu');
  menu.classList.toggle('hidden', !state.fabOpen);
}

function closeFab({ restoreToggleFocus = false } = {}) {
  state.fabOpen = false;
  const fabBtn = document.getElementById('fab-main');
  const menu = document.getElementById('fab-menu');
  if (restoreToggleFocus && menu?.contains(document.activeElement)) {
    fabBtn?.focus?.();
  }
  if (fabBtn) {
    fabBtn.classList.remove('open');
    fabBtn.setAttribute('aria-expanded', 'false');
  }
  menu?.classList.add('hidden');
}

function openModal(modalEl, focusSelector, explicitTrigger = null) {
  lastModalTrigger = explicitTrigger || resolveMenuParentTrigger(document.activeElement);
  document.getElementById('app-view')?.setAttribute('inert', '');
  document.getElementById('auth-view')?.setAttribute('inert', '');
  modalEl.classList.remove('hidden');
  const focusTarget = focusSelector
    ? modalEl.querySelector(focusSelector)
    : modalEl.querySelector('input:not([type="hidden"]), select, button');
  setTimeout(() => focusTarget?.focus?.(), 25);
}

function closeAllModals({ restoreFocus = true } = {}) {
  document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
  document.getElementById('app-view')?.removeAttribute('inert');
  document.getElementById('auth-view')?.removeAttribute('inert');
  state.modalGroupId = null;
  state.editingBaseUpdatedAt = '';
  if (
    restoreFocus &&
    lastModalTrigger &&
    typeof lastModalTrigger.focus === 'function' &&
    lastModalTrigger.offsetParent !== null
  ) {
    lastModalTrigger.focus();
  }
  lastModalTrigger = null;
}

function openCloudModal({ fromInvite = false } = {}) {
  const triggerBeforeClose = resolveMenuParentTrigger(document.activeElement);
  closeDrawer();
  closeFab();
  closeOverflowMenu();
  document.getElementById('cloud-error').classList.add('hidden');

  const invite = fromInvite ? store.pendingSyncInvite : null;
  const inviteBanner = document.getElementById('cloud-invite-banner');
  if (invite) {
    inviteBanner.textContent = `Shared Cloud Sync invite detected (${invite.url}). Click Save below to connect!`;
    inviteBanner.classList.remove('hidden');
    document.getElementById('cloud-enabled').checked = true;
    document.getElementById('cloud-url').value = invite.url;
    document.getElementById('cloud-key').value = invite.anonKey;
  } else {
    inviteBanner.classList.add('hidden');
    document.getElementById('cloud-enabled').checked = store.cloud.enabled;
    document.getElementById('cloud-url').value = store.cloud.url || '';
    document.getElementById('cloud-key').value = store.cloud.anonKey || '';
  }

  document.getElementById('sync-invite-box').classList.toggle('hidden', !store.cloud.enabled);
  document.getElementById('btn-reset-demo').classList.toggle('hidden', store.cloud.enabled);
  openModal(document.getElementById('modal-cloud'), '#cloud-enabled', triggerBeforeClose);
}

// ============================================================================
// Event Listeners
// ============================================================================

function bindEvents() {
  document.addEventListener('keydown', e => {
    const activeOverlay = document.querySelector('.modal-overlay:not(.hidden)');
    if (e.key === 'Escape') {
      if (activeOverlay) {
        e.preventDefault();
        store.clearPendingSyncInvite();
        closeAllModals();
      } else if (state.overflowOpen) {
        e.preventDefault();
        closeOverflowMenu({ restoreToggleFocus: true });
      } else if (state.fabOpen) {
        e.preventDefault();
        closeFab({ restoreToggleFocus: true });
      } else if (document.getElementById('sidebar')?.classList.contains('open')) {
        e.preventDefault();
        closeDrawer({ restoreToggleFocus: true });
      }
      return;
    }

    // Arrow key navigation inside Group Overflow Menu
    if (state.overflowOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const items = [
        ...document.querySelectorAll('#group-overflow-menu [role="menuitem"]')
      ];
      if (!items.length) return;
      e.preventDefault();
      const idx = items.indexOf(document.activeElement);
      const nextIdx =
        e.key === 'ArrowDown'
          ? (idx + 1) % items.length
          : (idx - 1 + items.length) % items.length;
      items[nextIdx]?.focus?.();
      return;
    }

    if (e.key === 'Tab' && activeOverlay) {
      const focusables = [
        ...activeOverlay.querySelectorAll(
          'button:not([disabled]):not(.hidden), input:not([disabled]):not([type="hidden"]), select:not([disabled])'
        )
      ].filter(el => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  document.addEventListener('click', e => {
    if (state.fabOpen && !e.target.closest('#fab-container')) {
      closeFab();
    }
    if (state.overflowOpen && !e.target.closest('.overflow-wrap')) {
      closeOverflowMenu();
    }
  });

  // Auth Tabs & Submit
  document.getElementById('tab-signin').addEventListener('click', () => {
    state.authMode = 'signin';
    document.getElementById('auth-error').classList.add('hidden');
    renderAuthView();
  });
  document.getElementById('tab-signup').addEventListener('click', () => {
    state.authMode = 'signup';
    document.getElementById('auth-error').classList.add('hidden');
    renderAuthView();
  });

  document.getElementById('auth-form').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = document.getElementById('auth-error');
    const submitBtn = document.getElementById('auth-submit-btn');
    errEl.classList.add('hidden');
    const name = document.getElementById('auth-name').value;
    const phone = document.getElementById('auth-phone').value;
    const pin = document.getElementById('auth-pin').value;

    submitBtn.disabled = true;
    try {
      if (state.authMode === 'signup') {
        await store.signUpAsync({ name, phone, pin });
        showToast('Account created!');
      } else {
        await store.signInAsync({ phone, pin });
      }
      document.getElementById('auth-pin').value = '';
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('demo-user-pills').addEventListener('click', e => {
    const btn = e.target.closest('[data-demo-login]');
    if (!btn) return;
    document.getElementById('auth-error').classList.add('hidden');
    try {
      store.quickLogin(btn.dataset.demoLogin);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-signout').addEventListener('click', () => {
    closeDrawer();
    state.authMode = 'signin';
    state.expenseSearch = '';
    state.expenseCategoryFilter = 'all';
    document.getElementById('auth-name').value = '';
    document.getElementById('auth-phone').value = '';
    document.getElementById('auth-pin').value = '';
    document.getElementById('auth-error').classList.add('hidden');
    store.signOut();
  });

  // Mobile Drawer & Sidebar
  document.getElementById('btn-menu').addEventListener('click', openDrawer);
  document.getElementById('drawer-backdrop').addEventListener('click', () => closeDrawer());

  document.getElementById('group-list').addEventListener('click', e => {
    const btn = e.target.closest('[data-select-group]');
    if (!btn) return;
    state.activeGroupId = btn.dataset.selectGroup;
    state.expenseSearch = '';
    state.expenseCategoryFilter = 'all';
    closeFab();
    closeDrawer();
    render();
  });

  document.getElementById('btn-new-group').addEventListener('click', () => openGroupModal('create'));
  document.getElementById('btn-join-group').addEventListener('click', () => openGroupModal('join'));
  document.getElementById('btn-empty-create').addEventListener('click', () => openGroupModal('create'));
  document.getElementById('btn-empty-join').addEventListener('click', () => openGroupModal('join'));

  document.getElementById('btn-find-user').addEventListener('click', openPersonModal);
  document.getElementById('btn-add-person-top').addEventListener('click', openPersonModal);
  document.getElementById('btn-inline-add-person').addEventListener('click', openPersonModal);

  document.getElementById('btn-sync-now').addEventListener('click', async () => {
    try {
      await store.pollCloud();
      showToast('Synced with cloud!');
    } catch {
      showToast('Sync failed — working offline');
    }
  });

  document.getElementById('active-group-code').addEventListener('click', () => {
    const group = store.getGroup(state.activeGroupId);
    if (!group) return;
    copyTextToClipboard(group.code, `Copied group code: ${group.code}`);
  });

  // Group Overflow Menu (`⋮`)
  document.getElementById('btn-group-menu').addEventListener('click', toggleOverflowMenu);
  document.getElementById('menu-total-spend').addEventListener('click', openChartsModal);
  document.getElementById('btn-kpi-spend').addEventListener('click', openChartsModal);
  document.getElementById('menu-export-summary').addEventListener('click', openSummaryModal);
  document.getElementById('btn-open-summary').addEventListener('click', openSummaryModal);

  document.getElementById('menu-rename-group').addEventListener('click', () => {
    closeOverflowMenu({ restoreToggleFocus: true });
    const group = store.getGroup(state.activeGroupId);
    if (!group) return;
    const next = window.prompt('Enter new group name:', group.name);
    if (next === null) return;
    try {
      store.renameGroup(group.id, next);
      showToast('Group renamed');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('menu-leave-group').addEventListener('click', () => {
    closeOverflowMenu({ restoreToggleFocus: true });
    const group = store.getGroup(state.activeGroupId);
    if (!group) return;
    if (!confirm(`Leave "${group.name}"?`)) return;
    try {
      store.leaveGroup(group.id);
      state.activeGroupId = null;
      showToast(`Left "${group.name}"`);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('menu-delete-group').addEventListener('click', () => {
    closeOverflowMenu({ restoreToggleFocus: true });
    const group = store.getGroup(state.activeGroupId);
    if (!group) return;
    if (confirm(`Delete group "${group.name}" for everyone?`)) {
      try {
        store.deleteGroup(group.id);
        state.activeGroupId = null;
        showToast('Group deleted');
      } catch (err) {
        showToast(err.message);
      }
    }
  });

  document.getElementById('btn-share-transfers').addEventListener('click', () => {
    const group = store.getGroup(state.activeGroupId);
    if (!group) return;
    const summary = calculateGroupSummary(group, store.getGroupCategories(group.id));
    copyTextToClipboard(
      buildShareableSummary(group, summary),
      'Settle-up summary copied to clipboard!'
    );
  });

  // Switch Overview / Expenses Tabs
  document.getElementById('group-tabs').addEventListener('click', e => {
    const tab = e.target.closest('[data-tab]');
    if (!tab) return;
    closeFab();
    closeOverflowMenu();
    state.activeTab = tab.dataset.tab;
    render();
  });

  // Click on Person Balance Button -> Person Detail Modal
  document.getElementById('balances-list').addEventListener('click', e => {
    const row = e.target.closest('[data-member-detail]');
    if (row) openMemberDetailModal(row.dataset.memberDetail);
  });

  // Person Detail Rename & Remove
  document.getElementById('form-member-detail').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = document.getElementById('detail-member-error');
    errEl.classList.add('hidden');
    try {
      const targetGroupId = state.modalGroupId || state.activeGroupId;
      const mid = document.getElementById('detail-member-id').value;
      const newName = document.getElementById('detail-member-name').value;
      store.renameMember(targetGroupId, mid, newName);
      closeAllModals();
      showToast('Name updated');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('btn-detail-remove').addEventListener('click', () => {
    const targetGroupId = state.modalGroupId || state.activeGroupId;
    const mid = document.getElementById('detail-member-id').value;
    const name = document.getElementById('detail-member-name').value || 'this person';
    if (!confirm(`Remove ${name} from this group?`)) return;
    try {
      store.removeMember(targetGroupId, mid);
      closeAllModals();
      showToast(`${name} removed`);
    } catch (err) {
      showToast(err.message);
    }
  });

  // Total Expenditure Chart Tabs
  document.querySelectorAll('[data-chart-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.chartMode = btn.dataset.chartMode;
      renderChartsContent();
    });
  });

  // Summary & Export Modal Actions
  document.getElementById('btn-export-pdf').addEventListener('click', printGroupPDFSummary);
  document.getElementById('btn-export-csv').addEventListener('click', downloadGroupCSV);
  document.getElementById('btn-export-copy').addEventListener('click', () => {
    const text = document.getElementById('summary-preview-box').textContent;
    copyTextToClipboard(text, 'Summary copied to clipboard!');
  });

  // Settle button on Suggested Transfers
  document.getElementById('transfers-list').addEventListener('click', e => {
    const btn = e.target.closest('[data-settle-from]');
    if (!btn) return;
    openPaymentModal({
      fromId: btn.dataset.settleFrom,
      toId: btn.dataset.settleTo,
      amount: btn.dataset.settleAmount
    });
  });

  // Expenses Search & Category Filter
  document.getElementById('expense-search-input').addEventListener('input', e => {
    state.expenseSearch = e.target.value;
    const grp = store.getGroup(state.activeGroupId);
    if (grp) renderExpensesTab(grp, store.getGroupCategories(grp.id));
  });
  document.getElementById('expense-category-filter').addEventListener('change', e => {
    state.expenseCategoryFilter = e.target.value;
    const grp = store.getGroup(state.activeGroupId);
    if (grp) renderExpensesTab(grp, store.getGroupCategories(grp.id));
  });

  // Click Expense or Payment to Edit
  document.getElementById('expenses-list').addEventListener('click', e => {
    const expRow = e.target.closest('[data-edit-expense]');
    if (expRow) {
      openExpenseModal(expRow.dataset.editExpense);
      return;
    }
    const payRow = e.target.closest('[data-edit-payment]');
    if (payRow) {
      openPaymentModal({ editId: payRow.dataset.editPayment });
    }
  });

  // Add Custom Category inside Expense Modal
  document.getElementById('btn-add-custom-cat').addEventListener('click', () => {
    const targetGroupId = state.modalGroupId || state.activeGroupId;
    if (!targetGroupId) return;
    const rawName = window.prompt('New category name (e.g. Tickets, Ski Gear):');
    if (!rawName || !rawName.trim()) return;
    try {
      const cat = store.addCustomCategory(targetGroupId, { name: rawName.trim() });
      populateCategoryDropdown(targetGroupId, cat.id);
      showToast(`Added category "${cat.name}"`);
    } catch (err) {
      showToast(err.message);
    }
  });

  // Floating Orange + FAB
  document.getElementById('fab-main').addEventListener('click', toggleFab);
  document.getElementById('fab-add-expense').addEventListener('click', () => openExpenseModal());
  document.getElementById('fab-add-payment').addEventListener('click', () => openPaymentModal());
  document.getElementById('fab-add-person').addEventListener('click', openPersonModal);

  // Close Modals
  document.querySelectorAll('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => {
      store.clearPendingSyncInvite();
      closeAllModals();
    });
  });
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', e => {
      if (e.target === overlay) {
        store.clearPendingSyncInvite();
        closeAllModals();
      }
    });
  });

  // Expense Form Interactions
  document.getElementById('exp-amount').addEventListener('input', () => {
    updateSplitPreviewsInPlace();
    updateSplitHint();
    if (document.getElementById('exp-paid-by').value === '__multi__') {
      updateMultiPayerStatus();
    }
  });

  document.getElementById('exp-paid-by').addEventListener('change', () => {
    const group = store.getGroup(state.modalGroupId || state.activeGroupId);
    if (group) renderMultiPayerBox(group);
  });

  document.getElementById('multi-payer-rows').addEventListener('input', e => {
    const inp = e.target.closest('[data-multipayer-id]');
    if (!inp) return;
    state.multiPayerDraft[inp.dataset.multipayerId] = inp.value;
    updateMultiPayerStatus();
  });

  document.querySelectorAll('[data-split-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextMode = btn.dataset.splitMode;
      const prevMode = state.splitMode;
      if (nextMode === prevMode) return;

      if (prevMode === 'exact') {
        const anyPositiveExact = state.splitDraft.some(r => parseCentsStrict(r.exact) > 0);
        if (anyPositiveExact) {
          for (const r of state.splitDraft) {
            const hasExact = parseCentsStrict(r.exact) > 0;
            r.included = hasExact;
            if (hasExact && !r.shares) r.shares = 1;
            if (!hasExact) r.shares = 0;
          }
        }
      } else if (prevMode === 'percent') {
        const anyPositivePct = state.splitDraft.some(r => parseCentsStrict(r.percent) > 0);
        if (anyPositivePct) {
          for (const r of state.splitDraft) {
            const hasPct = parseCentsStrict(r.percent) > 0;
            r.included = hasPct;
            if (hasPct && !r.shares) r.shares = 1;
            if (!hasPct) r.shares = 0;
          }
        }
      }

      if (nextMode === 'shares') {
        for (const r of state.splitDraft) {
          if (r.included && (!r.shares || r.shares <= 0)) r.shares = 1;
          if (!r.included) r.shares = 0;
        }
      } else if (nextMode === 'equal') {
        if (prevMode === 'shares') {
          for (const r of state.splitDraft) {
            r.included = (Number(r.shares) || 0) > 0;
          }
        }
      } else if (nextMode === 'percent') {
        // Clear any unchecked members' percentages and allocate exact 100.00% if needed
        for (const r of state.splitDraft) {
          if (!r.included) r.percent = '';
        }
        let validHundred = false;
        try {
          validHundred = inspectPercentInputs(state.splitDraft).remainingBps === 0;
        } catch {
          validHundred = false;
        }
        if (!validHundred) {
          allocateEqualPercentStrings(state.splitDraft);
        }
      }

      state.splitMode = nextMode;
      renderSplitRows();
    });
  });

  document.getElementById('exp-split-rows').addEventListener('change', e => {
    const chk = e.target.closest('[data-split-check]');
    if (chk) {
      const item = state.splitDraft.find(r => r.memberId === chk.dataset.splitCheck);
      if (item) {
        item.included = chk.checked;
        item.shares = chk.checked ? Math.max(1, item.shares || 1) : 0;
        if (!chk.checked) item.percent = '';
      }
      renderSplitRows();
    }
  });

  document.getElementById('exp-split-rows').addEventListener('input', e => {
    const exactInp = e.target.closest('[data-split-exact]');
    if (exactInp) {
      const item = state.splitDraft.find(r => r.memberId === exactInp.dataset.splitExact);
      if (item) item.exact = exactInp.value;
      updateSplitHint();
      return;
    }
    const pctInp = e.target.closest('[data-split-percent]');
    if (pctInp) {
      const item = state.splitDraft.find(r => r.memberId === pctInp.dataset.splitPercent);
      if (item) item.percent = pctInp.value;
      updateSplitPreviewsInPlace();
      updateSplitHint();
    }
  });

  document.getElementById('exp-split-rows').addEventListener('click', e => {
    const stepBtn = e.target.closest('[data-share-step]');
    if (!stepBtn) return;
    const delta = Number(stepBtn.dataset.shareStep);
    const item = state.splitDraft.find(r => r.memberId === stepBtn.dataset.member);
    if (item) {
      item.shares = Math.max(0, Math.min(999, Math.trunc(Number(item.shares) || 0) + delta));
      item.included = item.shares > 0;
      renderSplitRows();
    }
  });

  // Submit Expense
  document.getElementById('form-expense').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = document.getElementById('exp-error');
    errEl.classList.add('hidden');

    try {
      const amtInput = document.getElementById('exp-amount');
      if (amtInput.validity?.badInput) {
        throw new Error('Enter a valid dollar amount.');
      }

      const targetGroupId = state.modalGroupId || state.activeGroupId;
      const group = store.getGroup(targetGroupId);
      if (!group) throw new Error('This group no longer exists.');

      const editId = document.getElementById('exp-edit-id').value || null;
      if (editId && state.editingBaseUpdatedAt) {
        const latest = group.entries.find(x => x.id === editId);
        if (
          latest &&
          String(latest.updatedAt || '') !== state.editingBaseUpdatedAt &&
          !confirm('A friend updated this expense on another phone. Overwrite with your changes?')
        ) {
          openExpenseModal(editId);
          return;
        }
      }

      const title = document.getElementById('exp-title').value.trim();
      const amountCents = toCents(amtInput.value, {
        allowZero: false,
        allowNegative: false
      });
      const amount = toDollars(amountCents);
      const categoryId = document.getElementById('exp-category').value || 'general';
      const date = document.getElementById('exp-date').value || localISODate();
      const notes = document.getElementById('exp-notes').value.trim();
      const paidVal = document.getElementById('exp-paid-by').value;

      let paidBy = paidVal;
      let paidByList = null;

      if (paidVal === '__multi__') {
        const entries = [];
        for (const m of group.members) {
          const rawVal = state.multiPayerDraft[m.id];
          if (rawVal === '' || rawVal === null || rawVal === undefined) continue;
          const pc = toCents(rawVal, { allowZero: true, allowNegative: false });
          if (pc > 0) entries.push({ memberId: m.id, amount: toDollars(pc), cents: pc });
        }
        const sumCents = entries.reduce((s, x) => s + x.cents, 0);
        if (sumCents !== amountCents) {
          throw new Error(
            `Multi-payer amounts (${formatUSD(toDollars(sumCents))}) must equal the total (${formatUSD(
              amount
            )}).`
          );
        }
        paidBy = entries[0].memberId;
        paidByList = entries.map(({ memberId, amount: a }) => ({ memberId, amount: a }));
      }

      const currentMemberIds = new Set(group.members.map(m => m.id));
      const validDraft = state.splitDraft.filter(d => currentMemberIds.has(d.memberId));
      const splits = buildSplits(amount, state.splitMode, validDraft, state.seedOffset);

      store.saveExpense(
        targetGroupId,
        {
          title,
          categoryId,
          amount,
          paidBy,
          paidByList,
          splitMode: state.splitMode,
          splits,
          date,
          notes
        },
        editId
      );
      closeAllModals();
      showToast(editId ? 'Expense updated' : 'Expense added');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Delete Expense
  document.getElementById('btn-delete-expense').addEventListener('click', () => {
    const editId = document.getElementById('exp-edit-id').value;
    const targetGroupId = state.modalGroupId || state.activeGroupId;
    if (!editId || !targetGroupId) return;
    if (!confirm('Delete this expense?')) return;
    try {
      store.deleteEntry(targetGroupId, editId);
      closeAllModals();
      showToast('Expense deleted');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Submit Payment
  document.getElementById('form-payment').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = document.getElementById('pay-error');
    errEl.classList.add('hidden');
    try {
      const payAmtInp = document.getElementById('pay-amount');
      if (payAmtInp.validity?.badInput) {
        throw new Error('Enter a valid dollar amount.');
      }
      const targetGroupId = state.modalGroupId || state.activeGroupId;
      const editId = document.getElementById('pay-edit-id').value || null;
      store.savePayment(
        targetGroupId,
        {
          fromMemberId: document.getElementById('pay-from').value,
          toMemberId: document.getElementById('pay-to').value,
          amount: payAmtInp.value,
          date: document.getElementById('pay-date').value,
          notes: document.getElementById('pay-notes').value
        },
        editId
      );
      closeAllModals();
      showToast('Payment recorded!');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Delete Payment
  document.getElementById('btn-delete-payment').addEventListener('click', () => {
    const editId = document.getElementById('pay-edit-id').value;
    const targetGroupId = state.modalGroupId || state.activeGroupId;
    if (!editId || !targetGroupId) return;
    if (!confirm('Delete this recorded payment?')) return;
    try {
      store.deleteEntry(targetGroupId, editId);
      closeAllModals();
      showToast('Payment deleted');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Phone Search Modal Interactions
  document.getElementById('person-search-phone').addEventListener('input', e => {
    renderPhoneSearchResults(e.target.value);
  });

  document.getElementById('phone-search-results').addEventListener('click', e => {
    const addBtn = e.target.closest('[data-add-found-user]');
    if (addBtn) {
      try {
        const targetGroupId = state.modalGroupId || state.activeGroupId;
        const includeExisting = document.getElementById('person-include-existing').checked;
        const added = store.addMember(targetGroupId, {
          userId: addBtn.dataset.addFoundUser,
          includeInExistingEqual: includeExisting
        });
        renderPhoneSearchResults(document.getElementById('person-search-phone').value);
        showToast(`${added.name} added to group!`);
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const startBtn = e.target.closest('[data-start-group-user]');
    if (startBtn) {
      const u = store.db.users.find(x => x.id === startBtn.dataset.startGroupUser);
      if (u) {
        closeAllModals({ restoreFocus: false });
        openGroupModal('create');
        state.stagedGroupMembers = [
          { userId: u.id, name: u.name, phone: u.phone, color: u.color }
        ];
        renderStagedMembers();
      }
    }
  });

  document.getElementById('form-manual-person').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = document.getElementById('person-error');
    errEl.classList.add('hidden');
    try {
      const targetGroupId = state.modalGroupId || state.activeGroupId;
      const added = store.addMember(targetGroupId, {
        name: document.getElementById('manual-person-name').value,
        phone: document.getElementById('manual-person-phone').value,
        includeInExistingEqual: document.getElementById('person-include-existing').checked
      });
      closeAllModals();
      showToast(`${added.name} added to group!`);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Create Group Modal Interactions
  const memberSearchInput = document.getElementById('group-member-search');
  memberSearchInput.addEventListener('input', e => {
    document.getElementById('group-create-error').classList.add('hidden');
    renderGroupPhoneMatches(e.target.value);
  });

  memberSearchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const val = memberSearchInput.value.trim();
      if (val) {
        e.preventDefault();
        document.getElementById('btn-stage-manual').click();
      }
    }
  });

  document.getElementById('group-phone-matches').addEventListener('click', e => {
    const btn = e.target.closest('[data-stage-user]');
    if (!btn) return;
    const u = store.db.users.find(x => x.id === btn.dataset.stageUser);
    if (u && !state.stagedGroupMembers.some(s => s.userId === u.id)) {
      state.stagedGroupMembers.push({
        userId: u.id,
        name: u.name,
        phone: u.phone,
        color: u.color
      });
      memberSearchInput.value = '';
      renderGroupPhoneMatches('');
      renderStagedMembers();
    }
  });

  document.getElementById('btn-stage-manual').addEventListener('click', () => {
    const errEl = document.getElementById('group-create-error');
    errEl.classList.add('hidden');
    try {
      if (stageRawMemberInput(memberSearchInput.value)) {
        memberSearchInput.value = '';
        renderGroupPhoneMatches('');
        renderStagedMembers();
      }
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('staged-members').addEventListener('click', e => {
    const btn = e.target.closest('[data-unstage-idx]');
    if (!btn) return;
    state.stagedGroupMembers.splice(Number(btn.dataset.unstageIdx), 1);
    renderStagedMembers();
  });

  document.getElementById('form-create-group').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = document.getElementById('group-create-error');
    errEl.classList.add('hidden');
    try {
      if (memberSearchInput.value.trim()) {
        stageRawMemberInput(memberSearchInput.value);
        memberSearchInput.value = '';
      }
      const grp = store.createGroup({
        name: document.getElementById('new-group-name').value,
        initialMembers: state.stagedGroupMembers
      });
      state.activeGroupId = grp.id;
      state.activeTab = 'overview';
      closeAllModals();
      showToast(`Created "${grp.name}"`);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('form-join-group').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = document.getElementById('group-join-error');
    errEl.classList.add('hidden');
    try {
      const grp = await store.joinGroupByCodeAsync(
        document.getElementById('join-code-input').value
      );
      state.activeGroupId = grp.id;
      state.activeTab = 'overview';
      closeAllModals();
      showToast(`Joined "${grp.name}"!`);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Cloud Sync Modal
  document.getElementById('btn-cloud-settings').addEventListener('click', () => openCloudModal());
  document.getElementById('btn-auth-cloud').addEventListener('click', () => openCloudModal());

  document.getElementById('btn-copy-sync-link').addEventListener('click', () => {
    try {
      const inviteUrl = store.buildSyncInviteUrl();
      copyTextToClipboard(
        inviteUrl,
        'Copied one-tap Sync Invite Link! Send it to your friends.'
      );
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('form-cloud').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = document.getElementById('cloud-error');
    errEl.classList.add('hidden');
    try {
      store.saveCloudConfig({
        enabled: document.getElementById('cloud-enabled').checked,
        url: document.getElementById('cloud-url').value,
        anonKey: document.getElementById('cloud-key').value
      });
      if (store.cloud.enabled) {
        await store.pollCloud();
        closeAllModals();
        showToast('Live Cloud Sync connected!');
      } else {
        closeAllModals();
        showToast('Using local browser storage');
      }
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('btn-reset-demo').addEventListener('click', () => {
    if (confirm('Reset local groups and accounts back to sample demo data?')) {
      store.resetDemo();
      closeAllModals();
      showToast('Demo data restored');
    }
  });
}

// Initialize App
store.subscribe(render);
bindEvents();
if (store.cloud.enabled) {
  store.pollCloud().catch(() => {});
}
render();
