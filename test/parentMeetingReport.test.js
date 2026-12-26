import assert from "node:assert/strict";
import { test } from "node:test";
import pool from "../config/db.js";
import {
    buildParentMeetingReport,
    formatParentMeetingResult,
    formatStudyDuration,
    formatThaiPhone,
    getLatestBillingPeriod,
    monthEndDate
} from "../services/parentMeetingReportService.js";
import { buildParentMeetingWorkbook } from "../services/excelExportService.js";

test("formatStudyDuration computes exact calendar years and months with omitted zeros", () => {
    assert.equal(formatStudyDuration("2024-12-01", monthEndDate(12, 2026)), "2Y");
    assert.equal(formatStudyDuration("2026-04-01", monthEndDate(12, 2026)), "8M");
    assert.equal(formatStudyDuration("2021-03-10", monthEndDate(12, 2026)), "5Y 9M");
    assert.equal(formatStudyDuration("2026-12-15", monthEndDate(12, 2026)), "0M");
    assert.equal(formatStudyDuration("2025-01-31", monthEndDate(2, 2026)), "1Y");
    assert.equal(formatStudyDuration(new Date(2024, 11, 1), new Date(2026, 11, 31)), "2Y");
    assert.equal(formatStudyDuration(null, monthEndDate(12, 2026)), "");
    assert.equal(formatStudyDuration("2027-01-01", monthEndDate(12, 2026)), "0M");
});

test("formatThaiPhone formats 10-digit numbers and leaves blank values empty", () => {
    assert.equal(formatThaiPhone("0800000001"), "080-000-0001");
    assert.equal(formatThaiPhone("080-000-0001"), "080-000-0001");
    assert.equal(formatThaiPhone("080 000 0001"), "080-000-0001");
    assert.equal(formatThaiPhone("021234567"), "021234567");
    assert.equal(formatThaiPhone(""), "");
    assert.equal(formatThaiPhone(null), "");
});

test("formatParentMeetingResult maps KumonDB sync codes, TRP II/III, and month-end cutoff", () => {
    const cutoff = monthEndDate(12, 2026);
    assert.equal(formatParentMeetingResult({
        subjectCode: "EFL", schoolGradeClass: "ป.3", levelCode: "F", displayNo: 200, cutoffDate: cutoff
    }), "3-Year");
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "ป.5", levelCode: "G", displayNo: 150, cutoffDate: cutoff
    }), "2-Year");
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "ป.4", levelCode: "E", displayNo: 30, cutoffDate: cutoff
    }), "KIS");
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "ป.4", levelCode: "F", displayNo: 140, cutoffDate: cutoff
    }), "2-Year");
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "ป.5", levelCode: "F", displayNo: 140, cutoffDate: cutoff
    }), "6-M");
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "อ.3", levelCode: "F", displayNo: 200, cutoffDate: cutoff
    }), "5-Year");
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "อ.3", levelCode: "G", displayNo: 200, cutoffDate: cutoff
    }), "7-Year");
    // TRP II levels count as the second half (+6 months) of the school year.
    assert.equal(formatParentMeetingResult({
        subjectCode: "TRP", schoolGradeClass: "ป.1", levelCode: "BII", displayNo: 200, cutoffDate: cutoff
    }), "6-M");
    assert.equal(formatParentMeetingResult({
        subjectCode: "TRP", schoolGradeClass: "ม.1", levelCode: "III", displayNo: 200, cutoffDate: cutoff
    }), "2-Year");
    // TRP has no curriculum past III for ม.4-ม.6.
    assert.equal(formatParentMeetingResult({
        subjectCode: "TRP", schoolGradeClass: "ม.4", levelCode: "III", displayNo: 200, cutoffDate: cutoff
    }), "-");
    // Behind grade level or missing packet number -> "-".
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "ป.5", levelCode: "B", displayNo: 50, cutoffDate: cutoff
    }), "-");
    assert.equal(formatParentMeetingResult({
        subjectCode: "ME", schoolGradeClass: "ป.2", levelCode: "C", displayNo: null, cutoffDate: cutoff
    }), "-");
});

