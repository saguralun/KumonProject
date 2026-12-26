import { selectInputText, bindSelectAllInput } from "./inputSelection.js";
import { receiptSnapshot } from "./receiptSnapshot.js";
import { receiptPromotionMarkup } from './receiptPromotion.js';
const els = {
    billingMonth: document.getElementById("billingMonth"),
    billingYear: document.getElementById("billingYear"),
    paymentSearch: document.getElementById("paymentSearch"),
    refreshButton: document.getElementById("refreshButton"),
    pageSubtitle: document.getElementById("pageSubtitle"),
    statusLine: document.getElementById("statusLine"),
    printTestButton: document.getElementById("printTestButton"),
    printerStatusBadge: document.getElementById("printerStatusBadge"),
    printerStatusText: document.getElementById("printerStatusText"),
    totalStudents: document.getElementById("totalStudents"),
    paidStudents: document.getElementById("paidStudents"),
    partialStudents: document.getElementById("partialStudents"),
    unpaidStudents: document.getElementById("unpaidStudents"),
    totalNetAmount: document.getElementById("totalNetAmount"),
    expectedNetAmount: document.getElementById("expectedNetAmount"),
    unpaidNetAmount: document.getElementById("unpaidNetAmount"),
    moneySummaryCards: document.getElementById("moneySummaryCards"),
    moneyVisibilityToggle: document.getElementById("moneyVisibilityToggle"),
    progressPaidSegment: document.getElementById("progressPaidSegment"),
    progressPartialSegment: document.getElementById("progressPartialSegment"),
    progressUnpaidSegment: document.getElementById("progressUnpaidSegment"),
    resultSubtitle: document.getElementById("resultSubtitle"),
    paymentTableWrap: document.getElementById("paymentTableWrap"),
    printUnpaidButton: document.getElementById("printUnpaidButton"),
    exportUnpaidButton: document.getElementById("exportUnpaidButton"),
    receiptModal: document.getElementById("receiptModal"),
    receiptMessage: document.getElementById('receiptMessage'),
    receiptConfirmDialog: document.getElementById('receiptConfirmDialog'),
    receiptConfirmMessage: document.getElementById('receiptConfirmMessage'),
    receiptModalSubtitle: document.getElementById("receiptModalSubtitle"),
    receiptClose: document.getElementById("receiptClose"),
    receiptPaymentControls: document.getElementById("receiptPaymentControls"),
    receiptPaymentMethod: document.getElementById("receiptPaymentMethod"),
    receiptSubjectPicker: document.getElementById("receiptSubjectPicker"),
    receiptPaper: document.getElementById("receiptPaper"),
    receiptCancelPayment: document.getElementById("receiptCancelPayment"),
    receiptPrint: document.getElementById("receiptPrint"),
    receiptEditPrinted: document.getElementById("receiptEditPrinted"),
    receiptReceivePayment: document.getElementById("receiptReceivePayment")
};

const state = {
    rows: [],
    searchTimer: null,
    selectedRow: null,
    receipt: null,
    partialReceiptDraft: null,
    receiptPreviewRequest: 0,
    paymentStatusRequest: 0,
    printerStatusRequest: 0,
    isLoadingReceipt: false,
    paymentMethods: [],
    isReceivingPayment: false,
    isCancellingPayment: false,
    isPrintingReceipt: false,
    receiptSession: 0,
    receiptPrintUsed: false,
    printedReceiptSnapshot: null,
    requiresReprint: false,
    isPrintingTest: false,
    printerConnected: false,
    // The sidebar Subject/Status <select> filters were removed as
    // unnecessary; status filtering lives directly on the status summary
    // cards now (they double as the quick-filter buttons), backed by this
    // instead of a hidden select.
    statusFilter: "unpaid",
    // Money summary starts masked every page load — these are amounts owed
    // by named students, and the screen is often visible to whoever's
    // standing at the counter. Never persisted; resets to hidden on reload.
    moneyVisible: false,
    moneySummary: null
};

const setStatus = createStatusSetter(els.statusLine);

function todayIsoDate() {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
}

function kumonPeriodFromDate(dateText) {
    const [year, month, day] = dateText.split("-").map(Number);
    const nextMonth = day > 20 ? month + 1 : month;

    if (nextMonth > 12) {
        return {
            billingMonth: 1,
            billingYear: year + 1
        };
    }

    return {
        billingMonth: nextMonth,
        billingYear: year
    };
}

function monthName(month) {
    return [
        "",
        "มกราคม",
        "กุมภาพันธ์",
        "มีนาคม",
        "เมษายน",
        "พฤษภาคม",
        "มิถุนายน",
        "กรกฎาคม",
        "สิงหาคม",
        "กันยายน",
        "ตุลาคม",
        "พฤศจิกายน",
        "ธันวาคม"
    ][Number(month)] || month;
}

// receipt.studentName arrives as one combined string from the shared
// formatStudentName() backend helper (e.g. "กชพร สังขจันทร์ (น้องน้อยหน่า)")
// — used as-is everywhere else in the app, but split here so the receipt
// can put the nickname on its own line instead of running the whole thing
// together.
function splitNickname(fullName) {
    const match = String(fullName || "").match(/^(.*?)(\s*\([^)]*\))\s*$/);

    if (!match) {
        return { name: fullName, nickname: "" };
    }

    return { name: match[1].trim(), nickname: match[2].trim() };
}

// English month name, used only on the printed/on-screen receipt itself —
// everywhere else on this page (dropdowns, subtitles, unpaid lists) keeps
// Thai via monthName() above. The receipt stays English apart from the
// student's own name, so it prints cleanly without needing the Thai
// bitmap-rendering path this printer needs for real Thai text.
function monthNameEn(month) {
    return [
        "",
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December"
    ][Number(month)] || month;
}

function formatDateDisplay(dateText) {
    const value = String(dateText || "").slice(0, 10);
    const [year, month, day] = value.split("-");

    if (!year || !month || !day) {
        return value || "-";
    }

    return `${day}/${month}/${Number(year) + 543}`;
}

function formatTimeDisplay(dateTimeText) {
    const date = new Date(dateTimeText);

    if (Number.isNaN(date.getTime())) {
        return "";
    }

    return date.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false });
}

// Only for the printed receipt — the plain formatMoney() below is used
// all over the page (summary cards, table cells, CSV export) where a
// "บาท" suffix isn't wanted.
function formatReceiptMoney(value) {
    return `${formatMoney(value)} บาท`;
}

