import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlFixture } from './support/controlFixture.js';

async function fixture(embedded, role, unpaidEnrollmentId = 20) {
    const student = {studentId:1,firstName:'Synthetic',lastName:'Partial',displayName:'Synthetic Partial',prefixId:1};
    const status = role === 'instructor' ? 'R' : 'C';
    const subjects = [{id:1,code:'ME',name:'Math'},{id:2,code:'EFL',name:'English'}];
    const enrollments = subjects.map(subject=>({enrollmentId:subject.id*10,subjectId:subject.id,subjectCode:subject.code,
        currentLevelMasterId:subject.id,currentLevelCode:'A',startingWorksheetMasterId:subject.id,
        enStartDate:'2026-01-01',currentStatusGroup1Id:subject.id===2&&status==='R'?2:1,statusGroup1Code:subject.id===2?status:'C'}));
    const masters = {prefixes:[{id:1,name:'Mr'}],genders:[],grades:[],subjects,
        statuses:[{id:1,group:1,code:'C',name:'Continue'},{id:2,group:1,code:'R',name:'Resumed'}],
        levels:subjects.map(subject=>({id:subject.id,subjectId:subject.id,code:'A',type:1})),
        worksheets:subjects.map(subject=>({id:subject.id,levelMasterId:subject.id,worksheetNo:1})),
        schedules:[],dtMasters:[],studentHints:{},addressRows:[]};
    const details = subjects.map(subject=>({enrollmentId:subject.id*10,subjectCode:subject.code,currentLevelCode:'A',
        tuitionFee:1700,netAmount:1700,isPaid:subject.id===1,isSelected:subject.id===2}));
    const f=await controlFixture('payment',async(req,res)=>{
        if(req.path==='/students/masters')res.json({masters});
        else if(req.path==='/students/search')res.json({rows:[student]});
        else if(req.path==='/students/1')res.json({student,enrollments});
        else if(req.path==='/payment/printer-status')res.json({supported:true,connected:true,printerName:'Synthetic sink'});
        else if(req.path==='/payment/status') {
            const rows=[{studentId:1,studentName:student.displayName,sourceEnrollmentId:10,unpaidEnrollmentId,
                subjects:'ME #10 A paid, EFL #20 A',paymentState:'partial',isPaid:false,isPartial:true,
                unpaidNetAmount:1700,netAmount:1700,billingId:77},
                {studentId:2,studentName:'Paid fixture',sourceEnrollmentId:30,unpaidEnrollmentId:null,
                    subjects:'ME #30 A paid',paymentState:'paid',isPaid:true,isPartial:false,netAmount:1700,billingId:78}];
            res.json({summary:{totalStudents:2,partialStudents:1,paidStudents:1},
                rows:req.query.status==='all'?rows:rows.filter(row=>row.paymentState===req.query.status)});
        } else if(req.path==='/payment/receipt/preview')res.json({paymentMethods:[{paymentMethodId:1,paymentMethodName:'Cash'}],
            receipt:{studentId:1,studentName:student.displayName,receiptBook:1,receiptNo:8,billingId:null,partiallyPaid:true,
                paymentMethodId:1,paymentMethodName:'Cash',billingDate:'2026-12-14',billingMonth:12,billingYear:2026,
                details,receiptDetails:[details[1]],totalAmount:1700,netAmount:1700}});
        else return false;
        return true;
    },{embedded,role});
    return {...f,student,enrollments};
}

for(const embedded of [false,true]) {
    const platform=embedded?'desktop':'browser',options={skip:process.env.TEST_BROWSER_UI!=='1',timeout:30000};
    for(const role of ['admin','instructor','guest'])test(`Partial payment status targets its unpaid subject and preserves payment actions (${role}, ${platform})`,options,async()=>{
        const f=await fixture(embedded,role);
        try {
            const {page}=f;
            await page.locator('[data-status-filter="partial"]').click();
            await page.locator('[data-receipt-row-index]').waitFor();
            const link=page.locator('.payment-unpaid-shortcut.is-partial');
            assert.equal(await link.count(),1);
            assert.equal(await link.innerText(),'จ่ายบางส่วน');
            const url=new URL(await link.getAttribute('href'),f.origin);
            assert.equal(url.searchParams.get('studentId'),'1');
            assert.equal(url.searchParams.get('enrollmentId'),'20','Never target the already-paid source enrollment #10');
            assert.equal(url.searchParams.get('focus'),'absent');
            assert.equal(await link.getAttribute('target'),null);
            if(role==='guest') {
                assert.equal(await link.isVisible(),false);
                assert.equal(await page.locator('.payment-unpaid-label.is-partial').isVisible(),true);
                assert.deepEqual(f.writes(),[]);return;
            }
            assert.equal(await link.isVisible(),true);
            await page.locator('[data-status-filter="all"]').click();
            await page.waitForFunction(()=>document.querySelectorAll('.payment-table tbody tr').length===2);
            assert.equal(await page.locator('.payment-unpaid-shortcut').count(),1,'Paid receipts have no Absent link');
            await page.getByRole('button',{name:'💵 รับเงินเพิ่ม',exact:true}).click();
            await page.locator('#receiptModal:not(.hidden)').waitFor();
            const preview=f.requests.find(request=>request.path==='/payment/receipt/preview');
            assert.equal(preview.body.enrollmentId,10,'Keep the receipt source/payload contract unchanged');
            assert.match(await page.locator('#receiptPaper .receipt-total').innerText(),/1,700/);
            await page.locator('#receiptClose').click();
            const writesBefore=f.writes().length;
            await link.click();await page.waitForURL('**/student-manager.html?**');
            await page.waitForFunction(()=>document.activeElement?.id==='enrollmentAbsentButton');
            assert.equal(await page.locator('#enrollmentForm [name=enrollmentId]').inputValue(),'20');
            assert.equal(await page.locator('#enrollmentTabs .active').getAttribute('data-enrollment-id'),'20');
            assert.equal(f.writes().length,writesBefore,'Navigation never pays, cancels or changes attendance');
            assert.equal(f.enrollments[1].statusGroup1Code,role==='instructor'?'R':'C');
            assert.deepEqual(f.errors,[]);
        } finally {await f.close();}
    });
    test(`A partial row missing a valid unpaid target never links to the paid source (${platform})`,options,async()=>{
        const f=await fixture(embedded,'admin',null);
        try {
            await f.page.locator('[data-status-filter="partial"]').click();
            await f.page.locator('[data-receipt-row-index]').waitFor();
            assert.equal(await f.page.locator('.payment-unpaid-shortcut').count(),0);
            assert.match(await f.page.locator('.payment-table tbody td:first-child').innerText(),/จ่ายบางส่วน/);
            assert.deepEqual(f.writes(),[]);assert.deepEqual(f.errors,[]);
        } finally {await f.close();}
    });
}
