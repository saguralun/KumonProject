import express from "express";
import { createSendError } from "./routeErrorHandler.js";
import { requireStaff } from "../middleware/auth.js";
import { handleKsisDraft, requireLocalKsis } from "./ksisRoutes.js";
import {
    buildEventSummaryReport,
    buildMonthlyReport,
    buildLevelSummaryReport,
    EVENT_SUMMARY_COLUMNS,
    REPORT_COLUMNS
} from "../services/reportService.js";
import { buildParentMeetingReport, getLatestBillingPeriod } from "../services/parentMeetingReportService.js";
import { buildParentMeetingWorkbook } from "../services/excelExportService.js";

const router = express.Router();

const sendError = createSendError("Unexpected report error");

// Keep already-open clients working while the UI moves to its own page.
router.post("/ksis-draft/:action", requireStaff, requireLocalKsis, handleKsisDraft);

router.get("/latest-period", async (req, res) => {
    try {
        const period = await getLatestBillingPeriod();
        res.setHeader("Cache-Control", "no-store");
        res.json({
            success: true,
            month: period?.month ?? null,
            year: period?.year ?? null
        });
    } catch (error) {
        sendError(res, error);
    }
});

router.get("/parent-meeting-export", async (req, res) => {
    try {
        const report = await buildParentMeetingReport({
            month: req.query.month,
            year: req.query.year
        });

        if (!report.rows.length) {
            res.setHeader("Cache-Control", "no-store");
            res.status(404).json({
                success: false,
                error: "ไม่พบข้อมูลเด็กที่มีบิลในเดือน/ปีที่เลือก"
            });
            return;
        }

        const workbook = await buildParentMeetingWorkbook({ rows: report.rows });
        const filename = `kumon-parent-meeting-${report.year}-${String(report.month).padStart(2, "0")}.xlsx`;
        res.setHeader(
            "Content-Type",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.setHeader("Cache-Control", "no-store");
        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        if (!res.headersSent) {
            sendError(res, error);
        } else {
            res.end();
        }
    }
});

router.get("/monthly", async (req, res) => {
    try {
        const rows = await buildMonthlyReport({
            month: req.query.month,
            year: req.query.year
        });

        res.json({
            success: true,
            columns: REPORT_COLUMNS,
            rows
        });
    } catch (error) {
        sendError(res, error);
    }
});

router.get("/level-summary", async (req, res) => {
    try {
        const subjects = await buildLevelSummaryReport({ month: req.query.month, year: req.query.year });
        res.json({ success: true, subjects });
    } catch (error) {
        sendError(res, error);
    }
});

router.get("/event-summary", async (req, res) => {
    try {
        const rows = await buildEventSummaryReport({
            month: req.query.month,
            year: req.query.year
        });

        res.json({
            success: true,
            columns: EVENT_SUMMARY_COLUMNS,
            rows
        });
    } catch (error) {
        sendError(res, error);
    }
});

export default router;