test("buildParentMeetingReport auto-selects latest billing month, filters A, sorts grade then Thai nickname, and resolves fallback WS", async (t) => {
    const queries = [];
    t.mock.method(pool, "query", async (sql, params) => {
        queries.push({ sql, params });

        if (sql.includes("ORDER BY b.billing_year DESC, b.billing_month DESC")) {
            return { rows: [{ billing_year: 2026, billing_month: 12 }] };
        }

        if (sql.includes("WITH billed_enrollments AS")) {
            assert.deepEqual(params, [12, 2026, ["ME", "EFL", "TRP"]]);
            assert.ok(sql.includes("COALESCE(es.status_code, bl.status_code, cur_st.status_code, '') <> 'A'"));
            assert.ok(sql.includes("MIN(e_all.en_start_date)"));
            return {
                rows: [
                    // Student 2 (ป.2, nickname เอ -> comes after Student 4 in ป.2)
                    {
                        enrollment_id: 201, student_id: 2, first_name: "สมชาย", last_name: "ใจดี",
                        nickname: "เอ", school_grade_id: 5, school_grade_class: "ป.2", mobile: "0800000002",
                        subject_code: "ME", earliest_start_date: "2024-12-01",
                        current_level_code: "D", current_level_type: 1, start_level_code: "A", start_worksheet_no: 1
                    },
                    // Student 4 (ป.2, nickname กานต์ -> same grade as Student 2, earlier Thai nickname so comes first in ป.2)
                    {
                        enrollment_id: 401, student_id: 4, first_name: "พิมพ์", last_name: "ดีงาม",
                        nickname: "กานต์", school_grade_id: 5, school_grade_class: "ป.2", mobile: "0800000004",
                        subject_code: "ME", earliest_start_date: "2025-12-01",
                        current_level_code: "B", current_level_type: 1, start_level_code: "B", start_worksheet_no: 1
                    },
                    // Student 3 (อ.3, nickname เอ -> lowest grade_id so comes first overall)
                    {
                        enrollment_id: 301, student_id: 3, first_name: "นภา", last_name: "สดใส",
                        nickname: "เอ", school_grade_id: 3, school_grade_class: "อ.3", mobile: "",
                        subject_code: "EFL", earliest_start_date: "2026-04-01",
                        current_level_code: "3A", current_level_type: 1, start_level_code: "3A", start_worksheet_no: 11
                    },
                    // Student 1 (ป.3, nickname ก้อง -> highest grade_id so comes last despite earlier nickname)
                    // ME has period WS (including capped 200), EFL uses fallback prior WS, TRP uses enrollment current level only (no packet)
                    {
                        enrollment_id: 101, student_id: 1, first_name: "ธนากร", last_name: "รุ่งเรือง",
                        nickname: "ก้อง", school_grade_id: 6, school_grade_class: "ป.3", mobile: "0800000001",
                        subject_code: "ME", earliest_start_date: "2021-03-01",
                        current_level_code: "F", current_level_type: 1, start_level_code: "A", start_worksheet_no: 1
                    },
                    {
                        enrollment_id: 102, student_id: 1, first_name: "ธนากร", last_name: "รุ่งเรือง",
                        nickname: "ก้อง", school_grade_id: 6, school_grade_class: "ป.3", mobile: "0800000001",
                        subject_code: "EFL", earliest_start_date: "2021-03-01",
                        current_level_code: "F", current_level_type: 1, start_level_code: "A", start_worksheet_no: 1
                    },
                    {
                        enrollment_id: 103, student_id: 1, first_name: "ธนากร", last_name: "รุ่งเรือง",
                        nickname: "ก้อง", school_grade_id: 6, school_grade_class: "ป.3", mobile: "0800000001",
                        subject_code: "TRP", earliest_start_date: "2021-03-01",
                        current_level_code: "BII", current_level_type: 1, start_level_code: "A", start_worksheet_no: 1
                    }
                ]
            };
        }

        if (sql.includes("current_cpws AS")) {
            assert.ok(sql.includes("lm.level_type = 1"));
            assert.ok(sql.includes("AND wu.cpws = TRUE"));
            return {
                rows: [
                    { enrollment_id: 101, level_code: "F", actual_worksheet_no: 195 },
                    { enrollment_id: 201, level_code: "D", actual_worksheet_no: 141 }
                ]
            };
        }

        if (sql.includes("WITH latest_period AS")) {
            assert.deepEqual(params, [[401, 301, 102, 103], 12, 2026]);
            assert.ok(sql.includes("lm.level_type = 1"));
            return {
                rows: [
                    { enrollment_id: 102, level_code: "F", actual_worksheet_no: 191 }
                ]
            };
        }

        throw new Error(`Unexpected query: ${sql}`);
    });

    const report = await buildParentMeetingReport();
    assert.equal(report.month, 12);
    assert.equal(report.year, 2026);
    assert.equal(report.rows.length, 4);

    assert.deepEqual(report.rows[0], {
        no: 1,
        firstName: "นภา",
        lastName: "สดใส",
        nickname: "เอ",
        grade: "อ.3",
        study: "8M",
        phone: "",
        meNow: "-",
        meResult: "-",
        eflNow: "3A20",
        eflResult: "-",
        trpNow: "-",
        trpResult: "-"
    });

    assert.deepEqual(report.rows[1], {
        no: 2,
        firstName: "พิมพ์",
        lastName: "ดีงาม",
        nickname: "กานต์",
        grade: "ป.2",
        study: "1Y",
        phone: "080-000-0004",
        meNow: "B10",
        meResult: "-",
        eflNow: "-",
        eflResult: "-",
        trpNow: "-",
        trpResult: "-"
    });

    assert.deepEqual(report.rows[2], {
        no: 3,
        firstName: "สมชาย",
        lastName: "ใจดี",
        nickname: "เอ",
        grade: "ป.2",
        study: "2Y",
        phone: "080-000-0002",
        meNow: "D150",
        meResult: "2-Year",
        eflNow: "-",
        eflResult: "-",
        trpNow: "-",
        trpResult: "-"
    });

    assert.deepEqual(report.rows[3], {
        no: 4,
        firstName: "ธนากร",
        lastName: "รุ่งเรือง",
        nickname: "ก้อง",
        grade: "ป.3",
        study: "5Y 9M",
        phone: "080-000-0001",
        meNow: "F200",
        meResult: "3-Year",
        eflNow: "F200",
        eflResult: "3-Year",
        trpNow: "BII",
        trpResult: "-"
    });

    assert.equal(queries.length, 4);
});

