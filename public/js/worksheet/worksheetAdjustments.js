import { escapeHtml,formatDateDisplay } from './worksheetInput.js';
import { worksheetApi } from './worksheetApi.js';

export function worksheetEntrySnapshot(row) {
    return {worksheetMasterId:Number(row.worksheetMasterId),actualWorksheetNo:Number(row.actualWorksheetNo),
        worksheetDate:row.worksheetDate,cpws:row.cpws,isStockProcessed:row.isStockProcessed,createdAt:row.createdAt || null};
}

export function confirmWorksheetCancellation(preview) {
    const dialog=document.getElementById('wsCancelDialog');
    if(dialog.open)return Promise.resolve(null);
    const row=preview.entry;
    document.getElementById('wsCancelDescription').textContent=`${row.worksheetLabel} • ${formatDateDisplay(row.worksheetDate)} • WS #${row.worksheetUsedId}`;
    document.getElementById('wsCancelEffect').textContent=preview.canCancel
        ? preview.stockReturned ? 'ยกเลิกรายการนี้ และคืนสต็อกชุดเดิม 1 ชุดทันที ไม่ต้องตัดหรือคืนซ้ำอีกหน้า'
            : 'ยกเลิกรายการ auto นี้ สต็อกไม่เพิ่ม เพราะรายการนี้ไม่ได้ตัดสต็อกแยกไว้'
        : `${preview.blockedReason}\n${preview.continuations.map(item=>`WS #${item.worksheetUsedId} • ${formatDateDisplay(item.worksheetDate)}`).join('\n')}`;
    const reason=document.getElementById('wsCancelReason'),accept=document.getElementById('wsCancelAccept');
    reason.value='กรอก WS ผิด';accept.disabled=!preview.canCancel;
    accept.textContent=preview.stockReturned?'ยืนยันยกเลิก / คืนสต็อก':'ยืนยันยกเลิกรายการ';
    dialog.returnValue='cancel';dialog.showModal();
    (preview.canCancel?accept:document.getElementById('wsCancelClose')).focus();
    return new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue==='confirm'?reason.value.trim():null),{once:true}));
}

let logRequest=0;
export async function openWorksheetAdjustments(enrollmentId) {
    if(!enrollmentId)return;
    const dialog=document.getElementById('wsAdjustmentsDialog'),body=document.getElementById('wsAdjustmentsBody');
    if(dialog.open)return;
    const request=++logRequest;
    body.textContent='กำลังโหลดประวัติการแก้ WS...';dialog.showModal();
    try {
        const data=await worksheetApi.getAdjustments(enrollmentId);
        if(request!==logRequest||!dialog.open)return;
        if(!data.rows?.length){body.textContent='ยังไม่มีประวัติการยกเลิกหรือแก้วันที่ WS ที่ตัดสต็อกแล้ว';return;}
        body.innerHTML=`<table class="history-table"><thead><tr><th>ทำเมื่อ / ผู้ใช้</th><th>WS เดิม</th><th>การแก้ไข</th><th>คืนสต็อก</th><th>เหตุผล</th></tr></thead><tbody>${data.rows.map(row=>{
            const before=row.before_record,after=row.after_record;
            const when=new Date(row.created_at).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'});
            return `<tr><td>${escapeHtml(when)}<br>${escapeHtml(row.actor?.name || '—')}</td>
                <td>#${escapeHtml(row.worksheet_used_id)} • ${escapeHtml(before.level_code || '')}${escapeHtml(before.actual_worksheet_no)}<br>${escapeHtml(formatDateDisplay(before.worksheet_date))}</td>
                <td>${row.operation==='cancel'?'ยกเลิกรายการ':`แก้วันที่ → ${escapeHtml(formatDateDisplay(after?.worksheet_date))}`}</td>
                <td>${Number(row.stock_returned)} ชุด</td><td>${escapeHtml(row.reason)}</td></tr>`;
        }).join('')}</tbody></table>`;
    }catch(error){if(dialog.open&&request===logRequest)body.textContent=error.message;}
}

export function bindWorksheetAdjustmentDialogs() {
    document.getElementById('wsCancelClose').addEventListener('click',()=>document.getElementById('wsCancelDialog').close('cancel'));
    document.getElementById('wsAdjustmentsClose').addEventListener('click',()=>document.getElementById('wsAdjustmentsDialog').close());
    document.getElementById('wsAdjustmentsDialog').addEventListener('close',()=>{logRequest++;});
}
