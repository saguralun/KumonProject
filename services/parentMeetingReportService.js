import pool from "../config/db.js";
import { httpError } from "./httpError.js";
import { displayWorksheetNo, periodLevelCte } from "./reportService.js";
import { computeGradeSyncStatus } from "./worksheetService.js";

const TABLE_SCHEMA = "kumon";
const MAIN_MAX_WORKSHEET_NO = 200;
export const PARENT_MEETING_SUBJECTS = ["ME", "EFL", "TRP"];

const RESULT_LABELS = {
    KSIS: "KIS",
    "6M": "6-M",
    "2Y": "2-Year",
    "3Y": "3-Year",
    "5Y": "5-Year",
    "7Y": "7-Year"
};

function parseDateParts(value) {
    if (!value) {
        return null;
    }

    let year;
    let month;
    let day;

    if (value instanceof Date) {
        year = value.getFullYear();
        month = value.getMonth() + 1;
        day = value.getDate();
    } else {
        const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!match) {
            return null;
        }
        year = Number(match[1]);
        month = Number(match[2]);
        day = Number(match[3]);
    }

    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
        return null;
    }

    return { year, month, day };
}

export function monthEndDate(month, year) {
    return new Date(year, month, 0);
}

export function formatStudyDuration(startDate, cutoffDate) {
    const start = parseDateParts(startDate);
    const cutoff = parseDateParts(cutoffDate);

    if (!start || !cutoff) {
        return "";
    }

    let totalMonths = (cutoff.year - start.year) * 12 + (cutoff.month - start.month);
    if (cutoff.day < start.day) {
        totalMonths -= 1;
    }

    totalMonths = Math.max(0, totalMonths);
    const years = Math.floor(totalMonths / 12);
    const months = totalMonths % 12;

    if (years === 0) {
        return `${months}M`;
    }

    if (months === 0) {
        return `${years}Y`;
    }

    return `${years}Y ${months}M`;
}

export function formatThaiPhone(mobile) {
    const trimmed = String(mobile ?? "").trim();
    if (!trimmed) {
        return "";
    }

    const digits = trimmed.replace(/\D/g, "");
    if (digits.length === 10) {
        return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
    }

    return trimmed;
}

export function formatParentMeetingResult({ subjectCode, schoolGradeClass, levelCode, displayNo, cutoffDate }) {
    if (!levelCode || displayNo === null || displayNo === undefined) {
        return "-";
    }

    const progressPercent = Math.max(0, Math.min(100, Math.round((Number(displayNo) / MAIN_MAX_WORKSHEET_NO) * 100)));
    const status = computeGradeSyncStatus({
        subjectCode,
        schoolGradeClass,
        currentLevelCode: levelCode,
        progressPercent,
        today: cutoffDate
    });

    if (!status) {
        return "-";
    }

    return RESULT_LABELS[status.code] || "-";
}

function validatePeriod(month, year) {
    const normalizedMonth = Number(month);
    const normalizedYear = Number(year);

    if (!Number.isInteger(normalizedMonth) || normalizedMonth < 1 || normalizedMonth > 12) {
        throw httpError(400, "เดือนไม่ถูกต้อง");
    }

    if (!Number.isInteger(normalizedYear) || normalizedYear < 2000 || normalizedYear > 2600) {
        throw httpError(400, "ปีไม่ถูกต้อง");
    }

    return { month: normalizedMonth, year: normalizedYear };
}

export async function getLatestBillingPeriod() {
    const result = await pool.query(`
        SELECT b.billing_year, b.billing_month
        FROM ${TABLE_SCHEMA}.billing b
        JOIN ${TABLE_SCHEMA}.billing_detail bd ON bd.billing_id = b.billing_id
        WHERE b.billing_month BETWEEN 1 AND 12
          AND b.billing_year BETWEEN 2000 AND 2600
        ORDER BY b.billing_year DESC, b.billing_month DESC
        LIMIT 1
    `);

    const row = result.rows[0];
    if (!row) {
        return null;
    }

    return {
        month: Number(row.billing_month),
        year: Number(row.billing_year)
    };
}

