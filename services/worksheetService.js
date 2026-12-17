import { normalizeDate, assertIsoDate } from "./dateHelpers.js";
import pool from "../config/db.js";
import { httpError } from "./httpError.js";
import { formatStudentName, isCompleterLevel } from "./enrollmentHelpers.js";
import { appendWorksheetAdjustment, prepareWorksheetAdjustmentLog } from './worksheetAdjustmentLog.js';

export { normalizeDate, assertIsoDate } from "./dateHelpers.js";

const TABLE_SCHEMA = "kumon";
const ACTIVE_STATUS_CODES = ["N", "EO", "IT", "R", "C"];
const FREE_COMPLETION_LEVEL_CODES = ["6A", "5A"];
const DEFAULT_HISTORY_LIMIT = 30;
const MAX_HISTORY_LIMIT = 100;

// School-grade ↔ Kumon-level pace table, confirmed with the center owner.
// Each entry is one school year; `levels` lists the level(s) that make up
// that year in curriculum order (earliest first). A grade with N levels
// splits its year into N equal slices (e.g. ม.4 covers J then K, 6 months
// each) — this mirrors how TRP already splits one letter into two DB rows
// (e.g. "AI"/"AII") to cover one year.
export const GRADE_LEVEL_GROUPS_BY_SUBJECT = new Map([
    ["ME", [
        { schoolClass: "เตรียมอ.", levels: ["6A", "5A"] },
        { schoolClass: "อ.1", levels: ["4A"] },
        { schoolClass: "อ.2", levels: ["3A"] },
        { schoolClass: "อ.3", levels: ["2A"] },
        { schoolClass: "ป.1", levels: ["A"] },
        { schoolClass: "ป.2", levels: ["B"] },
        { schoolClass: "ป.3", levels: ["C"] },
        { schoolClass: "ป.4", levels: ["D"] },
        { schoolClass: "ป.5", levels: ["E"] },
        { schoolClass: "ป.6", levels: ["F"] },
        { schoolClass: "ม.1", levels: ["G"] },
        { schoolClass: "ม.2", levels: ["H"] },
        { schoolClass: "ม.3", levels: ["I"] },
        { schoolClass: "ม.4", levels: ["J", "K"] },
        { schoolClass: "ม.5", levels: ["L", "M"] },
        { schoolClass: "ม.6", levels: ["N", "O"] }
    ]],
    ["EFL", [
        { schoolClass: "เตรียมอ.", levels: ["7A", "6A", "5A"] },
        { schoolClass: "อ.1", levels: ["4A"] },
        { schoolClass: "อ.2", levels: ["3A"] },
        { schoolClass: "อ.3", levels: ["2A"] },
        { schoolClass: "ป.1", levels: ["A"] },
        { schoolClass: "ป.2", levels: ["B"] },
        { schoolClass: "ป.3", levels: ["C"] },
        { schoolClass: "ป.4", levels: ["D"] },
        { schoolClass: "ป.5", levels: ["E"] },
        { schoolClass: "ป.6", levels: ["F"] },
        { schoolClass: "ม.1", levels: ["G"] },
        { schoolClass: "ม.2", levels: ["H"] },
        { schoolClass: "ม.3", levels: ["I"] },
        { schoolClass: "ม.4", levels: ["J", "K"] },
        { schoolClass: "ม.5", levels: ["L", "M"] },
        { schoolClass: "ม.6", levels: ["N", "O"] }
    ]],
    ["TRP", [
        { schoolClass: "เตรียมอ.", levels: ["7A", "6A", "5A"] },
        { schoolClass: "อ.1", levels: ["4A"] },
        { schoolClass: "อ.2", levels: ["3A"] },
        { schoolClass: "อ.3", levels: ["2A"] },
        { schoolClass: "ป.1", levels: ["AI", "AII"] },
        { schoolClass: "ป.2", levels: ["BI", "BII"] },
        { schoolClass: "ป.3", levels: ["CI", "CII"] },
        { schoolClass: "ป.4", levels: ["DI", "DII"] },
        { schoolClass: "ป.5", levels: ["EI", "EII"] },
        { schoolClass: "ป.6", levels: ["FI", "FII"] },
        { schoolClass: "ม.1", levels: ["GI", "GII"] },
        { schoolClass: "ม.2", levels: ["HI", "HII"] },
        { schoolClass: "ม.3", levels: ["II", "III"] }
        // TRP has no level left past "III" — ม.4-ม.6 have nothing to
        // compare against, so grade-sync status is simply not shown there.
    ]]
]);

// Thresholds are "at least this many months ahead" — the highest one the
// gap clears wins. A negative gap (behind grade level) intentionally
// returns null: the center only wants this badge to celebrate being on
// pace or ahead, never to flag a child as behind.
export const GRADE_SYNC_THRESHOLDS = [
    { minMonths: 84, code: "7Y" },
    { minMonths: 60, code: "5Y" },
    { minMonths: 36, code: "3Y" },
    { minMonths: 24, code: "2Y" },
    { minMonths: 6, code: "6M" },
    { minMonths: -Infinity, code: "KSIS" }
];

export function schoolYearFraction(today) {
    const year = today.getFullYear();
    const may1ThisCycle = today.getMonth() >= 4 // getMonth() 0-based, 4 = May
        ? new Date(year, 4, 1)
        : new Date(year - 1, 4, 1);
    const may1NextCycle = new Date(may1ThisCycle.getFullYear() + 1, 4, 1);
    const totalDays = (may1NextCycle - may1ThisCycle) / 86400000;
    const elapsedDays = (today - may1ThisCycle) / 86400000;

    return Math.max(0, Math.min(1, elapsedDays / totalDays));
}

export function computeGradeSyncStatus({
    subjectCode,
    schoolGradeClass,
    currentLevelCode,
    progressPercent,
    today = new Date()
}) {
    const groups = GRADE_LEVEL_GROUPS_BY_SUBJECT.get(subjectCode);

    if (!groups || !schoolGradeClass || !currentLevelCode) {
        return null;
    }

    const expectedGroupIndex = groups.findIndex((group) => group.schoolClass === schoolGradeClass);

    if (expectedGroupIndex === -1) {
        return null;
    }

    const actualGroupIndex = groups.findIndex((group) => group.levels.includes(currentLevelCode));

    if (actualGroupIndex === -1) {
        return null;
    }

    const actualGroup = groups[actualGroupIndex];
    const withinGroupIndex = actualGroup.levels.indexOf(currentLevelCode);
    const sliceMonths = 12 / actualGroup.levels.length;
    const percent = Math.max(0, Math.min(100, Number(progressPercent) || 0));

    const expectedMonths = (expectedGroupIndex * 12) + (schoolYearFraction(today) * 12);
    const actualMonths = (actualGroupIndex * 12)
        + (withinGroupIndex * sliceMonths)
        + ((percent / 100) * sliceMonths);
    const gapMonths = actualMonths - expectedMonths;

    if (gapMonths < 0) {
        return null;
    }

    const tier = GRADE_SYNC_THRESHOLDS.find((entry) => gapMonths >= entry.minMonths);

    return {
        code: tier.code,
        gapMonths: Math.round(gapMonths)
    };
}

export const WORKSHEET_PATTERNS = [
    {
        code: "daily20",
        label: "วันละ 20 แผ่น",
        shortLabel: "20/วัน",
        manualCount: 2,
        dayOffsets: [0, 0],
        suffixes: null
    },
    {
        code: "daily10",
        label: "วันละ 10 แผ่น",
        shortLabel: "10/วัน",
        manualCount: 1,
        dayOffsets: [0],
        suffixes: [1]
    },
    {
        code: "twoDays10",
        label: "2 วัน 10 แผ่น",
        shortLabel: "2 วัน",
        manualCount: 1,
        dayOffsets: [0, 1],
        suffixes: [1, 6]
    },
    {
        code: "threeDays10",
        label: "3 วัน 10 แผ่น",
        shortLabel: "3 วัน",
        manualCount: 1,
        dayOffsets: [0, 1, 2],
        suffixes: [1, 5, 8]
    },
    {
        code: "fourDays10",
        label: "4 วัน 10 แผ่น",
        shortLabel: "4 วัน",
        manualCount: 1,
        dayOffsets: [0, 1, 2, 3],
        suffixes: [1, 4, 7, 9]
    },
    {
        code: "fiveDays10",
        label: "5 วัน 10 แผ่น",
        shortLabel: "5 วัน",
        manualCount: 1,
        dayOffsets: [0, 1, 2, 3, 4],
        suffixes: [1, 3, 5, 7, 9]
    }
];

const DEFAULT_PATTERN_CODE = WORKSHEET_PATTERNS[1].code;
const PATTERNS_BY_CODE = new Map(
    WORKSHEET_PATTERNS.map((pattern) => [pattern.code, pattern])
);

function normalizeHistoryLimit(value) {
    const limit = Number(value);

    if (!Number.isInteger(limit) || limit < 1) {
        return DEFAULT_HISTORY_LIMIT;
    }

    return Math.min(limit, MAX_HISTORY_LIMIT);
}

function normalizeSubjectCode(value) {
    const subjectCode = String(value || "ALL").trim().toUpperCase();

    if (["ALL", "ME", "EFL", "TRP"].includes(subjectCode)) {
        return subjectCode;
    }

    return "ALL";
}

function normalizeSearchMode(value) {
    const mode = String(value || 'all').toLowerCase();
    return ['id', 'name'].includes(mode) ? mode : 'all';
}

function addDays(dateText, days) {
    const [year, month, day] = dateText.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    date.setDate(date.getDate() + days);
    const nextYear = date.getFullYear();
    const nextMonth = String(date.getMonth() + 1).padStart(2, "0");
    const nextDay = String(date.getDate()).padStart(2, "0");

    return `${nextYear}-${nextMonth}-${nextDay}`;
}

function dateParts(dateText) {
    const [year, month] = dateText.split("-").map(Number);

    return {
        month,
        year
    };
}

function monthsDaysBetween(startDateText, endDateText) {
    if (!startDateText || !endDateText) {
        return {
            months: 0,
            days: 0,
            label: ""
        };
    }

    const [startYear, startMonth, startDay] = startDateText.split("-").map(Number);
    const [endYear, endMonth, endDay] = endDateText.split("-").map(Number);
    let months = ((endYear - startYear) * 12) + (endMonth - startMonth);
    let anchor = new Date(startYear, startMonth - 1 + months, startDay);
    const endDate = new Date(endYear, endMonth - 1, endDay);

    if (anchor > endDate) {
        months -= 1;
        anchor = new Date(startYear, startMonth - 1 + months, startDay);
    }

    const days = Math.max(0, Math.round((endDate - anchor) / 86400000));
    const parts = [];

    if (months) {
        parts.push(`${months} ${months === 1 ? "month" : "months"}`);
    }

    if (days || !parts.length) {
        parts.push(`${days} ${days === 1 ? "day" : "days"}`);
    }

    return {
        months,
        days,
        label: parts.join(" ")
    };
}

