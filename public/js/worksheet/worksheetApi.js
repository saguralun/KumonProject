// From httpUtil.js — a plain classic script loaded before this module
// graph (see worksheet.html), read here as an ambient global.

export const worksheetApi = {
    async searchEnrollments({
        query,
        subject,
        limit = 20
    }) {
        const params = new URLSearchParams({
            query: query || "",
            // Older running servers still need name mode until restart.
            // Numeric input stays unified so digit-containing names remain searchable.
            mode: !query || /^\s*#?\s*\d+\s*$/.test(query) ? 'all' : 'name',
            subject: subject || "ALL",
            limit: String(limit)
        });

        return requestJson(`/api/worksheet/search?${params.toString()}`);
    },

    async getEnrollmentContext(enrollmentId, historyLimit = 20) {
        const params = new URLSearchParams({
            historyLimit: String(historyLimit)
        });

        return requestJson(
            `/api/worksheet/enrollments/${encodeURIComponent(enrollmentId)}/context?${params.toString()}`
        );
    },

    async getHistory(enrollmentId, limit = 30, {
        billingDate
    } = {}) {
        const params = new URLSearchParams({
            limit: String(limit)
        });

        if (billingDate) {
            params.set("billingDate", billingDate);
        }

        return requestJson(
            `/api/worksheet/enrollments/${encodeURIComponent(enrollmentId)}/history?${params.toString()}`
        );
    },

    async getWorksheetSummary(enrollmentId, {
        billingDate,
        billingMonth,
        billingYear
    } = {}) {
        const params = new URLSearchParams();

        if (billingDate) {
            params.set("billingDate", billingDate);
        }

        if (billingMonth) {
            params.set("billingMonth", String(billingMonth));
        }

        if (billingYear) {
            params.set("billingYear", String(billingYear));
        }

        return requestJson(
            `/api/worksheet/enrollments/${encodeURIComponent(enrollmentId)}/worksheet-summary?${params.toString()}`
        );
    },

    async getIncompleteWorksheets({ regularPage = 1, kcPage = 1 } = {}) {
        const params = new URLSearchParams({
            regularPage: String(regularPage),
            kcPage: String(kcPage)
        });

        return requestJson(`/api/worksheet/incomplete-ws?${params.toString()}`);
    },

    async saveEntries(payload) {
        return requestJson("/api/worksheet/entries", {
            method: "POST",
            body: JSON.stringify(payload)
        });
    },

    async saveAtCompletion(payload) {
        return requestJson("/api/worksheet/at-completion", {
            method: "POST",
            body: JSON.stringify(payload)
        });
    },

    async completeZunLevel(payload) {
        return requestJson("/api/worksheet/zun-completion", {
            method: "POST",
            body: JSON.stringify(payload)
        });
    },

    async completeWorksheetLevel(payload) {
        return requestJson("/api/worksheet/level-completion", {
            method: "POST",
            body: JSON.stringify(payload)
        });
    },

    async receiveCd(payload) {
        return requestJson("/api/worksheet/cd/receive", {
            method: "POST",
            body: JSON.stringify(payload)
        });
    },

    async deleteEntry({
        enrollmentId,
        worksheetUsedId
    }) {
        return requestJson(
            `/api/worksheet/entries/${encodeURIComponent(worksheetUsedId)}`,
            {
                method: "DELETE",
                body: JSON.stringify({ enrollmentId })
            }
        );
    },

    async updateEntryNumber(payload) {
        const { worksheetUsedId, ...body } = payload;
        return requestJson(`/api/worksheet/entries/${encodeURIComponent(worksheetUsedId)}/number`, {
            method: "PATCH", body: JSON.stringify(body)
        });
    },

    async cancellationPreview(enrollmentId,worksheetUsedId) {
        return requestJson(`/api/worksheet/entries/${encodeURIComponent(worksheetUsedId)}/cancel-preview?enrollmentId=${encodeURIComponent(enrollmentId)}`);
    },
    async cancelProcessedEntry(payload) {
        const {worksheetUsedId,...body}=payload;
        return requestJson(`/api/worksheet/entries/${encodeURIComponent(worksheetUsedId)}/cancel`,{method:'POST',body:JSON.stringify(body)});
    },
    async getAdjustments(enrollmentId) {
        return requestJson(`/api/worksheet/enrollments/${encodeURIComponent(enrollmentId)}/adjustments`);
    },

    async updateEntryDate({
        enrollmentId,
        worksheetUsedId,
        worksheetDate,
        expected
    }) {
        return requestJson(
            `/api/worksheet/entries/${encodeURIComponent(worksheetUsedId)}/date`,
            {
                method: "PATCH",
                body: JSON.stringify({
                    enrollmentId,
                    worksheetDate,
                    ...(expected ? {expected} : {})
                })
            }
        );
    }
};