async function loadBilledActiveEnrollments(month, year) {
    const result = await pool.query(`
        WITH billed_enrollments AS (
            SELECT DISTINCT bd.enrollment_id
            FROM ${TABLE_SCHEMA}.billing_detail bd
            JOIN ${TABLE_SCHEMA}.billing b ON b.billing_id = bd.billing_id
            WHERE b.billing_month = $1 AND b.billing_year = $2
        ),
        es_latest AS (
            SELECT DISTINCT ON (es.enrollment_id) es.enrollment_id, sm.status_code
            FROM ${TABLE_SCHEMA}.enrollment_status es
            JOIN ${TABLE_SCHEMA}.status_master sm ON sm.status_id = es.status_id
            WHERE es.status_month = $1 AND es.status_year = $2
              AND es.enrollment_id IN (SELECT enrollment_id FROM billed_enrollments)
            ORDER BY es.enrollment_id, es.enrollment_status_id DESC
        ),
        bd_latest AS (
            SELECT DISTINCT ON (bd.enrollment_id) bd.enrollment_id, sm.status_code
            FROM ${TABLE_SCHEMA}.billing_detail bd
            JOIN ${TABLE_SCHEMA}.billing b ON b.billing_id = bd.billing_id
            LEFT JOIN ${TABLE_SCHEMA}.status_master sm ON sm.status_id = bd.status_group1_id
            WHERE b.billing_month = $1 AND b.billing_year = $2
              AND bd.enrollment_id IN (SELECT enrollment_id FROM billed_enrollments)
            ORDER BY bd.enrollment_id, bd.billing_detail_id DESC
        )
        SELECT
            e.enrollment_id,
            e.student_id,
            s.first_name,
            s.last_name,
            s.nickname,
            s.school_grade_id,
            sgm.school_class AS school_grade_class,
            s.mobile,
            sub.subject_code,
            (
                SELECT MIN(e_all.en_start_date)
                FROM ${TABLE_SCHEMA}.enrollment e_all
                WHERE e_all.student_id = e.student_id
            ) AS earliest_start_date,
            lm_cur.level_code AS current_level_code,
            lm_cur.level_type AS current_level_type,
            lm_start.level_code AS start_level_code,
            wm_start.worksheet_no AS start_worksheet_no,
            COALESCE(es.status_code, bl.status_code, cur_st.status_code, '') AS effective_status_code
        FROM billed_enrollments be
        JOIN ${TABLE_SCHEMA}.enrollment e ON e.enrollment_id = be.enrollment_id
        JOIN ${TABLE_SCHEMA}.student s ON s.student_id = e.student_id
        JOIN ${TABLE_SCHEMA}.subject_master sub ON sub.subject_id = e.subject_id
        LEFT JOIN ${TABLE_SCHEMA}.school_grade_master sgm ON sgm.school_grade_id = s.school_grade_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master lm_cur ON lm_cur.level_master_id = e.current_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.worksheet_master wm_start ON wm_start.worksheet_master_id = e.starting_worksheet_master_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master lm_start ON lm_start.level_master_id = wm_start.level_master_id
        LEFT JOIN es_latest es ON es.enrollment_id = e.enrollment_id
        LEFT JOIN bd_latest bl ON bl.enrollment_id = e.enrollment_id
        LEFT JOIN ${TABLE_SCHEMA}.status_master cur_st ON cur_st.status_id = e.current_status_group1_id
        WHERE sub.subject_code = ANY($3::text[])
          AND COALESCE(es.status_code, bl.status_code, cur_st.status_code, '') <> 'A'
    `, [month, year, PARENT_MEETING_SUBJECTS]);

    return result.rows;
}

async function loadPeriodWorksheets(enrollmentIds, month, year) {
    if (!enrollmentIds.length) {
        return new Map();
    }

    const result = await pool.query(`
        WITH ${periodLevelCte("current", "$2", "$3")}
        SELECT enrollment_id, level_code, actual_worksheet_no
        FROM current
    `, [enrollmentIds, month, year]);

    return new Map(result.rows.map((row) => [Number(row.enrollment_id), row]));
}

