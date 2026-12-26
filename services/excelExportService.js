// Export is optional at startup. Share the first load across concurrent exports;
// a failed load must remain retryable after dependencies have been repaired.
let excelModule;
export function loadExcel() {
    if (!excelModule) {
        excelModule = import("exceljs").then(module => module.default).catch(error => {
            excelModule = undefined;
            throw error;
        });
    }
    return excelModule;
}

// Sheet names in Excel are capped at 31 characters and can't contain
// : \ / ? * [ ]
function safeSheetName(name) {
    return String(name || "Sheet")
        .replace(/[:\\/?*[\]]/g, " ")
        .slice(0, 31)
        .trim() || "Sheet";
}

// Turns { name, columns, rows: [{label, values, total}], columnTotals, grandTotal }
// (the exact shape the forecast/order/expected-stock pivots already use in
// the browser) into one worksheet: header row (Level + columns + รวม), one
// row per level, and a bold totals row at the bottom.
export async function buildPivotWorkbook(sheets) {
    const ExcelJS = await loadExcel();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "KumonDB";
    workbook.created = new Date();

    sheets.forEach((sheetDef) => {
        const sheet = workbook.addWorksheet(safeSheetName(sheetDef.name));
        const columns = Array.isArray(sheetDef.columns) ? sheetDef.columns : [];
        const rows = Array.isArray(sheetDef.rows) ? sheetDef.rows : [];

        sheet.addRow(["Level", ...columns, "รวม"]);
        sheet.getRow(1).font = { bold: true };

        rows.forEach((row) => {
            const values = columns.map((column) => {
                const value = row.values ? row.values[column] : undefined;

                return value === undefined || value === null ? "" : value;
            });

            sheet.addRow([row.label, ...values, row.total ?? ""]);
        });

        const columnTotals = sheetDef.columnTotals || {};
        const totalsRow = sheet.addRow([
            "รวม",
            ...columns.map((column) => columnTotals[column] ?? ""),
            sheetDef.grandTotal ?? ""
        ]);

        totalsRow.font = { bold: true };

        sheet.getColumn(1).width = 14;

        for (let index = 2; index <= columns.length + 2; index += 1) {
            sheet.getColumn(index).width = 9;
        }

        sheet.views = [{ state: "frozen", xSplit: 1, ySplit: 1 }];
    });

    return workbook;
}

// Generic flat table -> single-sheet .xlsx: one header row (bold, frozen)
// then one row per data row, both given as plain arrays already in column
// order — no pivoting, just a straight list export (e.g. the Report
// page's event-summary roster).
export async function buildFlatWorkbook({ sheetName, columns, rows }) {
    const ExcelJS = await loadExcel();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "KumonDB";
    workbook.created = new Date();

    const sheet = workbook.addWorksheet(safeSheetName(sheetName));
    const safeColumns = Array.isArray(columns) ? columns : [];
    const safeRows = Array.isArray(rows) ? rows : [];

    sheet.addRow(safeColumns);
    sheet.getRow(1).font = { bold: true };

    safeRows.forEach((row) => {
        sheet.addRow(safeColumns.map((_, index) => row[index] ?? ""));
    });

    safeColumns.forEach((_, index) => {
        sheet.getColumn(index + 1).width = 16;
    });

    sheet.views = [{ state: "frozen", xSplit: 0, ySplit: 1 }];

    return workbook;
}

const PARENT_MEETING_THIN_BORDER = {
    top: { style: "thin", color: { argb: "FF000000" } },
    left: { style: "thin", color: { argb: "FF000000" } },
    bottom: { style: "thin", color: { argb: "FF000000" } },
    right: { style: "thin", color: { argb: "FF000000" } }
};

function styleHeaderCell(cell, argb) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
    cell.font = { name: "Tahoma", size: 11, bold: true, color: { argb: "FF000000" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = PARENT_MEETING_THIN_BORDER;
}

// Parent-meeting summary workbook: 2-row merged colored headers matching the
// center's reference sheet (ME blue, EFL orange, TRP green), one row per
// student sorted by grade -> Thai nickname.
export async function buildParentMeetingWorkbook({ rows = [] } = {}) {
    const ExcelJS = await loadExcel();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "KumonDB";
    workbook.created = new Date();

    const sheet = workbook.addWorksheet(safeSheetName("Result"));

    const staticHeaders = [
        ["A", "No."],
        ["B", "ชื่อ"],
        ["C", "นามสกุล"],
        ["D", "ชื่อเล่น"],
        ["E", "Grade"],
        ["F", "Study"],
        ["G", "เบอร์โทร"]
    ];

    staticHeaders.forEach(([col, label]) => {
        sheet.mergeCells(`${col}1:${col}2`);
        const cell = sheet.getCell(`${col}1`);
        cell.value = label;
        styleHeaderCell(cell, "FFBDD7EE");
        sheet.getCell(`${col}2`).border = PARENT_MEETING_THIN_BORDER;
    });

    const subjectGroups = [
        { label: "ME", startCol: "H", endCol: "I", argb: "FFBDD7EE" },
        { label: "EFL", startCol: "J", endCol: "K", argb: "FFED7D31" },
        { label: "TRP", startCol: "L", endCol: "M", argb: "FF70AD47" }
    ];

    subjectGroups.forEach(({ label, startCol, endCol, argb }) => {
        sheet.mergeCells(`${startCol}1:${endCol}1`);
        const topCell = sheet.getCell(`${startCol}1`);
        topCell.value = label;
        styleHeaderCell(topCell, argb);
        sheet.getCell(`${endCol}1`).border = PARENT_MEETING_THIN_BORDER;

        const nowCell = sheet.getCell(`${startCol}2`);
        nowCell.value = "Now";
        styleHeaderCell(nowCell, argb);

        const resultCell = sheet.getCell(`${endCol}2`);
        resultCell.value = "Result";
        styleHeaderCell(resultCell, argb);
    });

    sheet.getRow(1).height = 24;
    sheet.getRow(2).height = 22;

    rows.forEach((row, index) => {
        const excelRow = sheet.getRow(index + 3);
        const values = [
            row.no,
            row.firstName ?? "",
            row.lastName ?? "",
            row.nickname ?? "",
            row.grade ?? "",
            row.study ?? "",
            row.phone ?? "",
            row.meNow ?? "-",
            row.meResult ?? "-",
            row.eflNow ?? "-",
            row.eflResult ?? "-",
            row.trpNow ?? "-",
            row.trpResult ?? "-"
        ];

        values.forEach((value, colIndex) => {
            const cell = excelRow.getCell(colIndex + 1);
            cell.value = value;
            cell.font = { name: "Tahoma", size: 11, color: { argb: "FF000000" } };
            cell.alignment = { vertical: "middle", horizontal: "center" };
            cell.border = PARENT_MEETING_THIN_BORDER;
            if (colIndex === 6) {
                cell.numFmt = "@";
            }
        });
        excelRow.height = 21;
    });

    const widths = [6, 18, 22, 18, 9, 11, 15, 10, 10, 10, 10, 10, 10];
    widths.forEach((width, index) => {
        sheet.getColumn(index + 1).width = width;
    });

    sheet.views = [{ state: "frozen", xSplit: 0, ySplit: 2 }];

    return workbook;
}