// Which Kumon billing month/year a date falls into — the day>20 rolls to
// next month rule used across the app. Shared by worksheet month summaries
// (below) and receipt building (services/paymentService.js), which is why
// this stays here rather than moving to paymentService.js with the rest of
// the billing logic.
function kumonMonthYearFromDate(dateText) {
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

export function normalizeBillingPeriod({
    billingDate,
    billingMonth,
    billingYear
}) {
    const dateText = assertIsoDate(billingDate || normalizeDate(new Date()), "Billing date");
    const parsedMonth = Number(billingMonth);
    const parsedYear = Number(billingYear);

    if (Number.isInteger(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12) {
        if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2600) {
            throw httpError(400, "ปีค่าเรียนไม่ถูกต้อง");
        }

        return {
            billingDate: dateText,
            billingMonth: parsedMonth,
            billingYear: parsedYear
        };
    }

    return {
        billingDate: dateText,
        ...kumonMonthYearFromDate(dateText)
    };
}

function normalizeWorksheetNo(value) {
    if (value === null || value === undefined || value === "") {
        return null;
    }

    const numberValue = Number(value);

    if (!Number.isInteger(numberValue) || numberValue < 1) {
        return null;
    }

    return numberValue;
}

function worksheetBaseNo(startNo) {
    return Math.floor((startNo - 1) / 10) * 10;
}

function actualNoFromSuffix(startNo, suffix) {
    return worksheetBaseNo(startNo) + suffix;
}

function patternFromCode(code) {
    return PATTERNS_BY_CODE.get(code) || PATTERNS_BY_CODE.get(DEFAULT_PATTERN_CODE);
}

function mapEnrollment(row) {
    return {
        enrollmentId: row.enrollment_id,
        studentId: row.student_id,
        studentName: formatStudentName(row),
        firstName: row.first_name,
        lastName: row.last_name,
        nickname: row.nickname,
        subjectId: row.subject_id,
        subjectCode: row.subject_code,
        subjectName: row.subject_name,
        currentLevelMasterId: row.current_level_master_id,
        currentLevelCode: row.current_level_code,
        currentZunLevelMasterId: row.current_zun_level_master_id,
        currentZunLevelCode: row.current_zun_level_code,
        schoolGradeId: row.school_grade_id,
        schoolGradeClass: row.school_grade_class,
        startingWorksheetMasterId: row.starting_worksheet_master_id,
        startingWorksheetNo: row.starting_worksheet_no,
        isKumonConnect: row.is_kumon_connect === true,
        statusCode: row.status_code,
        statusName: row.status_name
    };
}

function mapHistoryRow(row) {
    return {
        worksheetUsedId: row.worksheet_used_id,
        enrollmentId: row.enrollment_id,
        worksheetMasterId: row.worksheet_master_id,
        levelMasterId: row.level_master_id,
        levelCode: row.level_code,
        levelType: row.level_type,
        worksheetType: Number(row.level_type) === 2 ? "ZUN" : "WS",
        packetWorksheetNo: row.packet_worksheet_no,
        actualWorksheetNo: row.actual_worksheet_no,
        worksheetLabel: `${row.level_code}${row.actual_worksheet_no}`,
        worksheetDate: normalizeDate(row.worksheet_date),
        worksheetMonth: row.worksheet_month,
        worksheetYear: row.worksheet_year,
        cpws: row.cpws,
        isStockProcessed: row.is_stock_processed,
        createdAt: row.created_at
    };
}

function mapAtAttempt(row) {
    if (!row) {
        return null;
    }

    return {
        atUsedId: row.at_used_id,
        enrollmentId: row.enrollment_id,
        atMasterId: row.at_master_id,
        levelMasterId: row.level_master_id,
        levelCode: row.level_code,
        nextLevelMasterId: row.next_level_master_id,
        nextLevelCode: row.next_level_code,
        atDate: normalizeDate(row.at_date),
        score: row.score,
        usedTime: row.used_time,
        atGroup: row.at_group,
        isPass: row.is_pass,
        maxScore: row.max_score,
        maxTime: row.max_time,
        createdAt: row.created_at
    };
}

export async function getEnrollmentRow(enrollmentId, { activeOnly = true, client = pool } = {}) {
    const activeSql = activeOnly
        ? "AND status.status_code = ANY($2::text[])"
        : "";
    const params = activeOnly
        ? [enrollmentId, ACTIVE_STATUS_CODES]
        : [enrollmentId];
    const result = await client.query(`
        SELECT
            e.enrollment_id,
            e.student_id,
            e.subject_id,
            e.current_level_master_id,
            e.current_zun_level_master_id,
            e.starting_worksheet_master_id,
            student.first_name,
            student.last_name,
            student.nickname,
            student.school_grade_id,
            prefix.prefix_name,
            grade.school_class AS school_grade_class,
            subject.subject_code,
            subject.subject_name,
            current_level.level_code AS current_level_code,
            current_zun.level_code AS current_zun_level_code,
            start_ws.worksheet_no AS starting_worksheet_no,
            COALESCE((to_jsonb(e)->>'is_kumon_connect')::boolean, FALSE) AS is_kumon_connect,
            status.status_code,
            status.status_name
        FROM ${TABLE_SCHEMA}.enrollment e
        JOIN ${TABLE_SCHEMA}.student student
            ON student.student_id = e.student_id
        LEFT JOIN ${TABLE_SCHEMA}.prefix_master prefix
            ON prefix.prefix_id = student.prefix_id
        LEFT JOIN ${TABLE_SCHEMA}.school_grade_master grade
            ON grade.school_grade_id = student.school_grade_id
        JOIN ${TABLE_SCHEMA}.subject_master subject
            ON subject.subject_id = e.subject_id
        JOIN ${TABLE_SCHEMA}.level_master current_level
            ON current_level.level_master_id = e.current_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master current_zun
            ON current_zun.level_master_id = e.current_zun_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.worksheet_master start_ws
            ON start_ws.worksheet_master_id = e.starting_worksheet_master_id
        JOIN ${TABLE_SCHEMA}.status_master status
            ON status.status_id = e.current_status_group1_id
        WHERE e.enrollment_id = $1
          ${activeSql}
    `, params);

    return result.rows[0] || null;
}

export async function searchEnrollments({
    query = "",
    mode = "all",
    subject = "ALL",
    limit = 20
}) {
    const trimmedQuery = String(query || "").trim().replace(/^#\s*(\d+)$/, '$1');
    const searchMode = normalizeSearchMode(mode);
    const subjectCode = normalizeSubjectCode(subject);
    const pageSize = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const params = [
        ACTIVE_STATUS_CODES
    ];
    const where = [
        "status.status_code = ANY($1::text[])"
    ];

    if (subjectCode !== "ALL") {
        params.push(subjectCode);
        where.push(`subject.subject_code = $${params.length}`);
    }

    params.push(`${trimmedQuery}%`);
    const idPrefixIndex = params.length;
    if (trimmedQuery) {
        const matches = [];
        if (searchMode !== 'name') matches.push(`e.enrollment_id::text LIKE $${idPrefixIndex}`);
        if (searchMode !== 'id') {
            params.push(`%${trimmedQuery}%`);
            matches.push(`(student.first_name ILIKE $${params.length}
                OR student.last_name ILIKE $${params.length}
                OR COALESCE(student.nickname, '') ILIKE $${params.length}
                OR CONCAT(student.first_name, ' ', student.last_name) ILIKE $${params.length})`);
        }
        where.push(`(${matches.join(' OR ')})`);
    }
    params.push(trimmedQuery);
    const exactIndex = params.length;
    params.push(searchMode !== 'name' && (!trimmedQuery || /^\d+$/.test(trimmedQuery)));
    const numericSortIndex = params.length;
    params.push(pageSize);
    const limitParamIndex = params.length;

    const result = await pool.query(`
        SELECT
            e.enrollment_id,
            e.student_id,
            e.subject_id,
            e.current_level_master_id,
            e.current_zun_level_master_id,
            e.starting_worksheet_master_id,
            student.first_name,
            student.last_name,
            student.nickname,
            subject.subject_code,
            subject.subject_name,
            current_level.level_code AS current_level_code,
            current_zun.level_code AS current_zun_level_code,
            start_ws.worksheet_no AS starting_worksheet_no,
            COALESCE((to_jsonb(e)->>'is_kumon_connect')::boolean, FALSE) AS is_kumon_connect,
            status.status_code,
            status.status_name
        FROM ${TABLE_SCHEMA}.enrollment e
        JOIN ${TABLE_SCHEMA}.student student
            ON student.student_id = e.student_id
        JOIN ${TABLE_SCHEMA}.subject_master subject
            ON subject.subject_id = e.subject_id
        JOIN ${TABLE_SCHEMA}.level_master current_level
            ON current_level.level_master_id = e.current_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master current_zun
            ON current_zun.level_master_id = e.current_zun_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.worksheet_master start_ws
            ON start_ws.worksheet_master_id = e.starting_worksheet_master_id
        JOIN ${TABLE_SCHEMA}.status_master status
            ON status.status_id = e.current_status_group1_id
        WHERE ${where.join("\n          AND ")}
        ORDER BY
            CASE WHEN $${numericSortIndex}::boolean AND e.enrollment_id::text = $${exactIndex} THEN 0
                WHEN $${numericSortIndex}::boolean AND e.enrollment_id::text LIKE $${idPrefixIndex} THEN 1 ELSE 2 END,
            CASE WHEN $${numericSortIndex}::boolean THEN e.enrollment_id END,
            student.first_name,
            student.last_name,
            subject.subject_id,
            e.enrollment_id
        LIMIT $${limitParamIndex}
    `, params);

    return result.rows.map(mapEnrollment);
}

const INCOMPLETE_WS_REGULAR_LIMIT = 50;
const INCOMPLETE_WS_KC_LIMIT = 10;

async function queryIncompleteWorksheetStudents({ isKumonConnect, limit, page, cutoffDate }) {
    const currentPage = Math.max(1, Number(page) || 1);
    const offset = (currentPage - 1) * limit;
    const result = await pool.query(`
        WITH latest_ws AS (
            -- Receive Date defines the latest WS; same-date rows use ID.
            SELECT DISTINCT ON (wu.enrollment_id)
                wu.enrollment_id,
                wu.worksheet_date,
                wu.actual_worksheet_no,
                wm.worksheet_no AS packet_worksheet_no,
                level.level_code
            FROM ${TABLE_SCHEMA}.worksheet_used wu
            JOIN ${TABLE_SCHEMA}.worksheet_master wm
                ON wm.worksheet_master_id = wu.worksheet_master_id
            JOIN ${TABLE_SCHEMA}.level_master level
                ON level.level_master_id = wm.level_master_id
            WHERE level.level_type = 1
            ORDER BY wu.enrollment_id, wu.worksheet_date DESC, wu.worksheet_used_id DESC
        )
        SELECT
            e.enrollment_id,
            COUNT(*) OVER()::int AS total_rows,
            e.student_id,
            student.first_name,
            student.last_name,
            student.nickname,
            subject.subject_code,
            COALESCE((to_jsonb(e)->>'is_kumon_connect')::boolean, FALSE) AS is_kumon_connect,
            current_level.level_code AS current_level_code,
            latest_ws.worksheet_date AS latest_worksheet_date,
            latest_ws.level_code AS latest_level_code,
            latest_ws.actual_worksheet_no AS latest_actual_worksheet_no,
            latest_ws.packet_worksheet_no AS latest_packet_worksheet_no
        FROM ${TABLE_SCHEMA}.enrollment e
        JOIN ${TABLE_SCHEMA}.student student
            ON student.student_id = e.student_id
        JOIN ${TABLE_SCHEMA}.subject_master subject
            ON subject.subject_id = e.subject_id
        JOIN ${TABLE_SCHEMA}.level_master current_level
            ON current_level.level_master_id = e.current_level_master_id
        JOIN ${TABLE_SCHEMA}.status_master status
            ON status.status_id = e.current_status_group1_id
        LEFT JOIN latest_ws
            ON latest_ws.enrollment_id = e.enrollment_id
        WHERE status.status_code = ANY($1::text[])
          AND COALESCE((to_jsonb(e)->>'is_kumon_connect')::boolean, FALSE) = $2
          AND (
              latest_ws.worksheet_date IS NULL
              OR latest_ws.worksheet_date < $3::date
          )
        ORDER BY
            latest_ws.worksheet_date NULLS FIRST,
            student.first_name,
            student.last_name,
            subject.subject_id
        LIMIT $4 OFFSET $5
    `, [ACTIVE_STATUS_CODES, isKumonConnect, cutoffDate, limit, offset]);
    const totalRows = Number(result.rows[0]?.total_rows || 0);

    return {
        totalRows,
        page: currentPage,
        pageSize: limit,
        totalPages: Math.max(1, Math.ceil(totalRows / limit)),
        rows: result.rows.map((row) => ({
            enrollmentId: row.enrollment_id,
            studentId: row.student_id,
            studentName: formatStudentName(row),
            subjectCode: row.subject_code,
            currentLevelCode: row.current_level_code,
            isKumonConnect: row.is_kumon_connect === true,
            latestWorksheetDate: normalizeDate(row.latest_worksheet_date),
            latestWorksheetLabel: row.latest_level_code && row.latest_actual_worksheet_no
                ? `${row.latest_level_code}${row.latest_actual_worksheet_no}`
                : "",
            latestPacketWorksheetNo: row.latest_packet_worksheet_no || null
        }))
    };
}

export async function getIncompleteWorksheetStudents({ regularPage = 1, kcPage = 1 } = {}) {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth() + 1;
    const cutoffDate = `${year}-${String(month).padStart(2, "0")}-21`;

    const [regular, kc] = await Promise.all([
        queryIncompleteWorksheetStudents({
            isKumonConnect: false,
            limit: INCOMPLETE_WS_REGULAR_LIMIT,
            page: regularPage,
            cutoffDate
        }),
        queryIncompleteWorksheetStudents({
            isKumonConnect: true,
            limit: INCOMPLETE_WS_KC_LIMIT,
            page: kcPage,
            cutoffDate
        })
    ]);

    return {
        cutoffDate,
        regular,
        kc
    };
}

async function getActiveStudentEnrollments(studentId) {
    const result = await pool.query(`
        SELECT
            e.enrollment_id,
            e.student_id,
            e.subject_id,
            e.current_level_master_id,
            e.current_zun_level_master_id,
            e.starting_worksheet_master_id,
            student.first_name,
            student.last_name,
            student.nickname,
            subject.subject_code,
            subject.subject_name,
            current_level.level_code AS current_level_code,
            current_zun.level_code AS current_zun_level_code,
            start_ws.worksheet_no AS starting_worksheet_no,
            COALESCE((to_jsonb(e)->>'is_kumon_connect')::boolean, FALSE) AS is_kumon_connect,
            status.status_code,
            status.status_name
        FROM ${TABLE_SCHEMA}.enrollment e
        JOIN ${TABLE_SCHEMA}.student student
            ON student.student_id = e.student_id
        JOIN ${TABLE_SCHEMA}.subject_master subject
            ON subject.subject_id = e.subject_id
        JOIN ${TABLE_SCHEMA}.level_master current_level
            ON current_level.level_master_id = e.current_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master current_zun
            ON current_zun.level_master_id = e.current_zun_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.worksheet_master start_ws
            ON start_ws.worksheet_master_id = e.starting_worksheet_master_id
        JOIN ${TABLE_SCHEMA}.status_master status
            ON status.status_id = e.current_status_group1_id
        WHERE e.student_id = $1
          AND status.status_code = ANY($2::text[])
        ORDER BY subject.subject_id
    `, [studentId, ACTIVE_STATUS_CODES]);

    return result.rows.map(mapEnrollment);
}

async function getWorksheetOptions(levelMasterId) {
    if (!levelMasterId) {
        return [];
    }

    const result = await pool.query(`
        SELECT
            worksheet_master_id,
            level_master_id,
            worksheet_no,
            next_worksheet_master_id
        FROM ${TABLE_SCHEMA}.worksheet_master
        WHERE level_master_id = $1
        ORDER BY worksheet_no
    `, [levelMasterId]);

    return result.rows.map((row) => ({
        worksheetMasterId: row.worksheet_master_id,
        levelMasterId: row.level_master_id,
        worksheetNo: row.worksheet_no,
        nextWorksheetMasterId: row.next_worksheet_master_id
    }));
}

async function getDefaultReceiveDate(enrollmentId) {
    const result = await pool.query(`
        SELECT COALESCE(
            (
                SELECT worksheet_date + INTERVAL '1 day'
                FROM ${TABLE_SCHEMA}.worksheet_used
                WHERE enrollment_id = $1
                ORDER BY worksheet_date DESC, worksheet_used_id DESC
                LIMIT 1
            ),
            (
                SELECT en_start_date
                FROM ${TABLE_SCHEMA}.enrollment
                WHERE enrollment_id = $1
            ),
            CURRENT_DATE
        )::date AS default_receive_date
    `, [enrollmentId]);

    return normalizeDate(result.rows[0].default_receive_date);
}

async function getLatestWorksheetNoForLevel(enrollmentId, levelMasterId) {
    if (!levelMasterId) {
        return null;
    }

    const result = await pool.query(`
        SELECT wm.worksheet_no
        FROM ${TABLE_SCHEMA}.worksheet_used wu
        JOIN ${TABLE_SCHEMA}.worksheet_master wm
            ON wm.worksheet_master_id = wu.worksheet_master_id
        WHERE wu.enrollment_id = $1
          AND wm.level_master_id = $2
        ORDER BY wu.worksheet_date DESC, wu.worksheet_used_id DESC
        LIMIT 1
    `, [enrollmentId, levelMasterId]);

    return result.rows[0]?.worksheet_no || null;
}

async function getDefaultWorksheetNo({
    enrollment,
    levelMasterId,
    options
}) {
    const latestWorksheetNo = await getLatestWorksheetNoForLevel(
        enrollment.enrollmentId,
        levelMasterId
    );
    const optionNumbers = new Set(options.map((option) => option.worksheetNo));

    if (optionNumbers.has(latestWorksheetNo)) {
        return latestWorksheetNo;
    }

    if (
        Number(enrollment.currentLevelMasterId) === Number(levelMasterId)
        && options.some((option) => Number(option.worksheetMasterId) === Number(enrollment.startingWorksheetMasterId))
    ) {
        return enrollment.startingWorksheetNo;
    }

    return options[0]?.worksheetNo || null;
}

export async function getHistory(enrollmentId, limit = DEFAULT_HISTORY_LIMIT) {
    const pageSize = normalizeHistoryLimit(limit);
    const result = await pool.query(`
        SELECT
            wu.worksheet_used_id,
            wu.enrollment_id,
            wu.worksheet_master_id,
            wu.actual_worksheet_no,
            wu.worksheet_date,
            wu.worksheet_month,
            wu.worksheet_year,
            wu.cpws,
            wu.is_stock_processed,
            wu.created_at,
            wm.level_master_id,
            wm.worksheet_no AS packet_worksheet_no,
            lm.level_code,
            lm.level_type
        FROM ${TABLE_SCHEMA}.worksheet_used wu
        JOIN ${TABLE_SCHEMA}.worksheet_master wm
            ON wm.worksheet_master_id = wu.worksheet_master_id
        JOIN ${TABLE_SCHEMA}.level_master lm
            ON lm.level_master_id = wm.level_master_id
        WHERE wu.enrollment_id = $1
        ORDER BY wu.worksheet_used_id DESC
        LIMIT $2
    `, [enrollmentId, pageSize]);

    return result.rows.map(mapHistoryRow);
}

async function getWorksheetPacketSummaryForLevel({
    enrollment,
    levelMasterId,
    levelCode,
    maxWorksheetNo,
    client = pool
}) {
    if (!enrollment?.enrollmentId || !levelMasterId) {
        return {
            levelMasterId: levelMasterId || null,
            levelCode: levelCode || "-",
            maxWorksheetNo,
            rows: [],
            totalRecords: 0
        };
    }

    const result = await client.query(`
        WITH level_rows AS (
            SELECT
                wu.worksheet_date,
                wm.worksheet_no AS packet_worksheet_no
            FROM ${TABLE_SCHEMA}.worksheet_used wu
            JOIN ${TABLE_SCHEMA}.worksheet_master wm
                ON wm.worksheet_master_id = wu.worksheet_master_id
            WHERE wu.enrollment_id = $1
              AND wm.level_master_id = $2
              AND wu.cpws = TRUE
        ),
        bounds AS (
            SELECT MAX(worksheet_date) AS latest_worksheet_date
            FROM level_rows
        ),
        ranged AS (
            SELECT level_rows.*
            FROM level_rows
            CROSS JOIN bounds
            WHERE bounds.latest_worksheet_date IS NOT NULL
              AND level_rows.worksheet_date > bounds.latest_worksheet_date - INTERVAL '1 year'
              AND level_rows.worksheet_date <= bounds.latest_worksheet_date
        ),
        range_bounds AS (
            SELECT
                MIN(worksheet_date) AS first_worksheet_date,
                MAX(worksheet_date) AS latest_worksheet_date
            FROM ranged
        )
        SELECT
            ranged.packet_worksheet_no,
            COUNT(*)::int AS record_count,
            range_bounds.first_worksheet_date,
            range_bounds.latest_worksheet_date
        FROM ranged
        CROSS JOIN range_bounds
        GROUP BY
            ranged.packet_worksheet_no,
            range_bounds.first_worksheet_date,
            range_bounds.latest_worksheet_date
        ORDER BY ranged.packet_worksheet_no
    `, [
        enrollment.enrollmentId,
        levelMasterId
    ]);
    const firstWorksheetDate = normalizeDate(result.rows[0]?.first_worksheet_date);
    const latestWorksheetDate = normalizeDate(result.rows[0]?.latest_worksheet_date);
    const period = monthsDaysBetween(firstWorksheetDate, latestWorksheetDate);
    const rows = result.rows.map((row) => ({
        packetWorksheetNo: Number(row.packet_worksheet_no),
        count: Number(row.record_count)
    }));

    return {
        levelMasterId,
        levelCode: levelCode || "-",
        maxWorksheetNo,
        firstWorksheetDate,
        latestWorksheetDate,
        period,
        rows,
        totalRecords: rows.reduce((sum, row) => sum + row.count, 0)
    };
}

async function readOnConnection(client, readers) {
    if (client === pool) return Promise.all(readers.map((read) => read()));
    const results = [];
    for (const read of readers) results.push(await read());
    return results;
}

async function getWorksheetPacketSummary(enrollment, client = pool) {
    const [main, zun] = await readOnConnection(client, [
        () => getWorksheetPacketSummaryForLevel({
            enrollment,
            levelMasterId: enrollment.currentLevelMasterId,
            levelCode: enrollment.currentLevelCode,
            maxWorksheetNo: 200, client
        }),
        () => getWorksheetPacketSummaryForLevel({
            enrollment,
            levelMasterId: enrollment.currentZunLevelMasterId,
            levelCode: enrollment.currentZunLevelCode,
            maxWorksheetNo: 100, client
        })
    ]);

    return {
        active: "main",
        ...main,
        main,
        zun: enrollment.currentZunLevelMasterId ? zun : null
    };
}

export async function getWorksheetMonthSummary({
    enrollmentId,
    billingDate,
    billingMonth,
    billingYear
}) {
    const normalizedEnrollmentId = Number(enrollmentId);

    if (!Number.isInteger(normalizedEnrollmentId) || normalizedEnrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    const period = normalizeBillingPeriod({
        billingDate: billingDate || normalizeDate(new Date()),
        billingMonth,
        billingYear
    });
    const result = await pool.query(`
        SELECT
            COUNT(*)::int AS total_records,
            COUNT(DISTINCT worksheet_date)::int AS used_days,
            COUNT(*) FILTER (WHERE cpws = TRUE)::int AS cpws_records
        FROM ${TABLE_SCHEMA}.worksheet_used
        WHERE enrollment_id = $1
          AND EXTRACT(MONTH FROM (
                CASE
                    WHEN EXTRACT(DAY FROM worksheet_date) > 20
                    THEN worksheet_date + INTERVAL '1 month'
                    ELSE worksheet_date
                END
              ))::int = $2
          AND EXTRACT(YEAR FROM (
                CASE
                    WHEN EXTRACT(DAY FROM worksheet_date) > 20
                    THEN worksheet_date + INTERVAL '1 month'
                    ELSE worksheet_date
                END
              ))::int = $3
    `, [
        normalizedEnrollmentId,
        period.billingMonth,
        period.billingYear
    ]);
    const row = result.rows[0] || {};

    return {
        billingMonth: period.billingMonth,
        billingYear: period.billingYear,
        totalRecords: Number(row.total_records || 0),
        usedDays: Number(row.used_days || 0),
        cpwsRecords: Number(row.cpws_records || 0)
    };
}

async function getWorksheetProgressForLevel({
    enrollment,
    levelMasterId,
    levelCode,
    maxWorksheetNo,
    client = pool
}) {
    if (!enrollment?.enrollmentId || !levelMasterId) {
        return {
            levelCode: levelCode || "-",
            actualWorksheetNo: null,
            displayWorksheetNo: 0,
            maxWorksheetNo,
            percent: 0
        };
    }

    const result = await client.query(`
        -- Progress is the furthest recorded worksheet in this level, across
        -- all dates. Reviewing an earlier packet must not lower this value.
        SELECT MAX(wu.actual_worksheet_no)::int AS actual_worksheet_no
        FROM ${TABLE_SCHEMA}.worksheet_used wu
        JOIN ${TABLE_SCHEMA}.worksheet_master wm
            ON wm.worksheet_master_id = wu.worksheet_master_id
        WHERE wu.enrollment_id = $1
          AND wm.level_master_id = $2
          AND wu.cpws = TRUE
    `, [
        enrollment.enrollmentId,
        levelMasterId
    ]);
    const actualWorksheetNo = result.rows[0]?.actual_worksheet_no || null;
    const displayWorksheetNo = actualWorksheetNo
        ? Math.min(maxWorksheetNo, Number(actualWorksheetNo) + 9)
        : 0;

    return {
        levelCode: levelCode || "-",
        actualWorksheetNo,
        displayWorksheetNo,
        maxWorksheetNo,
        percent: Math.round((displayWorksheetNo / maxWorksheetNo) * 100)
    };
}

async function getWorksheetProgress(enrollment, client = pool) {
    const [main, zun] = await readOnConnection(client, [
        () => getWorksheetProgressForLevel({
            enrollment,
            levelMasterId: enrollment.currentLevelMasterId,
            levelCode: enrollment.currentLevelCode,
            maxWorksheetNo: 200, client
        }),
        () => getWorksheetProgressForLevel({
            enrollment,
            levelMasterId: enrollment.currentZunLevelMasterId,
            levelCode: enrollment.currentZunLevelCode,
            maxWorksheetNo: 100, client
        })
    ]);

    return {
        active: enrollment.currentZunLevelMasterId ? "main" : "main",
        main,
        zun: enrollment.currentZunLevelMasterId ? zun : null
    };
}

async function getLevelCompletionState(enrollment, client = pool) {
    const result = await client.query(`
        SELECT
            EXISTS (
                SELECT 1
                FROM ${TABLE_SCHEMA}.worksheet_used wu
                JOIN ${TABLE_SCHEMA}.worksheet_master wm
                    ON wm.worksheet_master_id = wu.worksheet_master_id
                WHERE wu.enrollment_id = $1
                  AND wm.level_master_id = $2
                  AND wm.worksheet_no = 191
                  AND (wu.cpws = TRUE OR $5::boolean)
            ) AS can_complete_ws_level,
            CASE
                WHEN $3::smallint IS NULL THEN FALSE
                ELSE EXISTS (
                    SELECT 1
                    FROM ${TABLE_SCHEMA}.worksheet_used wu
                    JOIN ${TABLE_SCHEMA}.worksheet_master wm
                        ON wm.worksheet_master_id = wu.worksheet_master_id
                    WHERE wu.enrollment_id = $1
                      AND wm.level_master_id = $3
                      AND wm.worksheet_no = 91
                      AND (wu.cpws = TRUE OR $5::boolean)
                )
            END AS can_complete_zun_level,
            at_master.at_master_id,
            at_master.max_score,
            at_master.max_time,
            current_level.level_code AS current_level_code,
            current_level.next_level_master_id,
            next_level.level_code AS next_level_code
        FROM ${TABLE_SCHEMA}.level_master current_level
        LEFT JOIN ${TABLE_SCHEMA}.level_master next_level
            ON next_level.level_master_id = current_level.next_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.at_master at_master
            ON at_master.subject_id = $4
           AND at_master.level_master_id = current_level.level_master_id
        WHERE current_level.level_master_id = $2
    `, [
        enrollment.enrollmentId,
        enrollment.currentLevelMasterId,
        enrollment.currentZunLevelMasterId,
        enrollment.subjectId,
        enrollment.isKumonConnect === true
    ]);
    const row = result.rows[0] || {};
    const atMasterId = row.at_master_id || null;
    let attemptCount = 0;
    let hasPassed = false;
    let latestAttempt = null;
    let zunCompletion = {
        canComplete: Boolean(row.can_complete_zun_level),
        currentZunLevelMasterId: enrollment.currentZunLevelMasterId,
        currentZunLevelCode: enrollment.currentZunLevelCode,
        nextZunLevelMasterId: null,
        nextZunLevelCode: null,
        isFinal: false
    };

    if (atMasterId) {
        const attemptResult = await client.query(`
            SELECT
                COUNT(*)::int AS attempt_count,
                COALESCE(BOOL_OR(is_pass), FALSE) AS has_passed
            FROM ${TABLE_SCHEMA}.at_used
            WHERE enrollment_id = $1
              AND at_master_id = $2
        `, [enrollment.enrollmentId, atMasterId]);
        const latestResult = await client.query(`
            SELECT
                at_used.at_used_id,
                at_used.enrollment_id,
                at_used.at_master_id,
                at_used.at_date,
                at_used.score,
                at_used.used_time,
                at_used.at_group,
                at_used.is_pass,
                at_used.created_at,
                at_master.level_master_id,
                level.level_code,
                level.next_level_master_id,
                next_level.level_code AS next_level_code,
                at_master.max_score,
                at_master.max_time
            FROM ${TABLE_SCHEMA}.at_used at_used
            JOIN ${TABLE_SCHEMA}.at_master at_master
                ON at_master.at_master_id = at_used.at_master_id
            JOIN ${TABLE_SCHEMA}.level_master level
                ON level.level_master_id = at_master.level_master_id
            LEFT JOIN ${TABLE_SCHEMA}.level_master next_level
                ON next_level.level_master_id = level.next_level_master_id
            WHERE at_used.enrollment_id = $1
              AND at_used.at_master_id = $2
            ORDER BY at_used.created_at DESC, at_used.at_used_id DESC
            LIMIT 1
        `, [enrollment.enrollmentId, atMasterId]);

        attemptCount = Number(attemptResult.rows[0]?.attempt_count || 0);
        hasPassed = Boolean(attemptResult.rows[0]?.has_passed);
        latestAttempt = mapAtAttempt(latestResult.rows[0]);
    }

    if (enrollment.currentZunLevelMasterId) {
        const zunResult = await client.query(`
            SELECT
                current_zun.next_level_master_id,
                next_zun.level_code AS next_level_code
            FROM ${TABLE_SCHEMA}.level_master current_zun
            LEFT JOIN ${TABLE_SCHEMA}.level_master next_zun
                ON next_zun.level_master_id = current_zun.next_level_master_id
            WHERE current_zun.level_master_id = $1
        `, [enrollment.currentZunLevelMasterId]);
        const zunRow = zunResult.rows[0] || {};

        zunCompletion = {
            ...zunCompletion,
            nextZunLevelMasterId: zunRow.next_level_master_id ?? null,
            nextZunLevelCode: zunRow.next_level_code ?? null,
            isFinal: !zunRow.next_level_master_id
        };
    }

    const latestAnyAt = await getLatestAtAttempt(enrollment.enrollmentId, client);
    const hasWorksheet191 = Boolean(row.can_complete_ws_level);
    const nextLevelMasterId = row.next_level_master_id ?? null;
    const canCompleteWithoutAt = Boolean(
        hasWorksheet191
        && !atMasterId
        && nextLevelMasterId
        && FREE_COMPLETION_LEVEL_CODES.includes(row.current_level_code)
    );
    // Deliberately NOT gated on !hasPassed: a kid can be placed back on a
    // level they already passed before (e.g. returning after a break and
    // needing review) — current_level_master_id is the source of truth for
    // where they're actually studying right now, so a fresh AT attempt is
    // always allowed there regardless of past pass history on this same
    // level. (hasPassed/latestAttempt are still returned below for display
    // — e.g. the "แก้ AT ล่าสุด" edit-latest-attempt action — just not used
    // to hide the "สอบ AT" button.)
    const canCompleteWsLevel = Boolean(
        (hasWorksheet191 || enrollment.isKumonConnect)
        && atMasterId
    );

    return {
        canCompleteWsLevel,
        canCompleteZunLevel: Boolean(row.can_complete_zun_level),
        atCompletion: {
            canComplete: canCompleteWsLevel,
            hasWorksheet191,
            // The UI's packet graph counts physical CPWS only. Digital evidence
            // must not turn off the KC bypass after packet 191 is saved.
            bypassWorksheet191: Boolean(enrollment.isKumonConnect),
            hasAtMaster: Boolean(atMasterId),
            hasPassed,
            atMasterId,
            maxScore: row.max_score ?? null,
            maxTime: row.max_time ?? null,
            nextLevelMasterId,
            nextLevelCode: row.next_level_code ?? null,
            attemptCount,
            nextAttemptNo: attemptCount + 1,
            latestAttempt
        },
        freeLevelCompletion: {
            canComplete: canCompleteWithoutAt,
            isFreeCompletionLevel: FREE_COMPLETION_LEVEL_CODES.includes(row.current_level_code),
            hasWorksheet191,
            currentLevelMasterId: enrollment.currentLevelMasterId,
            currentLevelCode: row.current_level_code ?? enrollment.currentLevelCode,
            nextLevelMasterId,
            nextLevelCode: row.next_level_code ?? null
        },
        zunCompletion,
        latestAtCompletion: latestAnyAt
    };
}

async function getLatestAtAttempt(enrollmentId, client = pool) {
    const result = await client.query(`
        SELECT
            at_used.at_used_id,
            at_used.enrollment_id,
            at_used.at_master_id,
            at_used.at_date,
            at_used.score,
            at_used.used_time,
            at_used.at_group,
            at_used.is_pass,
            at_used.created_at,
            at_master.level_master_id,
            level.level_code,
            level.next_level_master_id,
            next_level.level_code AS next_level_code,
            at_master.max_score,
            at_master.max_time
        FROM ${TABLE_SCHEMA}.at_used at_used
        JOIN ${TABLE_SCHEMA}.at_master at_master
            ON at_master.at_master_id = at_used.at_master_id
        JOIN ${TABLE_SCHEMA}.level_master level
            ON level.level_master_id = at_master.level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master next_level
            ON next_level.level_master_id = level.next_level_master_id
        WHERE at_used.enrollment_id = $1
        ORDER BY at_used.created_at DESC, at_used.at_used_id DESC
        LIMIT 1
    `, [enrollmentId]);

    return mapAtAttempt(result.rows[0]);
}

async function getCdState(enrollment) {
    const mastersResult = await pool.query(`
        SELECT
            cd_master_id,
            level_master_id,
            cd_no
        FROM ${TABLE_SCHEMA}.cd_master
        WHERE level_master_id = $1
        ORDER BY cd_no
    `, [enrollment.currentLevelMasterId]);
    const receivedResult = await pool.query(`
        SELECT
            cd.cd_used_id,
            cd.cd_master_id,
            cd.cd_date,
            cd.cpcd,
            cd.is_stock_processed,
            master.cd_no
        FROM ${TABLE_SCHEMA}.cd_used cd
        JOIN ${TABLE_SCHEMA}.cd_master master
            ON master.cd_master_id = cd.cd_master_id
        WHERE cd.enrollment_id = $1
          AND master.level_master_id = $2
        ORDER BY master.cd_no, cd.cd_date DESC, cd.cd_used_id DESC
    `, [
        enrollment.enrollmentId,
        enrollment.currentLevelMasterId
    ]);
    const receivedCdMasterIds = [
        ...new Set(receivedResult.rows.map((row) => Number(row.cd_master_id)))
    ];

    return {
        hasCdMaster: mastersResult.rows.length > 0,
        hasReceivedCd: receivedCdMasterIds.length > 0,
        availableCds: mastersResult.rows.map((row) => ({
            cdMasterId: row.cd_master_id,
            levelMasterId: row.level_master_id,
            cdNo: row.cd_no
        })),
        receivedCdMasterIds,
        receivedCds: receivedResult.rows.map((row) => ({
            cdUsedId: row.cd_used_id,
            cdMasterId: row.cd_master_id,
            cdNo: row.cd_no,
            cdDate: normalizeDate(row.cd_date),
            cpcd: row.cpcd,
            isStockProcessed: row.is_stock_processed
        }))
    };
}

export async function getEnrollmentContext(enrollmentId, historyLimit) {
    const rawEnrollment = await getEnrollmentRow(enrollmentId);

    if (!rawEnrollment) {
        throw httpError(404, "ไม่พบ enrollment ที่ยังใช้งานอยู่");
    }

    const enrollment = mapEnrollment(rawEnrollment);
    const [
        studentEnrollments,
        mainWorksheetOptions,
        zunWorksheetOptions,
        history,
        worksheetPacketSummary,
        worksheetMonthSummary,
        worksheetProgress,
        defaultReceiveDate,
        completionState,
        cdState
    ] = await Promise.all([
        getActiveStudentEnrollments(enrollment.studentId),
        getWorksheetOptions(enrollment.currentLevelMasterId),
        getWorksheetOptions(enrollment.currentZunLevelMasterId),
        getHistory(enrollment.enrollmentId, historyLimit),
        getWorksheetPacketSummary(enrollment),
        getWorksheetMonthSummary({
            enrollmentId: enrollment.enrollmentId
        }),
        getWorksheetProgress(enrollment),
        getDefaultReceiveDate(enrollment.enrollmentId),
        getLevelCompletionState(enrollment),
        getCdState(enrollment)
    ]);
    const defaultMainWorksheetNo = await getDefaultWorksheetNo({
        enrollment,
        levelMasterId: enrollment.currentLevelMasterId,
        options: mainWorksheetOptions
    });
    const defaultZunWorksheetNo = await getDefaultWorksheetNo({
        enrollment,
        levelMasterId: enrollment.currentZunLevelMasterId,
        options: zunWorksheetOptions
    });
    const gradeSyncStatus = computeGradeSyncStatus({
        subjectCode: enrollment.subjectCode,
        schoolGradeClass: enrollment.schoolGradeClass,
        currentLevelCode: enrollment.currentLevelCode,
        progressPercent: worksheetProgress?.main?.percent
    });

    return {
        enrollment,
        studentEnrollments,
        patterns: WORKSHEET_PATTERNS,
        defaults: {
            receiveDate: defaultReceiveDate,
            patternCode: DEFAULT_PATTERN_CODE,
            mainWorksheetNo: defaultMainWorksheetNo,
            zunWorksheetNo: defaultZunWorksheetNo
        },
        worksheetOptions: {
            main: mainWorksheetOptions,
            zun: zunWorksheetOptions
        },
        history,
        worksheetPacketSummary,
        worksheetMonthSummary,
        worksheetProgress,
        gradeSyncStatus,
        completionState,
        cdState
    };
}

function validateWorksheetNo({
    value,
    optionsByNo,
    label
}) {
    const worksheetNo = normalizeWorksheetNo(value);

    if (!worksheetNo || !optionsByNo.has(worksheetNo)) {
        throw httpError(400, `${label} ต้องเลือกจาก worksheet master เท่านั้น`);
    }

    return worksheetNo;
}

function normalizeWorksheetInputs(values) {
    return Array.isArray(values)
        ? values.map(normalizeWorksheetNo)
        : [];
}

function buildWorksheetRecords({
    enrollmentId,
    receiveDate,
    pattern,
    kind,
    levelMasterId,
    levelCode,
    options,
    worksheetNos,
    required
}) {
    const optionsByNo = new Map(
        options.map((option) => [option.worksheetNo, option])
    );
    const normalizedNos = normalizeWorksheetInputs(worksheetNos);
    const records = [];

    if (pattern.code === "daily20") {
        const expectedCount = 2;
        const selectedNos = normalizedNos.slice(0, expectedCount);
        const hasAnyValue = selectedNos.some(Boolean);

        if (required && selectedNos.filter(Boolean).length < expectedCount) {
            throw httpError(400, `${kind} วันละ 20 แผ่นต้องกรอก 2 ช่อง`);
        }

        if (!required && !hasAnyValue) {
            return records;
        }

        for (let index = 0; index < expectedCount; index += 1) {
            const label = `${kind} ช่อง ${index + 1}`;
            const worksheetNo = validateWorksheetNo({
                value: selectedNos[index],
                optionsByNo,
                label
            });
            const worksheet = optionsByNo.get(worksheetNo);
            const worksheetDate = receiveDate;
            const { month, year } = dateParts(worksheetDate);

            records.push({
                enrollmentId,
                worksheetMasterId: worksheet.worksheetMasterId,
                levelMasterId,
                levelCode,
                actualWorksheetNo: worksheetNo,
                packetWorksheetNo: worksheetNo,
                worksheetDate,
                worksheetMonth: month,
                worksheetYear: year,
                cpws: true,
                isStockProcessed: false
            });
        }

        return records;
    }

    const firstNo = normalizedNos[0];

    if (!firstNo && !required) {
        return records;
    }

    const startNo = validateWorksheetNo({
        value: firstNo,
        optionsByNo,
        label: kind
    });
    const startWorksheet = optionsByNo.get(startNo);

    pattern.suffixes.forEach((suffix, index) => {
        const worksheetDate = addDays(receiveDate, pattern.dayOffsets[index]);
        const actualWorksheetNo = actualNoFromSuffix(startNo, suffix);
        const { month, year } = dateParts(worksheetDate);

        records.push({
            enrollmentId,
            worksheetMasterId: startWorksheet.worksheetMasterId,
            levelMasterId,
            levelCode,
            actualWorksheetNo,
            packetWorksheetNo: startNo,
            worksheetDate,
            worksheetMonth: month,
            worksheetYear: year,
            cpws: index === 0,
            isStockProcessed: false
        });
    });

    return records;
}

function buildReturningQuery() {
    return `
        SELECT
            inserted.worksheet_used_id,
            inserted.enrollment_id,
            inserted.worksheet_master_id,
            inserted.actual_worksheet_no,
            inserted.worksheet_date,
            inserted.worksheet_month,
            inserted.worksheet_year,
            inserted.cpws,
            inserted.is_stock_processed,
            inserted.created_at,
            wm.level_master_id,
            wm.worksheet_no AS packet_worksheet_no,
            lm.level_code,
            lm.level_type
        FROM inserted
        JOIN ${TABLE_SCHEMA}.worksheet_master wm
            ON wm.worksheet_master_id = inserted.worksheet_master_id
        JOIN ${TABLE_SCHEMA}.level_master lm
            ON lm.level_master_id = wm.level_master_id
        ORDER BY inserted.worksheet_used_id DESC
    `;
}

async function insertWorksheetRecords(client, records) {
    const columns = [
        "enrollment_id",
        "worksheet_master_id",
        "actual_worksheet_no",
        "worksheet_date",
        "worksheet_month",
        "worksheet_year",
        "cpws",
        "is_stock_processed"
    ];
    const values = [];
    const placeholders = records.map((record) => {
        const rowValues = [
            record.enrollmentId,
            record.worksheetMasterId,
            record.actualWorksheetNo,
            record.worksheetDate,
            record.worksheetMonth,
            record.worksheetYear,
            record.cpws,
            record.isStockProcessed
        ];

        const rowPlaceholders = rowValues.map((value) => {
            values.push(value);

            return `$${values.length}`;
        });

        return `(${rowPlaceholders.join(", ")})`;
    });

    const result = await client.query(`
        WITH inserted AS (
            INSERT INTO ${TABLE_SCHEMA}.worksheet_used (
                ${columns.join(", ")}
            )
            VALUES ${placeholders.join(", ")}
            RETURNING *
        )
        ${buildReturningQuery()}
    `, values);

    return result.rows.map(mapHistoryRow);
}

function assertExpectedId(payload, field, actual, { nullable = false } = {}) {
    // Omitted fields retain compatibility with already-open older clients.
    // Explicit null is meaningful for Zun: no Zun was shown when preparing the form.
    if (!Object.hasOwn(payload, field)) return;
    const value = payload[field];
    const expected = value === null && nullable ? null : Number(value);
    if (!(value === null && nullable)
        && ((typeof value !== "number" && typeof value !== "string")
            || !Number.isSafeInteger(expected) || expected < 1)) {
        throw httpError(400, `${field} ไม่ถูกต้อง`);
    }
    if (expected !== (actual == null ? null : Number(actual))) {
        throw httpError(409, "ระดับหรือแบบทดสอบเปลี่ยนหลังเปิดฟอร์ม กรุณาโหลดข้อมูลใหม่ก่อนบันทึก");
    }
}

async function lockEnrollmentRow(client, enrollmentId) {
    // Lock before reading joined masters/eligibility, so a waiter reads a fresh
    // statement snapshot after another transaction advances the enrollment.
    const result = await client.query(`SELECT enrollment_id FROM ${TABLE_SCHEMA}.enrollment WHERE enrollment_id = $1 FOR UPDATE`, [enrollmentId]);
    if (!result.rows[0]) throw httpError(404, "ไม่พบ enrollment");
}

export async function saveWorksheetEntries(payload) {
    const enrollmentId = Number(payload?.enrollmentId);

    if (!Number.isInteger(enrollmentId) || enrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    const rawEnrollment = await getEnrollmentRow(enrollmentId);

    if (!rawEnrollment) {
        throw httpError(404, "ไม่พบ enrollment ที่ยังใช้งานอยู่");
    }

    const enrollment = mapEnrollment(rawEnrollment);
    const receiveDate = assertIsoDate(payload.receiveDate, "Receive date");
    assertExpectedId(payload, "expectedMainLevelMasterId", enrollment.currentLevelMasterId);
    assertExpectedId(payload, "expectedZunLevelMasterId", enrollment.currentZunLevelMasterId, { nullable: true });
    const pattern = patternFromCode(payload.patternCode);
    const [mainOptions, zunOptions] = await Promise.all([
        getWorksheetOptions(enrollment.currentLevelMasterId),
        getWorksheetOptions(enrollment.currentZunLevelMasterId)
    ]);
    const mainRecords = buildWorksheetRecords({
        enrollmentId,
        receiveDate,
        pattern,
        kind: "Main WS",
        levelMasterId: enrollment.currentLevelMasterId,
        levelCode: enrollment.currentLevelCode,
        options: mainOptions,
        worksheetNos: payload.mainWorksheetNos,
        required: true
    });
    const zunRecords = enrollment.currentZunLevelMasterId
        ? buildWorksheetRecords({
            enrollmentId,
            receiveDate,
            pattern,
            kind: "Zun",
            levelMasterId: enrollment.currentZunLevelMasterId,
            levelCode: enrollment.currentZunLevelCode,
            options: zunOptions,
            worksheetNos: payload.zunWorksheetNos,
            required: false
        })
        : [];
    const records = [...mainRecords, ...zunRecords];

    if (records.length === 0) {
        throw httpError(400, "ไม่มีรายการ worksheet ให้บันทึก");
    }

    if (enrollment.isKumonConnect) {
        records.forEach((record) => {
            record.cpws = false;
            record.isStockProcessed = false;
        });
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        await lockEnrollmentRow(client, enrollmentId);
        const lockedEnrollment = await getEnrollmentRow(enrollmentId, { client });
        if (!lockedEnrollment) throw httpError(409, "Enrollment ไม่ได้ใช้งานแล้ว กรุณาโหลดข้อมูลใหม่");
        assertExpectedId(payload, "expectedMainLevelMasterId", lockedEnrollment.current_level_master_id);
        assertExpectedId(payload, "expectedZunLevelMasterId", lockedEnrollment.current_zun_level_master_id, { nullable: true });
        // Even legacy clients cannot write records built from a snapshot that
        // changed between the initial reads and acquisition of this lock.
        if (Number(lockedEnrollment.current_level_master_id) !== Number(enrollment.currentLevelMasterId)
            || (lockedEnrollment.current_zun_level_master_id ?? null) !== (enrollment.currentZunLevelMasterId ?? null)
            || (lockedEnrollment.is_kumon_connect === true) !== enrollment.isKumonConnect) {
            throw httpError(409, "ข้อมูล Enrollment เปลี่ยนระหว่างบันทึก กรุณาโหลดข้อมูลใหม่");
        }

        const savedRecords = await insertWorksheetRecords(client, records);

        const latestSavedDate = savedRecords.reduce((latestDate, record) => (
            record.worksheetDate > latestDate
                ? record.worksheetDate
                : latestDate
        ), receiveDate);
        const [completionState, worksheetProgress, worksheetPacketSummary] = await readOnConnection(client, [
            () => getLevelCompletionState(enrollment, client),
            () => getWorksheetProgress(enrollment, client),
            () => getWorksheetPacketSummary(enrollment, client)
        ]);
        const gradeSyncStatus = computeGradeSyncStatus({
            subjectCode: enrollment.subjectCode,
            schoolGradeClass: enrollment.schoolGradeClass,
            currentLevelCode: enrollment.currentLevelCode,
            progressPercent: worksheetProgress?.main?.percent
        });

        // Summary and insert succeed together, using the already-held connection.
        const result = {
            success: true,
            records: savedRecords,
            nextReceiveDate: addDays(latestSavedDate, 1),
            completionState,
            worksheetProgress,
            gradeSyncStatus,
            worksheetPacketSummary
        };
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

function normalizeSmallInt(value, label, { min = 0, max = 32767 } = {}) {
    const numberValue = Number(value);

    if (!Number.isInteger(numberValue) || numberValue < min || numberValue > max) {
        throw httpError(400, `${label} ไม่ถูกต้อง`);
    }

    return numberValue;
}

function normalizeBoolean(value, label) {
    if (typeof value === "boolean") {
        return value;
    }

    if (value === "true" || value === "TRUE" || value === "1") {
        return true;
    }

    if (value === "false" || value === "FALSE" || value === "0") {
        return false;
    }

    throw httpError(400, `${label} ไม่ถูกต้อง`);
}

export async function receiveCd(payload) {
    const enrollmentId = Number(payload?.enrollmentId);
    const cdMasterId = Number(payload?.cdMasterId);
    const cpcd = payload?.cpcd === false ? false : true;

    if (!Number.isInteger(enrollmentId) || enrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    if (!Number.isInteger(cdMasterId) || cdMasterId < 1) {
        throw httpError(400, "CD ไม่ถูกต้อง");
    }

    const cdDate = assertIsoDate(payload?.cdDate || normalizeDate(new Date()), "CD date");
    const { month, year } = dateParts(cdDate);
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const masterResult = await client.query(`
            SELECT
                e.enrollment_id,
                e.current_level_master_id,
                cd_master.cd_master_id,
                cd_master.cd_no
            FROM ${TABLE_SCHEMA}.enrollment e
            JOIN ${TABLE_SCHEMA}.status_master status
                ON status.status_id = e.current_status_group1_id
            JOIN ${TABLE_SCHEMA}.cd_master cd_master
                ON cd_master.level_master_id = e.current_level_master_id
               AND cd_master.cd_master_id = $2
            WHERE e.enrollment_id = $1
              AND status.status_code = ANY($3::text[])
            FOR UPDATE OF e
        `, [
            enrollmentId,
            cdMasterId,
            ACTIVE_STATUS_CODES
        ]);
        const master = masterResult.rows[0];

        if (!master) {
            throw httpError(400, "CD นี้ไม่ตรงกับ level ปัจจุบัน");
        }

        const existingResult = await client.query(`
            SELECT cd_used_id, cpcd
            FROM ${TABLE_SCHEMA}.cd_used
            WHERE enrollment_id = $1
              AND cd_master_id = $2
            ORDER BY cd_used_id DESC
            LIMIT 1
        `, [enrollmentId, cdMasterId]);

        if (existingResult.rows[0]) {
            await client.query("COMMIT");

            return {
                success: true,
                inserted: false,
                cdUsedId: existingResult.rows[0].cd_used_id,
                cdMasterId,
                cdNo: master.cd_no,
                cpcd: existingResult.rows[0].cpcd
            };
        }

        const insertResult = await client.query(`
            INSERT INTO ${TABLE_SCHEMA}.cd_used (
                enrollment_id,
                cd_master_id,
                cd_date,
                cd_month,
                cd_year,
                cpcd,
                is_stock_processed
            )
            VALUES ($1, $2, $3, $4, $5, $6, FALSE)
            RETURNING cd_used_id
        `, [
            enrollmentId,
            cdMasterId,
            cdDate,
            month,
            year,
            cpcd
        ]);

        await client.query("COMMIT");

        return {
            success: true,
            inserted: true,
            cdUsedId: insertResult.rows[0].cd_used_id,
            cdMasterId,
            cdNo: master.cd_no,
            cpcd
        };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function getCurrentAtMaster(client, enrollmentId) {
    const result = await client.query(`
        SELECT
            e.enrollment_id,
            e.current_level_master_id,
            subject.subject_code,
            at_master.at_master_id,
            at_master.max_score,
            at_master.max_time,
            level.level_code,
            level.next_level_master_id,
            next_level.level_code AS next_level_code
        FROM ${TABLE_SCHEMA}.enrollment e
        JOIN ${TABLE_SCHEMA}.status_master status
            ON status.status_id = e.current_status_group1_id
        JOIN ${TABLE_SCHEMA}.subject_master subject
            ON subject.subject_id = e.subject_id
        JOIN ${TABLE_SCHEMA}.level_master level
            ON level.level_master_id = e.current_level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master next_level
            ON next_level.level_master_id = level.next_level_master_id
        JOIN ${TABLE_SCHEMA}.at_master at_master
            ON at_master.subject_id = e.subject_id
           AND at_master.level_master_id = e.current_level_master_id
        WHERE e.enrollment_id = $1
          AND status.status_code = ANY($2::text[])
        FOR UPDATE OF e
    `, [enrollmentId, ACTIVE_STATUS_CODES]);

    return result.rows[0] || null;
}

async function getEditableAtAttempt(client, {
    enrollmentId,
    atUsedId
}) {
    const result = await client.query(`
        SELECT
            at_used.at_used_id,
            at_used.enrollment_id,
            at_used.at_master_id,
            at_used.at_date,
            at_used.score,
            at_used.used_time,
            at_used.at_group,
            at_used.is_pass,
            at_master.level_master_id,
            at_master.max_score,
            at_master.max_time,
            level.level_code,
            level.next_level_master_id,
            next_level.level_code AS next_level_code,
            enrollment.current_level_master_id
        FROM ${TABLE_SCHEMA}.at_used at_used
        JOIN ${TABLE_SCHEMA}.at_master at_master
            ON at_master.at_master_id = at_used.at_master_id
        JOIN ${TABLE_SCHEMA}.level_master level
            ON level.level_master_id = at_master.level_master_id
        LEFT JOIN ${TABLE_SCHEMA}.level_master next_level
            ON next_level.level_master_id = level.next_level_master_id
        JOIN ${TABLE_SCHEMA}.enrollment enrollment
            ON enrollment.enrollment_id = at_used.enrollment_id
        WHERE at_used.at_used_id = $1
          AND at_used.enrollment_id = $2
        FOR UPDATE OF at_used, enrollment
    `, [atUsedId, enrollmentId]);

    return result.rows[0] || null;
}

function validateAtValues({
    score,
    usedTime,
    atGroup,
    maxScore
}) {
    if (score <= 0) {
        throw httpError(400, "Score ต้องมากกว่า 0");
    }

    if (score > Number(maxScore)) {
        throw httpError(400, `Score ต้องไม่เกิน ${maxScore}`);
    }

    if (usedTime <= 0) {
        throw httpError(400, "Time ต้องมากกว่า 0");
    }

    if (atGroup < 1 || atGroup > 5) {
        throw httpError(400, "Group ต้องอยู่ระหว่าง 1-5");
    }
}

export async function saveAtCompletion(payload) {
    const enrollmentId = Number(payload?.enrollmentId);
    const atUsedId = payload?.atUsedId ? Number(payload.atUsedId) : null;

    if (!Number.isInteger(enrollmentId) || enrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    if (atUsedId !== null && (!Number.isInteger(atUsedId) || atUsedId < 1)) {
        throw httpError(400, "AT record ไม่ถูกต้อง");
    }

    const atDate = assertIsoDate(payload.atDate, "Date AT");
    const score = normalizeSmallInt(payload.score, "Score", { min: 0 });
    const usedTime = normalizeSmallInt(payload.usedTime, "Time", { min: 0 });
    const atGroup = normalizeSmallInt(payload.atGroup, "Group", { min: 1, max: 5 });
    const isPass = normalizeBoolean(payload.isPass, "Pass");
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        await lockEnrollmentRow(client, enrollmentId);
        let savedAtUsedId = atUsedId;
        let levelMasterId = null;
        let nextLevelMasterId = null;

        if (atUsedId) {
            const attempt = await getEditableAtAttempt(client, {
                enrollmentId,
                atUsedId
            });

            if (!attempt) {
                throw httpError(404, "ไม่พบ AT record ของ enrollment นี้");
            }

            assertExpectedId(payload, "expectedAtMasterId", attempt.at_master_id);
            assertExpectedId(payload, "expectedLevelMasterId", attempt.level_master_id);
            validateAtValues({
                score,
                usedTime,
                atGroup,
                maxScore: attempt.max_score
            });

            await client.query(`
                UPDATE ${TABLE_SCHEMA}.at_used
                SET
                    at_date = $1,
                    score = $2,
                    used_time = $3,
                    at_group = $4,
                    is_pass = $5
                WHERE at_used_id = $6
                  AND enrollment_id = $7
            `, [
                atDate,
                score,
                usedTime,
                atGroup,
                isPass,
                atUsedId,
                enrollmentId
            ]);

            levelMasterId = Number(attempt.level_master_id);
            nextLevelMasterId = attempt.next_level_master_id
                ? Number(attempt.next_level_master_id)
                : null;

            if (isPass && nextLevelMasterId) {
                await client.query(`
                    UPDATE ${TABLE_SCHEMA}.enrollment
                    SET
                        current_level_master_id = $1,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE enrollment_id = $2
                      AND current_level_master_id = $3
                `, [nextLevelMasterId, enrollmentId, levelMasterId]);
            }

            if (!isPass && nextLevelMasterId && attempt.is_pass) {
                await client.query(`
                    UPDATE ${TABLE_SCHEMA}.enrollment
                    SET
                        current_level_master_id = $1,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE enrollment_id = $2
                      AND current_level_master_id = $3
                `, [levelMasterId, enrollmentId, nextLevelMasterId]);
            }
        } else {
            const atMaster = await getCurrentAtMaster(client, enrollmentId);

            if (!atMaster) {
                throw httpError(400, "Level ปัจจุบันไม่มี AT master");
            }

            assertExpectedId(payload, "expectedAtMasterId", atMaster.at_master_id);
            assertExpectedId(payload, "expectedLevelMasterId", atMaster.current_level_master_id);
            validateAtValues({
                score,
                usedTime,
                atGroup,
                maxScore: atMaster.max_score
            });

            const insertResult = await client.query(`
                INSERT INTO ${TABLE_SCHEMA}.at_used (
                    enrollment_id,
                    at_master_id,
                    at_date,
                    score,
                    used_time,
                    at_group,
                    is_pass
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                RETURNING at_used_id
            `, [
                enrollmentId,
                atMaster.at_master_id,
                atDate,
                score,
                usedTime,
                atGroup,
                isPass
            ]);

            savedAtUsedId = insertResult.rows[0].at_used_id;
            levelMasterId = Number(atMaster.current_level_master_id);
            nextLevelMasterId = atMaster.next_level_master_id
                ? Number(atMaster.next_level_master_id)
                : null;

            if (isPass) {
                if (!nextLevelMasterId) {
                    if (!isCompleterLevel(atMaster.subject_code, atMaster.level_code)) {
                        throw httpError(400, "Level นี้ไม่มี next level ให้เลื่อน");
                    }
                } else {
                    await client.query(`
                        UPDATE ${TABLE_SCHEMA}.enrollment
                        SET
                            current_level_master_id = $1,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE enrollment_id = $2
                          AND current_level_master_id = $3
                    `, [nextLevelMasterId, enrollmentId, levelMasterId]);
                }
            }
        }

        await client.query("COMMIT");

        return {
            success: true,
            atUsedId: savedAtUsedId,
            enrollmentId,
            levelMasterId,
            nextLevelMasterId,
            isPass
        };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function completeWorksheetLevelWithoutAt(payload) {
    const enrollmentId = Number(payload?.enrollmentId);

    if (!Number.isInteger(enrollmentId) || enrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        await lockEnrollmentRow(client, enrollmentId);
        const result = await client.query(`
            SELECT
                e.enrollment_id,
                e.current_level_master_id,
                current_level.level_code AS current_level_code,
                current_level.next_level_master_id,
                next_level.level_code AS next_level_code,
                EXISTS (
                    SELECT 1
                    FROM ${TABLE_SCHEMA}.worksheet_used wu
                    JOIN ${TABLE_SCHEMA}.worksheet_master wm
                        ON wm.worksheet_master_id = wu.worksheet_master_id
                    WHERE wu.enrollment_id = e.enrollment_id
                      AND wm.level_master_id = e.current_level_master_id
                      AND wm.worksheet_no = 191
                      AND (wu.cpws = TRUE OR COALESCE((to_jsonb(e)->>'is_kumon_connect')::boolean, FALSE))
                ) AS has_worksheet_191,
                EXISTS (
                    SELECT 1
                    FROM ${TABLE_SCHEMA}.at_master at_master
                    WHERE at_master.subject_id = e.subject_id
                      AND at_master.level_master_id = e.current_level_master_id
                ) AS has_at_master
            FROM ${TABLE_SCHEMA}.enrollment e
            JOIN ${TABLE_SCHEMA}.status_master status
                ON status.status_id = e.current_status_group1_id
            JOIN ${TABLE_SCHEMA}.level_master current_level
                ON current_level.level_master_id = e.current_level_master_id
            LEFT JOIN ${TABLE_SCHEMA}.level_master next_level
                ON next_level.level_master_id = current_level.next_level_master_id
            WHERE e.enrollment_id = $1
              AND status.status_code = ANY($2::text[])
            FOR UPDATE OF e
        `, [enrollmentId, ACTIVE_STATUS_CODES]);
        const row = result.rows[0];

        if (!row) {
            throw httpError(404, "ไม่พบ enrollment ที่ยังใช้งานอยู่");
        }

        assertExpectedId(payload, "expectedMainLevelMasterId", row.current_level_master_id);
        if (!FREE_COMPLETION_LEVEL_CODES.includes(row.current_level_code)) {
            throw httpError(400, "Level นี้ต้องสอบ AT ตามปกติ");
        }

        if (row.has_at_master) {
            throw httpError(400, "Level นี้มี AT master ต้องสอบ AT ตามปกติ");
        }

        if (!row.has_worksheet_191) {
            throw httpError(400, "ยังจบ Level ไม่ได้ ต้องมีชุด 191 ก่อน");
        }

        if (!row.next_level_master_id) {
            throw httpError(400, "Level นี้ไม่มี next level ให้เลื่อน");
        }

        await client.query(`
            UPDATE ${TABLE_SCHEMA}.enrollment
            SET
                current_level_master_id = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE enrollment_id = $2
              AND current_level_master_id = $3
        `, [
            row.next_level_master_id,
            enrollmentId,
            row.current_level_master_id
        ]);

        await client.query("COMMIT");

        return {
            success: true,
            enrollmentId,
            previousLevelMasterId: row.current_level_master_id,
            previousLevelCode: row.current_level_code,
            nextLevelMasterId: row.next_level_master_id,
            nextLevelCode: row.next_level_code
        };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function completeZunLevel(payload) {
    const enrollmentId = Number(payload?.enrollmentId);

    if (!Number.isInteger(enrollmentId) || enrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        await lockEnrollmentRow(client, enrollmentId);
        const result = await client.query(`
            SELECT
                e.enrollment_id,
                e.current_zun_level_master_id,
                current_zun.level_code AS current_zun_level_code,
                current_zun.next_level_master_id,
                next_zun.level_code AS next_zun_level_code,
                EXISTS (
                    SELECT 1
                    FROM ${TABLE_SCHEMA}.worksheet_used wu
                    JOIN ${TABLE_SCHEMA}.worksheet_master wm
                        ON wm.worksheet_master_id = wu.worksheet_master_id
                    WHERE wu.enrollment_id = e.enrollment_id
                      AND wm.level_master_id = e.current_zun_level_master_id
                      AND wm.worksheet_no = 91
                      AND (wu.cpws = TRUE OR COALESCE((to_jsonb(e)->>'is_kumon_connect')::boolean, FALSE))
                ) AS can_complete_zun_level
            FROM ${TABLE_SCHEMA}.enrollment e
            JOIN ${TABLE_SCHEMA}.status_master status
                ON status.status_id = e.current_status_group1_id
            LEFT JOIN ${TABLE_SCHEMA}.level_master current_zun
                ON current_zun.level_master_id = e.current_zun_level_master_id
            LEFT JOIN ${TABLE_SCHEMA}.level_master next_zun
                ON next_zun.level_master_id = current_zun.next_level_master_id
            WHERE e.enrollment_id = $1
              AND status.status_code = ANY($2::text[])
            FOR UPDATE OF e
        `, [enrollmentId, ACTIVE_STATUS_CODES]);
        const row = result.rows[0];

        if (!row) {
            throw httpError(404, "ไม่พบ enrollment ที่ยังใช้งานอยู่");
        }

        assertExpectedId(payload, "expectedZunLevelMasterId", row.current_zun_level_master_id, { nullable: true });
        if (!row.current_zun_level_master_id) {
            throw httpError(400, "Enrollment นี้ไม่มี Zun level ให้จบ");
        }

        if (!row.can_complete_zun_level) {
            throw httpError(400, "ยังจบ Zun Level ไม่ได้ ต้องมีชุด 91 ก่อน");
        }

        const nextZunLevelMasterId = row.next_level_master_id || null;

        await client.query(`
            UPDATE ${TABLE_SCHEMA}.enrollment
            SET
                current_zun_level_master_id = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE enrollment_id = $2
        `, [nextZunLevelMasterId, enrollmentId]);

        await client.query("COMMIT");

        return {
            success: true,
            enrollmentId,
            previousZunLevelMasterId: row.current_zun_level_master_id,
            previousZunLevelCode: row.current_zun_level_code,
            nextZunLevelMasterId,
            nextZunLevelCode: row.next_zun_level_code || null,
            isFinal: !nextZunLevelMasterId
        };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function worksheetMutationSummary(client, enrollmentId) {
    const raw = await getEnrollmentRow(enrollmentId, { client });
    const enrollment = raw ? mapEnrollment(raw) : null;
    const [completionState, worksheetProgress, worksheetPacketSummary] = enrollment
        ? await readOnConnection(client, [() => getLevelCompletionState(enrollment, client),
            () => getWorksheetProgress(enrollment, client), () => getWorksheetPacketSummary(enrollment, client)])
        : [null,null,null];
    const gradeSyncStatus = enrollment ? computeGradeSyncStatus({subjectCode:enrollment.subjectCode,
        schoolGradeClass:enrollment.schoolGradeClass,currentLevelCode:enrollment.currentLevelCode,
        progressPercent:worksheetProgress?.main?.percent}) : null;
    return { completionState,worksheetProgress,worksheetPacketSummary,gradeSyncStatus };
}

function adjustmentIds(enrollmentId, worksheetUsedId) {
    const owner=Number(enrollmentId), id=Number(worksheetUsedId);
    if (![owner,id].every(value=>Number.isSafeInteger(value)&&value>0&&value<=2147483647)) throw httpError(400,'ข้อมูลรายการ WS ไม่ถูกต้อง');
    return {owner,id};
}
function worksheetExpected(row) {
    return {worksheetMasterId:Number(row.worksheet_master_id),actualWorksheetNo:Number(row.actual_worksheet_no),
        worksheetDate:normalizeDate(row.worksheet_date),cpws:row.cpws,isStockProcessed:row.is_stock_processed,
        createdAt:row.created_at ? new Date(row.created_at).toISOString() : null};
}
function checkWorksheetExpected(row, expected) {
    const current=worksheetExpected(row);
    if (!expected || Object.keys(current).some(key=>String(current[key] ?? '')!==String(expected[key] ?? ''))) {
        throw httpError(409,'รายการ WS เปลี่ยนหลังเปิด กรุณาโหลดประวัติแล้วตรวจรายการใหม่');
    }
}
async function worksheetForAdjustment(client, owner, id, lock = false) {
    const result=await client.query(`SELECT wu.*,to_jsonb(wu) AS original_snapshot,wm.worksheet_no AS packet_worksheet_no,
        wm.level_master_id,lm.level_code,lm.level_type FROM ${TABLE_SCHEMA}.worksheet_used wu
        JOIN ${TABLE_SCHEMA}.worksheet_master wm ON wm.worksheet_master_id=wu.worksheet_master_id
        JOIN ${TABLE_SCHEMA}.level_master lm ON lm.level_master_id=wm.level_master_id
        WHERE wu.worksheet_used_id=$1 AND wu.enrollment_id=$2 ${lock?'FOR UPDATE OF wu':''}`,[id,owner]);
    return result.rows[0];
}
async function remainingWorksheetContinuations(client, row) {
    if (row.cpws !== true) return [];
    // The first physical row owns subsequent auto rows for this packet until
    // the next physical copy. IDs survive date corrections and older imports
    // whose split rows were inserted with different timestamps.
    const result=await client.query(`SELECT worksheet_used_id,actual_worksheet_no,worksheet_date,is_stock_processed
        FROM ${TABLE_SCHEMA}.worksheet_used WHERE enrollment_id=$1 AND worksheet_master_id=$2 AND cpws=FALSE
        AND worksheet_used_id>$3 AND worksheet_used_id<COALESCE((SELECT MIN(next.worksheet_used_id)
            FROM ${TABLE_SCHEMA}.worksheet_used next WHERE next.enrollment_id=$1 AND next.worksheet_master_id=$2
            AND next.cpws=TRUE AND next.worksheet_used_id>$3),2147483648)
        ORDER BY worksheet_used_id`,[row.enrollment_id,row.worksheet_master_id,row.worksheet_used_id]);
    return result.rows;
}

export async function previewWorksheetCancellation({enrollmentId,worksheetUsedId}) {
    const {owner,id}=adjustmentIds(enrollmentId,worksheetUsedId);
    const row=await worksheetForAdjustment(pool,owner,id);
    if (!row) throw httpError(404,'ไม่พบรายการ WS หรือรายการถูกยกเลิกแล้ว');
    if (row.is_stock_processed!==true) throw httpError(409,'รายการนี้ยังไม่ตัดสต็อก ใช้ปุ่มลบรายการได้ตามเดิม');
    const continuations=await remainingWorksheetContinuations(pool,row);
    return {entry:mapHistoryRow(row),expected:worksheetExpected(row),stockReturned:row.cpws===true?1:0,
        canCancel:continuations.length===0,continuations:continuations.map(item=>({worksheetUsedId:item.worksheet_used_id,
            actualWorksheetNo:item.actual_worksheet_no,worksheetDate:normalizeDate(item.worksheet_date)})),
        blockedReason:continuations.length?'ชุดนี้ยังมีรายการต่อเนื่อง CPWS=false ก่อนเปิดชุดจริงรอบถัดไป กรุณาตรวจและยกเลิกเฉพาะรายการย่อยที่กรอกผิดก่อนคืนชุดจริง':''};
}

export async function cancelProcessedWorksheetEntry({enrollmentId,worksheetUsedId,expected,reason,actor}, steps = {}) {
    const {owner,id}=adjustmentIds(enrollmentId,worksheetUsedId);
    const note=String(reason || '').trim();
    if (!note || note.length>500 || !expected || expected.isStockProcessed!==true) throw httpError(400,'กรุณาระบุเหตุผลและตรวจรายการ WS ก่อนยืนยัน');
    await (steps.prepareLog || prepareWorksheetAdjustmentLog)();
    const client=await pool.connect();
    try {
        await client.query('BEGIN');
        await lockEnrollmentRow(client,owner);
        const row=await worksheetForAdjustment(client,owner,id,true);
        if (!row) {
            const previous=await client.query(`SELECT before_record FROM ${TABLE_SCHEMA}.worksheet_adjustment_log
                WHERE worksheet_used_id=$1 AND enrollment_id=$2 AND operation='cancel' ORDER BY adjustment_id DESC LIMIT 1`,[id,owner]);
            if (!previous.rows[0]) throw httpError(404,'ไม่พบรายการ WS ที่ต้องการยกเลิก');
            checkWorksheetExpected(previous.rows[0].before_record,expected);
            const response={success:true,worksheetUsedId:id,alreadyCancelled:true,stockReturned:0,...await worksheetMutationSummary(client,owner)};
            await client.query('COMMIT');return response;
        }
        checkWorksheetExpected(row,expected);
        if (row.is_stock_processed!==true) throw httpError(409,'รายการยังไม่ตัดสต็อก กรุณาโหลดประวัติใหม่');
        if ((await remainingWorksheetContinuations(client,row)).length) {
            throw httpError(409,'ยังมีรายการย่อย CPWS=false ของชุดนี้ กรุณาตรวจและยกเลิกรายการย่อยก่อนคืนชุดจริง');
        }
        const stockReturned=row.cpws===true?1:0;
        if (stockReturned) {
            const type=await client.query("SELECT stock_type_id FROM kumon.stock_type_master WHERE stock_type_code='WS'");
            if (type.rows.length!==1) throw httpError(500,'ไม่พบประเภทสต็อก WS ที่ชัดเจน');
            await client.query(`INSERT INTO ${TABLE_SCHEMA}.stock(stock_type_id,master_id,quantity) VALUES($1,$2,1)
                ON CONFLICT(stock_type_id,master_id) DO UPDATE SET quantity=${TABLE_SCHEMA}.stock.quantity+1,updated_at=CURRENT_TIMESTAMP`,
            [type.rows[0].stock_type_id,row.worksheet_master_id]);
        }
        await appendWorksheetAdjustment(client,{row,operation:'cancel',stockReturned,reason:note,actor});
        const deleted=await client.query(`DELETE FROM ${TABLE_SCHEMA}.worksheet_used WHERE worksheet_used_id=$1 AND enrollment_id=$2 RETURNING worksheet_used_id`,[id,owner]);
        if (deleted.rowCount!==1) throw httpError(409,'รายการเปลี่ยนระหว่างยกเลิก กรุณาโหลดประวัติใหม่');
        const response={success:true,worksheetUsedId:id,alreadyCancelled:false,stockReturned,...await worksheetMutationSummary(client,owner)};
        await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK');throw error;}
    finally{client.release();}
}

export async function deleteWorksheetEntry({
    enrollmentId,
    worksheetUsedId
}) {
    const normalizedEnrollmentId = Number(enrollmentId);
    const normalizedWorksheetUsedId = Number(worksheetUsedId);

    if (!Number.isInteger(normalizedEnrollmentId) || normalizedEnrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    if (!Number.isInteger(normalizedWorksheetUsedId) || normalizedWorksheetUsedId < 1) {
        throw httpError(400, "Worksheet record ไม่ถูกต้อง");
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const result = await client.query(`
            SELECT
                worksheet_used_id,
                enrollment_id,
                is_stock_processed
            FROM ${TABLE_SCHEMA}.worksheet_used
            WHERE worksheet_used_id = $1
            FOR UPDATE
        `, [normalizedWorksheetUsedId]);
        const row = result.rows[0];

        if (!row || Number(row.enrollment_id) !== normalizedEnrollmentId) {
            throw httpError(404, "ไม่พบ worksheet record ของ enrollment นี้");
        }

        if (row.is_stock_processed) {
            throw httpError(409, "ลบไม่ได้ เพราะ record นี้ตัด stock แล้ว");
        }

        await client.query(`
            DELETE FROM ${TABLE_SCHEMA}.worksheet_used
            WHERE worksheet_used_id = $1
              AND enrollment_id = $2
              AND is_stock_processed = FALSE
        `, [normalizedWorksheetUsedId, normalizedEnrollmentId]);

        const rawEnrollment = await getEnrollmentRow(normalizedEnrollmentId, { client });
        const refreshedEnrollment = rawEnrollment ? mapEnrollment(rawEnrollment) : null;
        const [completionState, worksheetProgress, worksheetPacketSummary] = refreshedEnrollment
            ? await readOnConnection(client, [
                () => getLevelCompletionState(refreshedEnrollment, client),
                () => getWorksheetProgress(refreshedEnrollment, client),
                () => getWorksheetPacketSummary(refreshedEnrollment, client)
            ])
            : [null, null, null];
        const gradeSyncStatus = refreshedEnrollment
            ? computeGradeSyncStatus({
                subjectCode: refreshedEnrollment.subjectCode,
                schoolGradeClass: refreshedEnrollment.schoolGradeClass,
                currentLevelCode: refreshedEnrollment.currentLevelCode,
                progressPercent: worksheetProgress?.main?.percent
            })
            : null;

        const response = {
            success: true,
            worksheetUsedId: normalizedWorksheetUsedId,
            completionState,
            worksheetProgress,
            gradeSyncStatus,
            worksheetPacketSummary
        };
        await client.query("COMMIT");
        return response;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function updateWorksheetEntryNumber({ enrollmentId, worksheetUsedId, worksheetNo, expectedWorksheetMasterId, expectedActualWorksheetNo }) {
    const id = normalizeWorksheetNo(worksheetUsedId), owner = normalizeWorksheetNo(enrollmentId);
    const number = normalizeWorksheetNo(worksheetNo), expectedMaster = normalizeWorksheetNo(expectedWorksheetMasterId);
    const expectedNumber = normalizeWorksheetNo(expectedActualWorksheetNo);
    if (!id || !owner || id > 2147483647 || owner > 2147483647 || !number || number > 200 || !expectedMaster || !expectedNumber) throw httpError(400, 'เลข WS หรือข้อมูลรายการไม่ถูกต้อง');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockEnrollmentRow(client, owner);
        const found = await client.query(`SELECT wu.*, wm.level_master_id FROM ${TABLE_SCHEMA}.worksheet_used wu
            JOIN ${TABLE_SCHEMA}.worksheet_master wm ON wm.worksheet_master_id=wu.worksheet_master_id
            WHERE wu.worksheet_used_id=$1 AND wu.enrollment_id=$2 FOR UPDATE OF wu`, [id, owner]);
        const row = found.rows[0];
        if (!row) throw httpError(404, 'ไม่พบ worksheet record ของ enrollment นี้');
        if (row.is_stock_processed !== false) throw httpError(409, 'แก้เลข WS ไม่ได้ เพราะรายการนี้ตัด stock แล้ว');
        if (Number(row.worksheet_master_id) !== expectedMaster || Number(row.actual_worksheet_no) !== expectedNumber) {
            throw httpError(409, 'เลข WS เปลี่ยนหลังเปิดรายการ กรุณาโหลดประวัติใหม่');
        }
        const packetNo = worksheetBaseNo(number) + 1;
        const master = await client.query(`SELECT worksheet_master_id FROM ${TABLE_SCHEMA}.worksheet_master
            WHERE level_master_id=$1 AND worksheet_no=$2`, [row.level_master_id, packetNo]);
        if (master.rows.length !== 1) throw httpError(400, 'เลข WS อยู่นอกช่วงของเลเวลในรายการนี้');
        // Keep the same record, date, level and physical-packet flag. Only its
        // actual number and the corresponding stock packet are corrected.
        const updated = await client.query(`WITH inserted AS (
            UPDATE ${TABLE_SCHEMA}.worksheet_used SET worksheet_master_id=$3, actual_worksheet_no=$4
            WHERE worksheet_used_id=$1 AND enrollment_id=$2 AND is_stock_processed=FALSE RETURNING *
        ) ${buildReturningQuery()}`, [id, owner, master.rows[0].worksheet_master_id, number]);
        if (updated.rows.length !== 1) throw httpError(409, 'รายการเปลี่ยนระหว่างแก้เลข WS กรุณาโหลดประวัติใหม่');
        const raw = await getEnrollmentRow(owner, { client });
        const enrollment = raw ? mapEnrollment(raw) : null;
        const [completionState, worksheetProgress, worksheetPacketSummary] = enrollment
            ? await readOnConnection(client, [() => getLevelCompletionState(enrollment, client),
                () => getWorksheetProgress(enrollment, client), () => getWorksheetPacketSummary(enrollment, client)])
            : [null, null, null];
        const gradeSyncStatus = enrollment ? computeGradeSyncStatus({ subjectCode: enrollment.subjectCode,
            schoolGradeClass: enrollment.schoolGradeClass, currentLevelCode: enrollment.currentLevelCode,
            progressPercent: worksheetProgress?.main?.percent }) : null;
        const response = { success: true, entry: mapHistoryRow(updated.rows[0]), worksheetUsedId: id,
            completionState, worksheetProgress, worksheetPacketSummary, gradeSyncStatus };
        await client.query('COMMIT');
        return response;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
}

export async function updateWorksheetEntryDate({
    enrollmentId,
    worksheetUsedId,
    worksheetDate,
    expected,
    actor
}, steps = {}) {
    const normalizedEnrollmentId = Number(enrollmentId);
    const normalizedWorksheetUsedId = Number(worksheetUsedId);
    const normalizedWorksheetDate = assertIsoDate(worksheetDate, "Worksheet date");
    const { month, year } = dateParts(normalizedWorksheetDate);

    if (!Number.isInteger(normalizedEnrollmentId) || normalizedEnrollmentId < 1) {
        throw httpError(400, "Enrollment ID ไม่ถูกต้อง");
    }

    if (!Number.isInteger(normalizedWorksheetUsedId) || normalizedWorksheetUsedId < 1) {
        throw httpError(400, "Worksheet record ไม่ถูกต้อง");
    }

    if (expected?.isStockProcessed===true) await (steps.prepareLog || prepareWorksheetAdjustmentLog)();
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const result = await client.query(`
            SELECT *,to_jsonb(worksheet_used) AS original_snapshot
            FROM ${TABLE_SCHEMA}.worksheet_used
            WHERE worksheet_used_id = $1
            FOR UPDATE
        `, [normalizedWorksheetUsedId]);
        const row = result.rows[0];

        if (!row || Number(row.enrollment_id) !== normalizedEnrollmentId) {
            throw httpError(404, "ไม่พบ worksheet record ของ enrollment นี้");
        }

        if (expected || row.is_stock_processed===true) checkWorksheetExpected(row,expected);

        const updatedResult = await client.query(`
            WITH inserted AS (
                UPDATE ${TABLE_SCHEMA}.worksheet_used
                SET
                    worksheet_date = $3,
                    worksheet_month = $4,
                    worksheet_year = $5
                WHERE worksheet_used_id = $1
                  AND enrollment_id = $2
                RETURNING *
            )
            ${buildReturningQuery()}
        `, [
            normalizedWorksheetUsedId,
            normalizedEnrollmentId,
            normalizedWorksheetDate,
            month,
            year
        ]);
        if (updatedResult.rows.length!==1) throw httpError(409,'รายการเปลี่ยนระหว่างแก้วันที่ กรุณาโหลดประวัติใหม่');
        if (row.is_stock_processed===true) {
            const after=await client.query(`SELECT to_jsonb(wu) AS snapshot FROM ${TABLE_SCHEMA}.worksheet_used wu WHERE worksheet_used_id=$1`,[normalizedWorksheetUsedId]);
            await appendWorksheetAdjustment(client,{row:{...row,level_code:updatedResult.rows[0].level_code,packet_worksheet_no:updatedResult.rows[0].packet_worksheet_no},
                after:after.rows[0].snapshot,operation:'date',stockReturned:0,reason:'แก้วันที่ WS',actor});
        }

        const rawEnrollment = await getEnrollmentRow(normalizedEnrollmentId, { client });
        const refreshedEnrollment = rawEnrollment ? mapEnrollment(rawEnrollment) : null;
        const [completionState, worksheetProgress, worksheetPacketSummary] = refreshedEnrollment
            ? await readOnConnection(client, [
                () => getLevelCompletionState(refreshedEnrollment, client),
                () => getWorksheetProgress(refreshedEnrollment, client),
                () => getWorksheetPacketSummary(refreshedEnrollment, client)
            ])
            : [null, null, null];
        const gradeSyncStatus = refreshedEnrollment
            ? computeGradeSyncStatus({
                subjectCode: refreshedEnrollment.subjectCode,
                schoolGradeClass: refreshedEnrollment.schoolGradeClass,
                currentLevelCode: refreshedEnrollment.currentLevelCode,
                progressPercent: worksheetProgress?.main?.percent
            })
            : null;

        const response = {
            success: true,
            entry: updatedResult.rows[0] ? mapHistoryRow(updatedResult.rows[0]) : null,
            worksheetUsedId: normalizedWorksheetUsedId,
            completionState,
            worksheetProgress,
            gradeSyncStatus,
            worksheetPacketSummary
        };
        await client.query("COMMIT");
        return response;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}