async function loadFallbackCurrentWorksheets(enrollmentIds, month, year) {
    if (!enrollmentIds.length) {
        return new Map();
    }

    const result = await pool.query(`
        WITH latest_period AS (
            SELECT DISTINCT ON (wu.enrollment_id)
                wu.enrollment_id,
                wu.worksheet_year,
                wu.worksheet_month
            FROM ${TABLE_SCHEMA}.worksheet_used wu
            JOIN ${TABLE_SCHEMA}.worksheet_master wm ON wm.worksheet_master_id = wu.worksheet_master_id
            JOIN ${TABLE_SCHEMA}.level_master lm ON lm.level_master_id = wm.level_master_id
            WHERE lm.level_type = 1
              AND wu.enrollment_id = ANY($1::int[])
              AND (wu.worksheet_year < $3 OR (wu.worksheet_year = $3 AND wu.worksheet_month <= $2))
            ORDER BY wu.enrollment_id, wu.worksheet_year DESC, wu.worksheet_month DESC
        ),
        fallback_cpws AS (
            SELECT enrollment_id, level_code, MAX(actual_worksheet_no) AS actual_worksheet_no
            FROM (
                SELECT
                    wu.enrollment_id,
                    lm.level_code,
                    wm.worksheet_no AS actual_worksheet_no,
                    FIRST_VALUE(lm.level_code) OVER (
                        PARTITION BY wu.enrollment_id
                        ORDER BY wu.worksheet_used_id DESC
                    ) AS current_level_code
                FROM ${TABLE_SCHEMA}.worksheet_used wu
                JOIN latest_period lp
                  ON lp.enrollment_id = wu.enrollment_id
                 AND lp.worksheet_year = wu.worksheet_year
                 AND lp.worksheet_month = wu.worksheet_month
                JOIN ${TABLE_SCHEMA}.worksheet_master wm ON wm.worksheet_master_id = wu.worksheet_master_id
                JOIN ${TABLE_SCHEMA}.level_master lm ON lm.level_master_id = wm.level_master_id
                WHERE lm.level_type = 1
                  AND wu.cpws = TRUE
            ) t
            WHERE level_code = current_level_code
            GROUP BY enrollment_id, level_code
        ),
        fallback_any AS (
            SELECT enrollment_id, level_code, MAX(actual_worksheet_no) AS actual_worksheet_no
            FROM (
                SELECT
                    wu.enrollment_id,
                    lm.level_code,
                    wm.worksheet_no AS actual_worksheet_no,
                    FIRST_VALUE(lm.level_code) OVER (
                        PARTITION BY wu.enrollment_id
                        ORDER BY wu.worksheet_used_id DESC
                    ) AS current_level_code
                FROM ${TABLE_SCHEMA}.worksheet_used wu
                JOIN latest_period lp
                  ON lp.enrollment_id = wu.enrollment_id
                 AND lp.worksheet_year = wu.worksheet_year
                 AND lp.worksheet_month = wu.worksheet_month
                JOIN ${TABLE_SCHEMA}.worksheet_master wm ON wm.worksheet_master_id = wu.worksheet_master_id
                JOIN ${TABLE_SCHEMA}.level_master lm ON lm.level_master_id = wm.level_master_id
                WHERE lm.level_type = 1
            ) t
            WHERE level_code = current_level_code
            GROUP BY enrollment_id, level_code
        )
        SELECT
            a.enrollment_id,
            COALESCE(c.level_code, a.level_code) AS level_code,
            COALESCE(c.actual_worksheet_no, a.actual_worksheet_no) AS actual_worksheet_no
        FROM fallback_any a
        LEFT JOIN fallback_cpws c ON c.enrollment_id = a.enrollment_id
    `, [enrollmentIds, month, year]);

    return new Map(result.rows.map((row) => [Number(row.enrollment_id), row]));
}

function resolveEnrollmentPacket(enrollment, periodWsByEnrollmentId, fallbackWsByEnrollmentId) {
    const enrollmentId = Number(enrollment.enrollment_id);
    const snapshot = periodWsByEnrollmentId.get(enrollmentId) || fallbackWsByEnrollmentId.get(enrollmentId);

    if (snapshot?.level_code) {
        return {
            levelCode: String(snapshot.level_code).trim(),
            displayNo: displayWorksheetNo(snapshot.actual_worksheet_no)
        };
    }

    if (Number(enrollment.current_level_type) === 1 && enrollment.current_level_code) {
        const currentLevelCode = String(enrollment.current_level_code).trim();
        const startLevelCode = enrollment.start_level_code ? String(enrollment.start_level_code).trim() : "";
        const displayNo = startLevelCode === currentLevelCode
            ? displayWorksheetNo(enrollment.start_worksheet_no)
            : null;

        return { levelCode: currentLevelCode, displayNo };
    }

    return { levelCode: "", displayNo: null };
}