function formatMoney(value) {
    return Number(value || 0).toLocaleString("th-TH", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function setupMonthSelect(select) {
    select.innerHTML = Array.from({ length: 12 }, (_, index) => {
        const month = index + 1;

        return `<option value="${month}">${monthName(month)}</option>`;
    }).join("");
}

function setDefaultPeriod() {
    const period = kumonPeriodFromDate(todayIsoDate());

    els.billingMonth.value = String(period.billingMonth);
    els.billingYear.value = String(period.billingYear);
}

function selectedPeriod() {
    return {
        billingMonth: Number(els.billingMonth.value),
        billingYear: Number(els.billingYear.value)
    };
}

function renderSummary(summary) {
    const total = summary.totalStudents || 0;
    const paid = summary.paidStudents || 0;
    const partial = summary.partialStudents || 0;
    const unpaid = summary.unpaidStudents || 0;

    els.totalStudents.textContent = total;
    els.paidStudents.textContent = paid;
    els.partialStudents.textContent = partial;
    els.unpaidStudents.textContent = unpaid;

    state.moneySummary = summary;
    applyMoneyVisibility();

    // At-a-glance payment-progress bar under the status cards.
    const pct = (count) => (total > 0 ? `${(count / total) * 100}%` : "0%");

    els.progressPaidSegment.style.width = pct(paid);
    els.progressPartialSegment.style.width = pct(partial);
    els.progressUnpaidSegment.style.width = pct(unpaid);
}

const MONEY_MASK = "••••••";

// Money is masked by default (see state.moneyVisible) — this both paints the
// mask/real numbers and re-runs whenever new summary data arrives, so a
// background refresh while masked can't accidentally flash real amounts.
function applyMoneyVisibility() {
    const summary = state.moneySummary || {};

    if (state.moneyVisible) {
        els.totalNetAmount.textContent = formatMoney(summary.totalNetAmount || 0);
        els.expectedNetAmount.textContent = formatMoney(summary.expectedNetAmount || 0);
        els.unpaidNetAmount.textContent = formatMoney(summary.unpaidNetAmount || 0);
    } else {
        els.totalNetAmount.textContent = MONEY_MASK;
        els.expectedNetAmount.textContent = MONEY_MASK;
        els.unpaidNetAmount.textContent = MONEY_MASK;
    }

    els.moneySummaryCards.classList.toggle("is-money-hidden", !state.moneyVisible);
    els.moneyVisibilityToggle.textContent = state.moneyVisible ? "🙈 ซ่อนยอด" : "👁️ แสดงยอด";
    els.moneyVisibilityToggle.setAttribute("aria-pressed", String(state.moneyVisible));
}

function syncQuickFilterButtons() {
    document.querySelectorAll("[data-status-filter]").forEach((button) => {
        button.classList.toggle("is-active", button.dataset.statusFilter === state.statusFilter);
    });
}

function rowNetAmount(row) {
    if (row.isPaid) {
        return row.netAmount;
    }

    return row.isPartial ? row.unpaidNetAmount : row.expectedNetAmount;
}

function paymentStateText(row) {
    if (row.isPaid) {
        return "จ่ายแล้ว";
    }

    return row.isPartial ? "จ่ายบางส่วน" : "ยังไม่จ่าย";
}

function receiptButtonText(row) {
    if (row.isPaid) {
        return "🖨️ พิมพ์ซ้ำ";
    }

    return row.isPartial ? "💵 รับเงินเพิ่ม" : "💵 รับเงิน";
}

function renderPaymentStatus(row) {
    const paymentState = row.paymentState || (row.isPaid ? 'paid' : row.isPartial ? 'partial' : 'unpaid');
    const text = paymentStateText(row);
    const pill = `<span class="status-pill is-${escapeHtml(paymentState)}">${text}</span>`;
    const studentId = Number(row.studentId);
    if (row.isPaid || !['unpaid', 'partial'].includes(paymentState)
        || !Number.isSafeInteger(studentId) || studentId <= 0) return pill;
    // Receipt preparation retains sourceEnrollmentId. Only navigation uses
    // the outstanding subject; a partial row's source may already be paid.
    const enrollmentId = Number(paymentState === 'partial' ? row.unpaidEnrollmentId : row.sourceEnrollmentId);
    if (paymentState === 'partial' && (!Number.isSafeInteger(enrollmentId) || enrollmentId <= 0)) return pill;
    const params = new URLSearchParams({ studentId: String(studentId), focus: "absent" });
    if (Number.isSafeInteger(enrollmentId) && enrollmentId > 0) params.set("enrollmentId", String(enrollmentId));
    return `<a class="status-pill is-${escapeHtml(paymentState)} payment-unpaid-shortcut" href="/student-manager.html?${escapeHtml(params.toString())}"
        title="เปิด Student ของ ${escapeHtml(row.studentName)} เพื่อไปยังปุ่ม Absent โดยยังไม่เปลี่ยนสถานะ">${text}</a>
        <span class="status-pill is-${escapeHtml(paymentState)} payment-unpaid-label">${text}</span>`;
}

function renderSubjectBadges(subjects) {
    const values = String(subjects || "")
        .split(",")
        .map((subject) => subject.trim())
        .filter(Boolean);

    if (!values.length) {
        return "-";
    }

    return `
        <div class="subject-badges">
            ${values.map((subject) => {
                const isPaid = subject.endsWith(" paid");
                const label = isPaid ? subject.slice(0, -" paid".length) : subject;

                return `
                    <span class="subject-badge ${isPaid ? "is-paid" : ""}">
                        ${escapeHtml(label)}${isPaid ? ` <small>จ่ายแล้ว</small>` : ""}
                    </span>
                `;
            }).join("")}
        </div>
    `;
}

function renderLatestBilling(row) {
    if (!row.latestReceiptBook) {
        return "";
    }

    // payment-latest-billing (alongside the generic .subtle look) exists
    // so this specific line can be hidden at tablet width without
    // touching every other .subtle usage on the page — see the tablet
    // media query in app-scale.css.
    return `
        <div class="subtle payment-latest-billing">
            ล่าสุด: ${escapeHtml(monthName(row.latestBillingMonth))} ${escapeHtml(row.latestBillingYear)}
            • ${escapeHtml(row.latestReceiptBook)}/${escapeHtml(row.latestReceiptNo)}
            • ${formatMoney(row.latestNetAmount)}
        </div>
    `;
}

function renderRows(rows) {
    if (!rows.length) {
        els.paymentTableWrap.innerHTML = `<div class="empty-state">ไม่พบรายการในเงื่อนไขนี้</div>`;
        return;
    }

    // Receipt/Date/Payment are always "-" for a fully-unpaid row — there's
    // no receipt yet, so nothing to show there. Drop those three columns
    // entirely while the "unpaid" filter is active instead of rendering a
    // table full of dashes.
    const showReceiptColumns = state.statusFilter !== "unpaid";

    els.paymentTableWrap.innerHTML = `
        <table class="payment-table">
            <thead>
                <tr>
                    <th>Status</th>
                    <th>Student</th>
                    <th>Subjects</th>
                    ${showReceiptColumns ? `
                        <th>Receipt</th>
                        <th>Date</th>
                        <th>Payment</th>
                    ` : ""}
                    <th>Net</th>
                    <th>Action</th>
                </tr>
            </thead>
            <tbody>
                ${rows.map((row, index) => `
                    <tr class="is-${escapeHtml(row.paymentState || (row.isPaid ? "paid" : "unpaid"))}">
                        <td>
                            ${renderPaymentStatus(row)}
                        </td>
                        <td>
                            <div class="payment-student-name">
                                <span class="payment-student-id">#${escapeHtml(row.studentId)}</span>
                                <strong>${escapeHtml(row.studentName)}</strong>
                            </div>
                            ${row.nickname ? `<div class="payment-student-nickname">น้อง${escapeHtml(row.nickname)}</div>` : ""}
                        </td>
                        <td>${renderSubjectBadges(row.subjects)}</td>
                        ${showReceiptColumns ? `
                            <td>${row.receiptBook ? `${escapeHtml(row.receiptBook)}/${escapeHtml(row.receiptNo)}` : "-"}</td>
                            <td>${row.billingDate ? escapeHtml(formatDateDisplay(row.billingDate)) : "-"}</td>
                            <td>${escapeHtml(row.paymentMethodName || "-")}</td>
                        ` : ""}
                        <td>
                            <strong>${formatMoney(rowNetAmount(row))}</strong>
                            ${row.isPartial ? `<div class="subtle">ยอดค้าง ${formatMoney(row.unpaidNetAmount || 0)} • จ่ายแล้ว ${formatMoney(row.netAmount || 0)}</div>` : ""}
                            ${renderLatestBilling(row)}
                        </td>
                        <td>
                            <button
                                type="button"
                                class="receipt-button"
                                data-receipt-row-index="${escapeHtml(index)}"
                            >
                                ${receiptButtonText(row)}
                            </button>
                        </td>
                    </tr>
                `).join("")}
            </tbody>
        </table>
    `;
}

async function loadPaymentStatus() {
    const requestId = ++state.paymentStatusRequest;
    const period = selectedPeriod();
    const params = new URLSearchParams({
        billingMonth: String(period.billingMonth),
        billingYear: String(period.billingYear),
        subject: "ALL",
        status: state.statusFilter,
        query: els.paymentSearch.value.trim(),
        limit: "1000"
    });

    els.paymentTableWrap.setAttribute("aria-busy", "true");
    setStatus("กำลังโหลด...");
    els.resultSubtitle.textContent = "กำลังโหลด...";

    try {
        const data = await requestJson(`/api/payment/status?${params.toString()}`);
        if (requestId !== state.paymentStatusRequest) {
            return false;
        }

        state.rows = data.rows || [];
        renderSummary(data.summary || {});
        renderRows(state.rows);
        syncQuickFilterButtons();
        els.pageSubtitle.textContent = `ค่าเรียน ${monthName(data.billingMonth)} ${data.billingYear}`;
        els.resultSubtitle.textContent = `แสดง ${state.rows.length} รายการ`;
        setStatus("พร้อมใช้งาน");
        return true;
    } catch (error) {
        if (requestId !== state.paymentStatusRequest) {
            return false;
        }
        els.paymentTableWrap.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
        setStatus(error.message, "error");
        return false;
    } finally {
        if (requestId === state.paymentStatusRequest) {
            els.paymentTableWrap.removeAttribute("aria-busy");
        }
    }
}

function renderPaymentMethods(paymentMethods, selectedPaymentMethodId) {
    if (Array.isArray(paymentMethods) && paymentMethods.length) {
        state.paymentMethods = paymentMethods;
    }

    const rows = state.paymentMethods.length
        ? state.paymentMethods
        : [{
            paymentMethodId: selectedPaymentMethodId || 1,
            paymentMethodName: "Cash"
        }];

    els.receiptPaymentMethod.innerHTML = rows.map((method) => `
        <option
            value="${escapeHtml(method.paymentMethodId)}"
            ${Number(method.paymentMethodId) === Number(selectedPaymentMethodId) ? "selected" : ""}
        >
            ${escapeHtml(method.paymentMethodName)}
        </option>
    `).join("");
}

function selectedReceiptEnrollmentIds() {
    const unpaid = new Set((state.partialReceiptDraft || state.receipt)?.details?.filter(detail => !detail.isPaid).map(detail => Number(detail.enrollmentId)) || []);
    return Array.from(els.receiptSubjectPicker.querySelectorAll("[data-receipt-enrollment]:checked"))
        .map((checkbox) => Number(checkbox.value))
        .filter((id) => Number.isInteger(id) && id > 0 && unpaid.has(id));
}

function updatePrintedReceiptControls() {
    const locked = Boolean(state.printedReceiptSnapshot && !state.receipt?.billingId);
    els.receiptPaymentMethod.disabled = locked || state.isReceivingPayment;
    for (const checkbox of els.receiptSubjectPicker.querySelectorAll('[data-receipt-enrollment]')) {
        const detail = (state.partialReceiptDraft || state.receipt)?.details?.find(item => Number(item.enrollmentId) === Number(checkbox.value));
        checkbox.disabled = locked || state.isReceivingPayment || Boolean(state.receipt?.billingId && !state.partialReceiptDraft) || Boolean(detail?.isPaid);
    }
    els.receiptEditPrinted.classList.toggle('hidden', !locked);
    els.receiptEditPrinted.disabled = state.isPrintingReceipt || state.isReceivingPayment;
    els.receiptReceivePayment.disabled = Boolean(state.receipt?.billingId) || state.isLoadingReceipt || state.isReceivingPayment || state.requiresReprint || !state.receipt?.receiptDetails?.length;
}

function recalculateReceiptTotals(receipt) {
    const selectedIds = new Set(selectedReceiptEnrollmentIds());

    receipt.details = (receipt.details || []).map((detail) => ({
        ...detail,
        isSelected: detail.isPaid ? false : selectedIds.has(Number(detail.enrollmentId))
    }));
    receipt.receiptDetails = receipt.details.filter((detail) => detail.isSelected);
    receipt.discountAmount = receipt.receiptDetails.reduce((sum, detail) => sum + Number(detail.discountAmount || 0), 0);
    receipt.netAmount = receipt.receiptDetails.reduce((sum, detail) => sum + Number(detail.netAmount || 0), 0);
    receipt.totalAmount = receipt.netAmount + receipt.discountAmount;
}

function renderReceiptSubjectPicker(receipt) {
    const hasBilling = Boolean(receipt.billingId);

    if (!receipt.details?.length) {
        els.receiptSubjectPicker.innerHTML = "";
        return;
    }

    els.receiptSubjectPicker.innerHTML = `
        <div class="receipt-picker-title">${state.partialReceiptDraft ? "เลือกวิชาเพื่อออกบิลเพิ่ม • ไม่เลือกเพื่อพิมพ์ใบเสร็จเดิม" : "เลือกวิชาที่รับเงิน"}</div>
        <div class="receipt-picker-list">
            ${receipt.details.map((detail) => {
                const checked = detail.isPaid || detail.isSelected;
                const disabled = hasBilling || detail.isPaid;
                const note = detail.isPaid
                    ? `จ่ายแล้ว ${detail.paidReceiptBook ? `(${detail.paidReceiptBook}/${detail.paidReceiptNo})` : ""}`
                    : formatMoney(detail.netAmount);

                return `
                    <label class="receipt-subject-option ${detail.isPaid ? "is-paid" : ""}">
                        <input
                            type="checkbox"
                            data-receipt-enrollment
                            value="${escapeHtml(detail.enrollmentId)}"
                            ${checked ? "checked" : ""}
                            ${disabled ? "disabled" : ""}
                        >
                        <span>
                            ${escapeHtml(detail.subjectCode)}
                            (#${escapeHtml(detail.enrollmentId)} • ${escapeHtml(detail.subjectName)} level ${escapeHtml(detail.currentLevelCode)})
                        </span>
                        <strong>${escapeHtml(note)}</strong>
                    </label>
                `;
            }).join("")}
        </div>
    `;
}

function renderReceipt(receipt) {
    const paidText = receipt.billingId
        ? `<div class="receipt-paid-stamp">PAID • Billing #${escapeHtml(receipt.billingId)}</div>`
        : "";
    const latestText = state.selectedRow?.latestReceiptBook
        ? ` • ล่าสุด ${monthName(state.selectedRow.latestBillingMonth)} ${state.selectedRow.latestBillingYear} (${state.selectedRow.latestReceiptBook}/${state.selectedRow.latestReceiptNo})`
        : "";

    els.receiptModalSubtitle.textContent = `เล่ม ${receipt.receiptBook} เลขที่ ${receipt.receiptNo}${latestText}`;
    const hasBilling = Boolean(receipt.billingId);
    const partialReprint = Boolean(state.partialReceiptDraft && !state.partialReceiptDraft.receiptDetails?.length);

    els.receiptCancelPayment.classList.toggle("hidden", !hasBilling || Boolean(state.partialReceiptDraft));
    els.receiptCancelPayment.disabled = !hasBilling || state.isCancellingPayment;
    els.receiptCancelPayment.textContent = state.isCancellingPayment ? "⏳ กำลังยกเลิก" : "↩️ Cancel Receipt";
    els.receiptPaymentControls.classList.toggle("hidden", hasBilling || partialReprint);
    els.receiptSubjectPicker.classList.toggle("hidden", hasBilling && !state.partialReceiptDraft);
    els.receiptReceivePayment.classList.toggle("hidden", hasBilling || partialReprint);
    els.receiptReceivePayment.disabled = hasBilling || state.isLoadingReceipt || state.isReceivingPayment || !receipt.receiptDetails?.length;
    els.receiptReceivePayment.textContent = hasBilling ? "✅ รับเงินแล้ว" : state.partialReceiptDraft ? "💵 รับเงินเพิ่ม" : "💵 รับเงิน";
    els.receiptPrint.textContent = partialReprint ? "🖨️ พิมพ์ใบเสร็จเดิม" : "🖨️ Print";
    renderReceiptSubjectPicker(state.partialReceiptDraft || receipt);
    const { name: studentNamePart, nickname: studentNicknamePart } = splitNickname(receipt.studentName);

    els.receiptPaper.innerHTML = `
        <div class="receipt-center">
            <div class="receipt-title">KUMON</div>
            <div>${escapeHtml(receipt.center?.centerName || "KumonDB")}</div>
            <div>Receipt</div>
        </div>
        <div class="receipt-line"></div>
        <div class="receipt-row">
            <span>Book/No</span>
            <strong>${escapeHtml(receipt.receiptBook)}/${escapeHtml(receipt.receiptNo)}</strong>
        </div>
        <div class="receipt-row">
            <span>Date</span>
            <strong>${escapeHtml(formatDateDisplay(receipt.billingDate))}${receipt.billingTime ? ` ${escapeHtml(formatTimeDisplay(receipt.billingTime))}` : ""}</strong>
        </div>
        <div>Student: ${escapeHtml(studentNamePart)}</div>
        ${studentNicknamePart ? `<div class="receipt-center">${escapeHtml(studentNicknamePart)}</div>` : ""}
        <div>Student ID: ${escapeHtml(receipt.studentId)}</div>
        <div>Tuition: ${escapeHtml(monthNameEn(receipt.billingMonth))} ${escapeHtml(receipt.billingYear)}</div>
        <div>Payment: ${escapeHtml(receipt.paymentMethodName)}</div>
        <div class="receipt-line"></div>
        ${(receipt.receiptDetails || []).map((detail) => `
            <div class="receipt-item">
                <div class="receipt-item-name">
                    ${escapeHtml(detail.subjectCode)}
                    (#${escapeHtml(detail.enrollmentId)} • level ${escapeHtml(detail.currentLevelCode)}${detail.currentZunLevelCode ? ` • Zun ${escapeHtml(detail.currentZunLevelCode)}` : ""})
                </div>
                <div class="receipt-row">
                    <span>Tuition</span>
                    <span>${formatReceiptMoney(detail.tuitionFee)}</span>
                </div>
                ${Number(detail.additionalFee) > 0 ? `
                    <div class="receipt-row">
                        <span>Additional</span>
                        <span>${formatReceiptMoney(detail.additionalFee)}</span>
                    </div>
                ` : ""}
                ${Number(detail.registrationFee) > 0 ? `
                    <div class="receipt-row">
                        <span>Registration</span>
                        <span>${formatReceiptMoney(detail.registrationFee)}</span>
                    </div>
                ` : ""}
                ${Number(detail.discountAmount) > 0 ? `
                    <div class="receipt-row">
                        <span>Discount</span>
                        <span>-${formatReceiptMoney(detail.discountAmount)}</span>
                    </div>
                ` : ""}
                ${detail.statusGroup2Name ? `<div>${escapeHtml(detail.statusGroup2Name)}</div>` : ""}
                <div class="receipt-row">
                    <span>Subtotal</span>
                    <strong>${formatReceiptMoney(detail.netAmount)}</strong>
                </div>
            </div>
        `).join("")}
        ${!(receipt.receiptDetails || []).length ? `<div class="empty-state">เลือกอย่างน้อย 1 วิชาที่ยังไม่ได้จ่าย</div>` : ""}
        <div class="receipt-line"></div>
        <div class="receipt-row">
            <span>Total</span>
            <span>${formatReceiptMoney(receipt.totalAmount)}</span>
        </div>
        <div class="receipt-row">
            <span>Discount</span>
            <span>${formatReceiptMoney(receipt.discountAmount)}</span>
        </div>
        <div class="receipt-row receipt-total">
            <span>Net</span>
            <span>${formatReceiptMoney(receipt.netAmount)}</span>
        </div>
        ${paidText}
        <div class="receipt-line"></div>
        <div class="receipt-center">Thank you</div>
        ${receiptPromotionMarkup}
    `;
    updateReceiptPrintButton();
    updatePrintedReceiptControls();
}

async function refreshReceiptPreview({
    existingBillingId = null,
    selectedEnrollmentIds = null,
    preservePartialDraft = false
} = {}) {
    if (!state.selectedRow) {
        return;
    }

    const period = selectedPeriod();
    const row = state.selectedRow, requestId = ++state.receiptPreviewRequest;
    const isCurrent = () => requestId === state.receiptPreviewRequest && row === state.selectedRow;
    state.isLoadingReceipt = true;
    updateReceiptPrintButton();
    els.receiptReceivePayment.disabled = true;

    setStatus("กำลังเตรียมใบเสร็จ...");

    try {
        const data = await requestJson("/api/payment/receipt/preview", {
            method: "POST",
            body: JSON.stringify({
                enrollmentId: row.sourceEnrollmentId,
                billingDate: todayIsoDate(),
                billingMonth: period.billingMonth,
                billingYear: period.billingYear,
                paymentMethodId: els.receiptPaymentMethod.value || undefined,
                existingBillingId,
                selectedEnrollmentIds
            })
        });
        if (!isCurrent()) return;
        if (preservePartialDraft && Number(data.receipt.billingId) !== Number(existingBillingId)) {
            throw new Error('ไม่พบใบเสร็จเดิม กรุณาตรวจรายการอีกครั้ง ยังไม่ได้ออกบิลใหม่');
        }

        if (data.receipt.alreadyPaid && !data.receipt.billingId) {
            await refreshReceiptPreview({
                existingBillingId: data.receipt.existingBillingId,
                selectedEnrollmentIds
            });
            return;
        }

        state.receipt = data.receipt;
        if (!preservePartialDraft) {
            state.partialReceiptDraft = !data.receipt.billingId && (data.receipt.partiallyPaid || row.isPartial) ? data.receipt : null;
        }
        state.isLoadingReceipt = false;
        renderPaymentMethods(data.paymentMethods, state.receipt.paymentMethodId);
        renderReceipt(state.receipt);
        els.receiptModal.classList.remove("hidden");
        focusPrimaryReceiptAction();
        setStatus("พร้อมพิมพ์ใบเสร็จ");
    } catch (error) {
        if (isCurrent()) { setStatus(error.message, "error"); setReceiptMessage(error.message); }
    } finally {
        if (isCurrent()) {
            state.isLoadingReceipt = false;
            updateReceiptPrintButton();
            els.receiptReceivePayment.disabled = Boolean(state.receipt?.billingId) || state.isReceivingPayment || !state.receipt?.receiptDetails?.length;
            updatePrintedReceiptControls();
        }
    }
}

function updateReceiptSelection() {
    if (state.printedReceiptSnapshot || state.isReceivingPayment) {
        renderReceipt(state.receipt);
        setReceiptMessage('สั่งพิมพ์แล้ว รายการถูกล็อกให้ตรงกับใบเสร็จ หากต้องการเปลี่ยนให้กด “แก้รายการหลังพิมพ์”', 'neutral');
        return;
    }
    const draft = state.partialReceiptDraft || state.receipt;
    if (!draft || draft.billingId) return;
    const wasReprint = Boolean(state.receipt?.billingId);
    recalculateReceiptTotals(draft);
    const reprint = Boolean(state.partialReceiptDraft && !draft.receiptDetails.length);
    // A delayed reprint lookup must never replace a newly selected extra bill.
    state.receiptPreviewRequest++;
    state.isLoadingReceipt = false;
    if (wasReprint || reprint) {
        state.receiptSession++;
        state.isPrintingReceipt = false;
        state.receiptPrintUsed = false;
    }
    state.receipt = draft;
    setReceiptMessage('');
    renderPaymentMethods(null, draft.paymentMethodId);
    renderReceipt(draft);
    if (reprint) {
        const billingId = draft.existingBillingId || draft.details.find(detail => detail.isPaid)?.paidBillingId || state.selectedRow?.billingId;
        if (billingId) void refreshReceiptPreview({ existingBillingId: billingId, selectedEnrollmentIds: [], preservePartialDraft: true });
        else setReceiptMessage('ไม่พบเลขใบเสร็จเดิม กรุณาปิดแล้วเปิดรายการใหม่');
    }
}

// Keyboard-first flow for the till: default to the Print button so a bare
// Enter prints right away, and only fall back to รับเงิน when the printer
// isn't connected (Print stays disabled) so Enter still does something
// useful. Never auto-focuses Cancel Receipt — that's a destructive action
// and shouldn't fire from a stray Enter press.
function focusPrimaryReceiptAction() {
    if (!els.receiptPrint.disabled) {
        els.receiptPrint.focus();
        return;
    }

    if (!els.receiptReceivePayment.classList.contains("hidden") && !els.receiptReceivePayment.disabled) {
        els.receiptReceivePayment.focus();
    }
}

function openReceipt(row) {
    setReceiptMessage('');
    state.selectedRow = row;
    state.receipt = null;
    state.partialReceiptDraft = null;
    state.receiptSession++;
    state.isPrintingReceipt = false;
    state.receiptPrintUsed = false;
    state.printedReceiptSnapshot = null;
    state.requiresReprint = false;
    updateReceiptPrintButton();
    // row.billingId is the billing record for whatever HAS been paid this
    // period — for a fully-paid row that's the whole receipt (reprint/cancel
    // it), but for a partial row it only covers the already-paid subject.
    // Passing it through unconditionally made buildReceiptPreview treat a
    // partial row as "existing receipt" too, which locks every subject
    // (including the still-unpaid one) and hides the pay button behind a
    // "Cancel Receipt"-only view. Only reuse it when the row is fully paid.
    refreshReceiptPreview({
        existingBillingId: row.isPaid ? (row.billingId || null) : null
    });
}

async function closeReceipt() {
    if (state.isReceivingPayment) return;
    if (state.printedReceiptSnapshot && !state.receipt?.billingId) {
        const session = state.receiptSession;
        if (!await confirmReceiptAction('ยังไม่ได้รับเงิน หากปิดรายการนี้ต้องยกเลิกใช้กระดาษที่พิมพ์แล้ว และตรวจรายการใหม่ก่อนรับเงิน\nต้องการปิดหรือไม่?')) return;
        if (session !== state.receiptSession || state.isReceivingPayment) return;
    }
    state.receiptPreviewRequest++;
    state.isLoadingReceipt = false;
    els.receiptModal.classList.add("hidden");
}

async function editPrintedReceipt() {
    if (!state.printedReceiptSnapshot || state.receipt?.billingId || state.isPrintingReceipt || state.isReceivingPayment) return;
    const session = state.receiptSession;
    if (!await confirmReceiptAction('ยกเลิกใช้กระดาษใบเดิมที่พิมพ์แล้วใช่ไหม?\nหลังแก้รายการต้องพิมพ์ใบใหม่ก่อนรับเงิน')) return;
    if (session !== state.receiptSession || state.isReceivingPayment || state.isPrintingReceipt) return;
    state.receiptSession++;
    state.printedReceiptSnapshot = null;
    state.receiptPrintUsed = false;
    state.requiresReprint = true;
    await refreshReceiptPreview({ selectedEnrollmentIds: selectedReceiptEnrollmentIds() });
    setReceiptMessage('ยกเลิกใช้กระดาษใบเดิมแล้ว เลือกวิชา/วิธีจ่ายให้ครบ และพิมพ์ใบใหม่ก่อนรับเงิน', 'neutral');
}

function setReceiptMessage(message, tone = 'error') {
    els.receiptMessage.textContent = message;
    els.receiptMessage.classList.toggle('hidden', !message);
    els.receiptMessage.classList.toggle('is-success', tone === 'success');
    els.receiptMessage.classList.toggle('is-neutral', tone === 'neutral');
}

function confirmReceiptAction(message, { focusConfirm = false } = {}) {
    const dialog = els.receiptConfirmDialog;
    if (dialog.open) return Promise.resolve(false);
    els.receiptConfirmMessage.textContent = message;
    dialog.returnValue = 'cancel';
    return new Promise((resolve) => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
        dialog.showModal();
        dialog.querySelector(focusConfirm ? '[value="confirm"]' : '[value="cancel"]').focus();
    });
}

async function receivePayment() {
    if (!state.selectedRow || !state.receipt || state.receipt.billingId || state.isLoadingReceipt || state.isReceivingPayment || state.requiresReprint || !state.receipt.receiptDetails?.length) {
        return;
    }

    setReceiptMessage('');
    const receipt = state.receipt, selectedRow = state.selectedRow;
    const payload = {
        enrollmentId: selectedRow.sourceEnrollmentId,
        billingDate: receipt.billingDate,
        billingMonth: receipt.billingMonth,
        billingYear: receipt.billingYear,
        paymentMethodId: els.receiptPaymentMethod.value || receipt.paymentMethodId,
        selectedEnrollmentIds: selectedReceiptEnrollmentIds(),
        expectedReceiptSnapshot: state.printedReceiptSnapshot || receiptSnapshot(receipt)
    };
    const confirmMessage = [
        "รับเงินและบันทึกใบเสร็จนี้ใช่ไหม?",
        `นักเรียน: ${state.receipt.studentName}`,
        `ค่าเรียน: ${monthName(state.receipt.billingMonth)} ${state.receipt.billingYear}`,
        `จำนวนวิชา: ${state.receipt.receiptDetails?.length || 0}`,
        `ยอดสุทธิ: ${formatMoney(state.receipt.netAmount)}`,
        `วิธีจ่าย: ${els.receiptPaymentMethod.options[els.receiptPaymentMethod.selectedIndex]?.textContent || state.receipt.paymentMethodName}`
    ].join("\n");

    if (!await confirmReceiptAction(confirmMessage, { focusConfirm: true })) {
        return;
    }
    if (state.isReceivingPayment) return;
    if (state.receipt !== receipt || state.selectedRow !== selectedRow
        || payload.expectedReceiptSnapshot !== receiptSnapshot(state.receipt)
        || String(payload.paymentMethodId) !== String(els.receiptPaymentMethod.value || receipt.paymentMethodId)
        || payload.selectedEnrollmentIds.join(',') !== selectedReceiptEnrollmentIds().join(',')) {
        setReceiptMessage('ข้อมูลใบเสร็จเปลี่ยนระหว่างยืนยัน กรุณาตรวจยอดและเลือกวิชาใหม่ ยังไม่ได้รับเงิน');
        return;
    }

    state.isReceivingPayment = true;
    updatePrintedReceiptControls();
    els.receiptReceivePayment.disabled = true;
    els.receiptReceivePayment.textContent = "⏳ กำลังบันทึก";

    try {
        const data = await requestJson("/api/payment/receipt/payment", {
            method: "POST",
            body: JSON.stringify(payload)
        });

        state.receipt = data.receipt;
        state.isReceivingPayment = false;
        // Close right away instead of re-rendering into the post-payment
        // "Cancel Receipt" view — the flow should end at "received", not
        // linger on a screen whose main action is undoing what just happened.
        closeReceipt();
        // Straight back into the search box with its text selected, so the
        // next name typed just replaces it — the till moves on to the next
        // student without needing a click first.
        selectInputText(els.paymentSearch);
        const refreshed = await loadPaymentStatus();
        setStatus(refreshed ? `รับเงินแล้ว Billing #${data.billingId}` : `รับเงินแล้ว Billing #${data.billingId} • โหลดรายการไม่สำเร็จ กรุณากด Refresh`, refreshed ? undefined : 'error');
    } catch (error) {
        state.isReceivingPayment = false;
        setReceiptMessage(error.message);
        setStatus(error.message, "error");
        renderReceipt(state.receipt);
    }
}

async function cancelPayment() {
    if (!state.selectedRow || !state.receipt?.billingId || state.isCancellingPayment) {
        return;
    }

    const billingId = state.receipt.billingId;
    const confirmMessage = [
        "ยกเลิกใบเสร็จนี้ใช่ไหม?",
        `ใบเสร็จ: ${state.receipt.receiptBook}/${state.receipt.receiptNo}`,
        `นักเรียน: ${state.receipt.studentName}`,
        `ค่าเรียน: ${monthName(state.receipt.billingMonth)} ${state.receipt.billingYear}`,
        "ยกเลิกใบเสร็จและประวัติที่บิลนี้สร้าง โดยไม่ย้อนสถานะที่แก้ภายหลัง"
    ].join("\n");

    if (!await confirmReceiptAction(confirmMessage)) {
        return;
    }
    if (state.isCancellingPayment) return;
    if (state.receipt?.billingId !== billingId) {
        setReceiptMessage('ใบเสร็จเปลี่ยนระหว่างยืนยัน กรุณาตรวจใหม่ ยังไม่ได้ยกเลิก');
        return;
    }

    state.isCancellingPayment = true;
    setReceiptMessage('');
    renderReceipt(state.receipt);

    try {
        const data = await requestJson("/api/payment/receipt/cancel", {
            method: "POST",
            body: JSON.stringify({
                billingId
            })
        });

        closeReceipt();
        await loadPaymentStatus();
        setStatus(`ยกเลิกใบเสร็จ ${data.receiptBook}/${data.receiptNo} แล้ว${data.warning ? ' • ' + data.warning : ''}`);
    } catch (error) {
        setReceiptMessage(error.message);
        setStatus(error.message, "error");
    } finally {
        state.isCancellingPayment = false;
        if (state.receipt?.billingId) {
            renderReceipt(state.receipt);
        }
    }
}

function currentRowsForExport() {
    return state.rows.filter((row) => !row.isPaid);
}

function csvCell(value) {
    return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function exportUnpaidCsv() {
    const rows = currentRowsForExport();

    if (!rows.length) {
        setStatus("ไม่มีรายการค้างจ่ายให้ export");
        return;
    }

    const period = selectedPeriod();
    const header = [
        "student_id",
        "student_name",
        "nickname",
        "subjects",
        "expected_net",
        "latest_receipt",
        "latest_period"
    ];
    const lines = [
        header.map(csvCell).join(","),
        ...rows.map((row) => [
            row.studentId,
            row.studentName,
            row.nickname ? `น้อง${row.nickname}` : "",
            row.subjects || "",
            formatMoney(row.isPartial ? row.unpaidNetAmount : row.expectedNetAmount || 0),
            row.latestReceiptBook ? `${row.latestReceiptBook}/${row.latestReceiptNo}` : "",
            row.latestBillingMonth ? `${monthName(row.latestBillingMonth)} ${row.latestBillingYear}` : ""
        ].map(csvCell).join(","))
    ];
    const blob = new Blob([`\uFEFF${lines.join("\n")}`], {
        type: "text/csv;charset=utf-8"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = `kumon-unpaid-${period.billingYear}-${String(period.billingMonth).padStart(2, "0")}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus(`Export รายชื่อค้างจ่าย ${rows.length} รายการแล้ว`);
}

// Sends a raw ESC/POS test payload straight to the printer's Windows
// queue, server-side — see services/printerRawService.js. This replaces
// an earlier window.print()-based version: Chrome's print preview dialog
// turned out to be unreliable on the till PC (would randomly close itself
// in well under a second, before ever reaching the printer — confirmed via
// zero jobs ever landing in the Windows print queue across many attempts),
// so this bypasses the browser's print pipeline entirely instead.
async function printTestReceipt() {
    // Same re-entry guard as printReceiptViaBackend(), same reason — a
    // rapid double-press (Enter repeated while focused, a fast double
    // click) with nothing here to stop it would fire an independent
    // test print for each press.
    if (state.isPrintingTest) {
        return;
    }

    state.isPrintingTest = true;
    els.printTestButton.disabled = true;
    const originalLabel = els.printTestButton.textContent;
    els.printTestButton.textContent = "⏳ กำลังส่ง...";
    setStatus("กำลังส่งทดสอบพิมพ์...");

    try {
        await requestJson("/api/payment/print-raw-test", { method: "POST" });
        setStatus("ส่งทดสอบพิมพ์แล้ว — เช็คที่เครื่องพิมพ์");
    } catch (error) {
        setStatus(error.message, "error");
    } finally {
        state.isPrintingTest = false;
        els.printTestButton.textContent = originalLabel;
        els.printTestButton.disabled = !state.printerConnected;
    }
}

// Same raw ESC/POS path as printTestReceipt — server formats and prints
// state.receipt directly (see services/printerRawService.js's
// buildReceiptPayload, which mirrors renderReceipt()'s markup) instead of
// window.print()-ing the on-screen #receiptModal.
async function printReceiptViaBackend() {
    // Reported live: a receipt printed several times over from what the
    // till operator was sure was one action — this button had no
    // re-entry guard at all (unlike receivePayment()/cancelPayment(),
    // which both check + disable), so pressing Enter more than once
    // while it's focused (browsers fire a button's click on Enter same
    // as a mouse click), or any other rapid double-press, fired an
    // independent, un-guarded print request each time.
    if (!state.receipt?.receiptDetails?.length || state.isLoadingReceipt || state.isPrintingReceipt || state.receiptPrintUsed || !state.printerConnected) {
        return;
    }

    const session = state.receiptSession;
    const receipt = state.receipt;
    const payload = JSON.stringify(receipt);
    const label = `${receipt.receiptBook}/${receipt.receiptNo} • ${receipt.studentName}`;
    const isCurrent = () => session === state.receiptSession;
    const isVisible = () => isCurrent() && !els.receiptModal.classList.contains("hidden");
    state.isPrintingReceipt = true;
    state.receiptPrintUsed = true;
    if (!receipt.billingId) {
        state.printedReceiptSnapshot = receiptSnapshot(receipt);
        state.requiresReprint = false;
    }
    updateReceiptPrintButton();
    updatePrintedReceiptControls();
    setStatus("ส่งงานพิมพ์เบื้องหลังแล้ว • รับเงินต่อได้เลย");
    // The click handler's request continues independently. Move to Receive now;
    // a slow printer must not hold keyboard focus or the next receipt hostage.
    focusPrimaryReceiptAction();

    try {
        await requestJson("/api/payment/print-receipt", {
            method: "POST",
            body: payload
        });
        if (isVisible()) setStatus(`ส่งใบเสร็จ ${label} ไปยังเครื่องพิมพ์แล้ว`);
    } catch (error) {
        const message = `ส่งพิมพ์ใบเสร็จ ${label} ไม่สำเร็จ: ${error.message}`;
        setStatus(message, "error");
        if (isVisible()) setReceiptMessage(message);
    } finally {
        if (isCurrent()) {
            state.isPrintingReceipt = false;
            updateReceiptPrintButton();
            updatePrintedReceiptControls();
        }
    }
}

function updateReceiptPrintButton() {
    els.receiptPrint.disabled = !state.printerConnected || state.isLoadingReceipt || !state.receipt?.receiptDetails?.length || state.isPrintingReceipt || state.receiptPrintUsed;
    els.receiptPrint.title = state.receiptPrintUsed
        ? "สั่งพิมพ์แล้ว หากต้องการพิมพ์ซ้ำให้ปิดและเปิดใบเสร็จใหม่"
        : state.printerConnected ? "" : "เครื่องพิมพ์ยังไม่พร้อม — เช็คสถานะที่มุมขวาบนก่อน";
}

// Reads real Windows printer status server-side (browsers have no API for
// this — see services/printerService.js). Not a print test: this just
// checks what Windows itself already believes about the default printer.
function applyPrinterConnected(connected) {
    state.printerConnected = connected;

    const title = connected ? "" : "เครื่องพิมพ์ยังไม่พร้อม — เช็คสถานะที่มุมขวาบนก่อน";

    updateReceiptPrintButton();
    els.printTestButton.disabled = !connected;
    els.printTestButton.title = title;
}

async function checkPrinterStatus() {
    const requestId = ++state.printerStatusRequest;
    els.printerStatusBadge.classList.remove("is-connected", "is-disconnected");
    els.printerStatusText.textContent = "🖨️ กำลังเช็ค...";
    applyPrinterConnected(false);

    try {
        const data = await requestJson("/api/payment/printer-status");
        if (requestId !== state.printerStatusRequest) {
            return;
        }

        if (!data.supported) {
            els.printerStatusText.textContent = "🖨️ เช็คไม่ได้";
            els.printerStatusBadge.title = data.detail;
            return;
        }

        els.printerStatusBadge.classList.toggle("is-connected", data.connected === true);
        els.printerStatusBadge.classList.toggle("is-disconnected", data.connected === false);
        els.printerStatusText.textContent = data.connected
            ? `🖨️ ${data.printerName || "พร้อมพิมพ์"}`
            : "🖨️ ไม่ได้เชื่อมต่อ";
        els.printerStatusBadge.title = `${data.detail} (กดเพื่อเช็คใหม่)`;
        applyPrinterConnected(data.connected === true);
    } catch (error) {
        if (requestId !== state.printerStatusRequest) {
            return;
        }
        els.printerStatusText.textContent = "🖨️ เช็คไม่ได้";
        els.printerStatusBadge.title = error.message;
    }
}

async function printUnpaidList() {
    const rows = currentRowsForExport();

    if (!rows.length) {
        setStatus("ไม่มีรายการค้างจ่ายให้ print");
        return;
    }

    const period = selectedPeriod();
    const html = `
        <!doctype html>
        <html lang="th">
        <head>
            <meta charset="utf-8">
            <title>Unpaid ${monthName(period.billingMonth)} ${period.billingYear}</title>
            <style>
                body { font-family: Arial, sans-serif; color: #111827; }
                h1 { font-size: 20px; margin: 0 0 4px; }
                .subtle { color: #64748b; margin-bottom: 14px; }
                table { width: 100%; border-collapse: collapse; font-size: 12px; }
                th, td { border: 1px solid #d8e2ee; padding: 6px 8px; text-align: left; }
                th { background: #f1f5f9; }
                .money { text-align: right; }
            </style>
        </head>
        <body>
            <h1>รายชื่อค้างจ่าย</h1>
            <div class="subtle">ค่าเรียน ${monthName(period.billingMonth)} ${period.billingYear} • ${rows.length} รายการ</div>
            <table>
                <thead>
                    <tr>
                        <th>ID</th>
                        <th>Student</th>
                        <th>Subjects</th>
                        <th>Expected Net</th>
                        <th>Latest</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows.map((row) => `
                        <tr>
                            <td>#${escapeHtml(row.studentId)}</td>
                            <td>${escapeHtml(row.studentName)}${row.nickname ? `<br>น้อง${escapeHtml(row.nickname)}` : ""}</td>
                            <td>${escapeHtml(row.subjects || "-")}</td>
                            <td class="money">${formatMoney(row.isPartial ? row.unpaidNetAmount : row.expectedNetAmount || 0)}</td>
                            <td>${row.latestReceiptBook ? `${escapeHtml(monthName(row.latestBillingMonth))} ${escapeHtml(row.latestBillingYear)} • ${escapeHtml(row.latestReceiptBook)}/${escapeHtml(row.latestReceiptNo)}` : "-"}</td>
                        </tr>
                    `).join("")}
                </tbody>
            </table>
        </body>
        </html>
    `;
    if (window.kumonDesktop?.printHtml) {
        try {
            const result = await window.kumonDesktop.printHtml(html);
            setStatus(result.printed ? `พิมพ์รายชื่อค้างจ่าย ${rows.length} รายการแล้ว` : 'ยกเลิกการพิมพ์');
        } catch (error) { setStatus(error.message, 'error'); }
        return;
    }
    const printWindow = window.open("", "_blank", "width=900,height=700");
    if (!printWindow) { setStatus("Browser บล็อกหน้าต่าง print", "error"); return; }
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    printWindow.print();
    setStatus(`เตรียม print รายชื่อค้างจ่าย ${rows.length} รายการ`);
}

function bindEvents() {
    [
        els.billingMonth,
        els.billingYear
    ].forEach((element) => element.addEventListener("change", () => {
        syncQuickFilterButtons();
        loadPaymentStatus();
    }));

    els.paymentSearch.addEventListener("input", () => {
        clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(loadPaymentStatus, 180);
    });
    bindSelectAllInput(els.paymentSearch);
    els.refreshButton.addEventListener("click", loadPaymentStatus);
    els.printUnpaidButton.addEventListener("click", printUnpaidList);
    els.printTestButton.addEventListener("click", printTestReceipt);
    els.printerStatusBadge.addEventListener("click", checkPrinterStatus);
    els.exportUnpaidButton.addEventListener("click", exportUnpaidCsv);
    els.moneyVisibilityToggle.addEventListener("click", () => {
        state.moneyVisible = !state.moneyVisible;
        applyMoneyVisibility();
    });
    document.querySelectorAll("[data-status-filter]").forEach((button) => {
        button.addEventListener("click", () => {
            state.statusFilter = button.dataset.statusFilter;
            syncQuickFilterButtons();
            loadPaymentStatus();
        });
    });
    els.paymentTableWrap.addEventListener("click", (event) => {
        const button = event.target.closest("[data-receipt-row-index]");

        if (!button) {
            return;
        }

        const row = state.rows[Number(button.dataset.receiptRowIndex)];

        if (row) {
            openReceipt(row);
        }
    });
    els.receiptClose.addEventListener("click", closeReceipt);
    els.receiptModal.addEventListener("mousedown", (event) => {
        if (event.target === els.receiptModal) {
            closeReceipt();
        }
    });
    els.receiptPrint.addEventListener("click", printReceiptViaBackend);
    els.receiptEditPrinted.addEventListener("click", editPrintedReceipt);
    els.receiptCancelPayment.addEventListener("click", cancelPayment);
    els.receiptReceivePayment.addEventListener("click", receivePayment);
    els.receiptSubjectPicker.addEventListener("change", (event) => {
        if (!event.target.matches("[data-receipt-enrollment]") || !state.receipt?.details) {
            return;
        }

        updateReceiptSelection();
    });
    els.receiptPaymentMethod.addEventListener("change", () => {
        if (state.printedReceiptSnapshot || state.isReceivingPayment) {
            renderPaymentMethods(null, state.receipt.paymentMethodId);
            updatePrintedReceiptControls();
            return;
        }
        if (state.receipt?.billingId) {
            return;
        }

        refreshReceiptPreview({
            selectedEnrollmentIds: selectedReceiptEnrollmentIds()
        });
    });
}

function init() {
    setupMonthSelect(els.billingMonth);
    setDefaultPeriod();
    bindEvents();
    syncQuickFilterButtons();
    loadPaymentStatus();
    checkPrinterStatus();
}

init();