test("buildParentMeetingReport handles empty database and invalid periods", async (t) => {
    t.mock.method(pool, "query", async () => ({ rows: [] }));

    assert.equal(await getLatestBillingPeriod(), null);
    assert.deepEqual(await buildParentMeetingReport(), {
        month: null,
        year: null,
        cutoffDate: null,
        rows: []
    });
    await assert.rejects(
        () => buildParentMeetingReport({ month: 13, year: 2026 }),
        (error) => error.statusCode === 400
    );
    await assert.rejects(
        () => buildParentMeetingReport({ month: 12, year: "" }),
        (error) => error.statusCode === 400
    );
});

test("buildParentMeetingWorkbook writes 2-row merged colored headers and text phone numbers", async () => {
    const workbook = await buildParentMeetingWorkbook({
        rows: [
            {
                no: 1,
                firstName: "ตัวอย่าง",
                lastName: "ทดสอบ",
                nickname: "บี",
                grade: "ป.3",
                study: "5Y 9M",
                phone: "080-000-0001",
                meNow: "-",
                meResult: "-",
                eflNow: "F200",
                eflResult: "3-Year",
                trpNow: "-",
                trpResult: "-"
            }
        ]
    });

    const buffer = await workbook.xlsx.writeBuffer();
    await workbook.xlsx.load(buffer);

    const sheet = workbook.getWorksheet("Result");
    assert.ok(sheet);
    assert.equal(sheet.getCell("A1").value, "No.");
    assert.equal(sheet.getCell("B1").value, "ชื่อ");
    assert.equal(sheet.getCell("D1").value, "ชื่อเล่น");
    assert.equal(sheet.getCell("H1").value, "ME");
    assert.equal(sheet.getCell("H2").value, "Now");
    assert.equal(sheet.getCell("I2").value, "Result");
    assert.equal(sheet.getCell("J1").value, "EFL");
    assert.equal(sheet.getCell("L1").value, "TRP");
    assert.equal(sheet.getCell("H1").fill.fgColor.argb, "FFBDD7EE");
    assert.equal(sheet.getCell("J1").fill.fgColor.argb, "FFED7D31");
    assert.equal(sheet.getCell("L1").fill.fgColor.argb, "FF70AD47");
    assert.equal(sheet.getCell("A3").value, 1);
    assert.equal(sheet.getCell("G3").value, "080-000-0001");
    assert.equal(sheet.getCell("G3").numFmt, "@");
    assert.equal(sheet.getCell("J3").value, "F200");
    assert.equal(sheet.getCell("K3").value, "3-Year");
    assert.equal(sheet.views[0].state, "frozen");
    assert.equal(sheet.views[0].ySplit, 2);
});