function compareStudents(a, b) {
    const nickA = a.nickname || "";
    const nickB = b.nickname || "";
    const byNickname = nickA.localeCompare(nickB, "th");
    if (byNickname !== 0) {
        return byNickname;
    }

    const gradeA = a.schoolGradeId ?? Number.MAX_SAFE_INTEGER;
    const gradeB = b.schoolGradeId ?? Number.MAX_SAFE_INTEGER;
    if (gradeA !== gradeB) {
        return gradeA - gradeB;
    }

    const byFirstName = (a.firstName || "").localeCompare(b.firstName || "", "th");
    if (byFirstName !== 0) {
        return byFirstName;
    }

    const byLastName = (a.lastName || "").localeCompare(b.lastName || "", "th");
    if (byLastName !== 0) {
        return byLastName;
    }

    return Number(a.studentId) - Number(b.studentId);
}

export async function buildParentMeetingReport({ month, year } = {}) {
    const periodMissing = (month === undefined || month === null || month === "")
        && (year === undefined || year === null || year === "");
    const period = periodMissing ? await getLatestBillingPeriod() : validatePeriod(month, year);

    if (!period) {
        return { month: null, year: null, cutoffDate: null, rows: [] };
    }

    const cutoffDate = monthEndDate(period.month, period.year);
    const enrollments = await loadBilledActiveEnrollments(period.month, period.year);
    const enrollmentIds = enrollments.map((row) => Number(row.enrollment_id));

    const periodWsByEnrollmentId = await loadPeriodWorksheets(enrollmentIds, period.month, period.year);
    const missingWsEnrollmentIds = enrollmentIds.filter((id) => !periodWsByEnrollmentId.has(id));
    const fallbackWsByEnrollmentId = missingWsEnrollmentIds.length
        ? await loadFallbackCurrentWorksheets(missingWsEnrollmentIds, period.month, period.year)
        : new Map();

    const studentsById = new Map();

    for (const enrollment of enrollments) {
        const studentId = Number(enrollment.student_id);
        if (!studentsById.has(studentId)) {
            studentsById.set(studentId, {
                studentId,
                firstName: String(enrollment.first_name ?? "").trim(),
                lastName: String(enrollment.last_name ?? "").trim(),
                nickname: String(enrollment.nickname ?? "").trim(),
                schoolGradeId: enrollment.school_grade_id === null || enrollment.school_grade_id === undefined
                    ? null
                    : Number(enrollment.school_grade_id),
                grade: String(enrollment.school_grade_class ?? "").trim(),
                study: formatStudyDuration(enrollment.earliest_start_date, cutoffDate),
                phone: formatThaiPhone(enrollment.mobile),
                subjects: {
                    ME: { now: "-", result: "-" },
                    EFL: { now: "-", result: "-" },
                    TRP: { now: "-", result: "-" }
                }
            });
        }

        const student = studentsById.get(studentId);
        const subjectCode = enrollment.subject_code;
        if (!PARENT_MEETING_SUBJECTS.includes(subjectCode)) {
            continue;
        }

        const { levelCode, displayNo } = resolveEnrollmentPacket(
            enrollment,
            periodWsByEnrollmentId,
            fallbackWsByEnrollmentId
        );

        const nowLabel = levelCode
            ? `${levelCode}${displayNo ?? ""}`
            : "-";
        const resultLabel = formatParentMeetingResult({
            subjectCode,
            schoolGradeClass: student.grade,
            levelCode,
            displayNo,
            cutoffDate
        });

        student.subjects[subjectCode] = {
            now: nowLabel,
            result: resultLabel
        };
    }

    const rows = [...studentsById.values()]
        .sort(compareStudents)
        .map((student, index) => ({
            no: index + 1,
            firstName: student.firstName,
            lastName: student.lastName,
            nickname: student.nickname,
            grade: student.grade,
            study: student.study,
            phone: student.phone,
            meNow: student.subjects.ME.now,
            meResult: student.subjects.ME.result,
            eflNow: student.subjects.EFL.now,
            eflResult: student.subjects.EFL.result,
            trpNow: student.subjects.TRP.now,
            trpResult: student.subjects.TRP.result
        }));

    return {
        month: period.month,
        year: period.year,
        cutoffDate,
        rows
    };
}
