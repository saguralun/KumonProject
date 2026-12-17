import express from "express";
import { createSendError } from "./routeErrorHandler.js";
import {
    WORKSHEET_PATTERNS,
    completeWorksheetLevelWithoutAt,
    completeZunLevel,
    deleteWorksheetEntry,
    cancelProcessedWorksheetEntry,
    previewWorksheetCancellation,
    getEnrollmentContext,
    getHistory,
    getIncompleteWorksheetStudents,
    getWorksheetMonthSummary,
    receiveCd,
    saveAtCompletion,
    saveWorksheetEntries,
    searchEnrollments,
    updateWorksheetEntryDate,
    updateWorksheetEntryNumber
} from "../services/worksheetService.js";
import { listWorksheetAdjustments } from '../services/worksheetAdjustmentLog.js';

const router = express.Router();

const sendError = createSendError("Unexpected worksheet error");
const adjustmentActor = req => {
    const user=req.session?.user;
    return {userId:user?.userId ?? null,name:user?.displayName || user?.username || user?.role || 'Guest',role:user?.role || 'guest'};
};

router.get('/enrollments/:enrollmentId/adjustments',async(req,res)=>{
    try {res.set('Cache-Control','no-store').json(await listWorksheetAdjustments(req.params.enrollmentId));}
    catch(error){sendError(res,error);}
});
router.get('/entries/:worksheetUsedId/cancel-preview',async(req,res)=>{
    try {res.set('Cache-Control','no-store').json(await previewWorksheetCancellation({worksheetUsedId:req.params.worksheetUsedId,enrollmentId:req.query.enrollmentId}));}
    catch(error){sendError(res,error);}
});
router.post('/entries/:worksheetUsedId/cancel',async(req,res)=>{
    try {res.json(await cancelProcessedWorksheetEntry({worksheetUsedId:req.params.worksheetUsedId,
        enrollmentId:req.body?.enrollmentId,expected:req.body?.expected,reason:req.body?.reason,actor:adjustmentActor(req)}));}
    catch(error){sendError(res,error);}
});

router.get("/patterns", (req, res) => {
    res.json({
        success: true,
        patterns: WORKSHEET_PATTERNS
    });
});

router.get("/search", async (req, res) => {
    try {
        const rows = await searchEnrollments({
            query: req.query.query,
            mode: req.query.mode,
            subject: req.query.subject,
            limit: req.query.limit
        });

        res.json({
            success: true,
            rows
        });
    } catch (error) {
        sendError(res, error);
    }
});

router.get("/incomplete-ws", async (req, res) => {
    try {
        res.json({
            success: true,
            ...(await getIncompleteWorksheetStudents({
                regularPage: Number(req.query.regularPage) || 1,
                kcPage: Number(req.query.kcPage) || 1
            }))
        });
    } catch (error) {
        sendError(res, error);
    }
});

router.get("/enrollments/:enrollmentId/context", async (req, res) => {
    try {
        const context = await getEnrollmentContext(
            req.params.enrollmentId,
            req.query.historyLimit
        );

        res.json({
            success: true,
            ...context
        });
    } catch (error) {
        sendError(res, error);
    }
});

router.get("/enrollments/:enrollmentId/history", async (req, res) => {
    try {
        const [history, worksheetMonthSummary] = await Promise.all([
            getHistory(
                req.params.enrollmentId,
                req.query.limit
            ),
            getWorksheetMonthSummary({
                enrollmentId: req.params.enrollmentId,
                billingDate: req.query.billingDate,
                billingMonth: req.query.billingMonth,
                billingYear: req.query.billingYear
            })
        ]);

        res.json({
            success: true,
            history,
            worksheetMonthSummary
        });
    } catch (error) {
        sendError(res, error);
    }
});

router.get("/enrollments/:enrollmentId/worksheet-summary", async (req, res) => {
    try {
        const worksheetMonthSummary = await getWorksheetMonthSummary({
            enrollmentId: req.params.enrollmentId,
            billingDate: req.query.billingDate,
            billingMonth: req.query.billingMonth,
            billingYear: req.query.billingYear
        });

        res.json({
            success: true,
            worksheetMonthSummary
        });
    } catch (error) {
        sendError(res, error);
    }
});

router.post("/entries", async (req, res) => {
    try {
        const result = await saveWorksheetEntries(req.body);

        res.json(result);
    } catch (error) {
        sendError(res, error);
    }
});

router.post("/at-completion", async (req, res) => {
    try {
        const result = await saveAtCompletion(req.body);

        res.json(result);
    } catch (error) {
        sendError(res, error);
    }
});

router.post("/zun-completion", async (req, res) => {
    try {
        const result = await completeZunLevel(req.body);

        res.json(result);
    } catch (error) {
        sendError(res, error);
    }
});

router.post("/level-completion", async (req, res) => {
    try {
        const result = await completeWorksheetLevelWithoutAt(req.body);

        res.json(result);
    } catch (error) {
        sendError(res, error);
    }
});

router.post("/cd/receive", async (req, res) => {
    try {
        const result = await receiveCd(req.body);

        res.json(result);
    } catch (error) {
        sendError(res, error);
    }
});

router.delete("/entries/:worksheetUsedId", async (req, res) => {
    try {
        const result = await deleteWorksheetEntry({
            worksheetUsedId: req.params.worksheetUsedId,
            enrollmentId: req.body?.enrollmentId
        });

        res.json(result);
    } catch (error) {
        sendError(res, error);
    }
});

router.patch("/entries/:worksheetUsedId/date", async (req, res) => {
    try {
        const result = await updateWorksheetEntryDate({
            worksheetUsedId: req.params.worksheetUsedId,
            enrollmentId: req.body?.enrollmentId,
            worksheetDate: req.body?.worksheetDate,
            expected: req.body?.expected,
            actor: adjustmentActor(req)
        });

        res.json(result);
    } catch (error) {
        sendError(res, error);
    }
});

router.patch("/entries/:worksheetUsedId/number", async (req, res) => {
    try {
        res.json(await updateWorksheetEntryNumber({
            worksheetUsedId: req.params.worksheetUsedId,
            enrollmentId: req.body?.enrollmentId,
            worksheetNo: req.body?.worksheetNo,
            expectedWorksheetMasterId: req.body?.expectedWorksheetMasterId,
            expectedActualWorksheetNo: req.body?.expectedActualWorksheetNo
        }));
    } catch (error) { sendError(res, error); }
});

export default router;
