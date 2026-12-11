import assert from 'node:assert/strict';
import {test} from 'node:test';
import {controlFixture} from './support/controlFixture.js';

const historicalAddresses = [
  {zipcode:'53000',province:'อุตรดิตถ์',district:'เมืองอุตรดิตถ์',subdistrict:'ท่าอิฐ'},
  {zipcode:'53000',province:'อุตรดิตถ์',district:'เมืองอุตรดิตถ์',subdistrict:'ท่าเสา'},
  {zipcode:'54000',province:'แพร่',district:'เมืองแพร่',subdistrict:'ในเวียง'}
];
const copied = {studentId:99,displayName:'Synthetic address source',addressZipcode:'65000',addressProvince:'พิษณุโลก',
  addressDistrict:'เมืองพิษณุโลก',addressSubdistrict:'ในเมือง',addressNumber:'9/1',addressVillage:'หมู่บ้านตัวอย่าง',
  addressAlley:'ซอยตัวอย่าง',addressRoad:'ถนนตัวอย่าง',remark:'Synthetic copy only'};
const ksisStudent = {firstName:'Synthetic',lastName:'Preview',birthDate:'2018-01-02',gender:'ชาย',grade:'PK3',
  schoolName:'Synthetic school',mobile:'0900000000',addressZipcode:'83000',addressProvince:'ภูเก็ต',
  addressDistrict:'เมืองภูเก็ต',addressSubdistrict:'ตลาดใหญ่',addressNumber:'20'};

async function fixture(embedded,{emptyHints=false,ksisZipcode='83000'}={}) {
  const addresses=emptyHints?[]:historicalAddresses,created=[];
  const masters={prefixes:[{id:1,name:'ด.ช.'}],genders:[{id:1,name:'ชาย'}],grades:[{id:1,label:'เตรียมอ. (PK3)'}],
    subjects:[],statuses:[],levels:[],worksheets:[],schedules:[],dtMasters:[],addressRows:[],
    studentHints:{addresses,provinces:addresses.map(row=>row.province)}};
  const f=await controlFixture('student-manager',async(req,res)=>{
    if(req.path==='/students/masters')res.json({masters});
    else if(req.path==='/students/search')res.json({rows:req.query.query==='copy-fixture'?[copied]:created});
    else if(req.path==='/students/duplicate')res.json({duplicate:null});
    else if(req.path==='/students/99')res.json({student:copied,enrollments:[]});
    else if(req.path==='/students/ksis/preview')res.json({student:{...ksisStudent,addressZipcode:ksisZipcode}});
    else if(req.path==='/students'&&req.method==='POST') {
      const student={studentId:900,...req.body,displayName:`${req.body.firstName} ${req.body.lastName}`};
      created.push(student);res.json({student,enrollments:[]});
    } else return false;
    return true;
  },{embedded});
  await f.page.locator('#addStudentModal:not(.hidden)').waitFor();
  return {...f,created,form:f.page.locator('#addStudentForm'),studentWrites:()=>f.writes().filter(row=>row.path==='/students')};
}
async function fillRequired(form) {
  for(const [name,value] of Object.entries({firstName:'Synthetic',lastName:'New address',nickname:'Fixture',birthDate:'2018-01-02',
    schoolName:'Synthetic school',mobile:'0900000000'}))await form.locator(`[name=${name}]`).fill(value);
  await form.locator('[name=schoolGradeId]').selectOption('1');
}
async function assertAddress(form,expected) {
  for(const [name,value] of Object.entries(expected))assert.equal(await form.locator(`[name=${name}]`).inputValue(),value,name);
}
async function preview(f) {
  await f.page.locator('#ksisStudentUrl').fill('https://kao.ksis.kumon.com/kth/#/student/11111111-1111-4111-8111-111111111111');
  await f.page.locator('#ksisPreviewButton').click();await f.page.locator('#ksisPreview table').waitFor();
}

for(const embedded of [false,true]) {
  const platform=embedded?'desktop':'browser',ui={skip:process.env.TEST_BROWSER_UI!=='1',timeout:40000};
  test(`New province, district and subdistrict remain editable and save only on explicit valid submit (${platform})`,ui,async()=>{
    const f=await fixture(embedded);
    try {
      const {form,page}=f;
      for(const name of ['addressProvince','addressDistrict','addressSubdistrict'])assert.equal(await form.locator(`[name=${name}]`).evaluate(field=>field.tagName),'INPUT');
      await fillRequired(form);
      const address={addressProvince:'เชียงใหม่',addressDistrict:'เมืองเชียงใหม่',addressSubdistrict:'สุเทพ',addressZipcode:'50000'};
      // Enter the postcode last; suggestions must not erase already typed text.
      for(const [name,value] of Object.entries(address))await form.locator(`[name=${name}]`).fill(value);
      await form.locator('[name=addressProvince]').press('Tab');
      await assertAddress(form,address);assert.equal(f.studentWrites().length,0);
      await form.locator('[name=addressZipcode]').fill('1234');await page.locator('#addStudentSave').click();
      await page.locator('#addStudentMessage.is-error').waitFor();assert.equal(f.studentWrites().length,0);
      await assertAddress(form,{...address,addressZipcode:'1234'});
      await form.locator('[name=addressZipcode]').fill('50000');
      await form.locator('[name=addressProvince]').fill('');await page.locator('#addStudentSave').click();
      await page.waitForFunction(()=>document.getElementById('addStudentMessage').textContent.includes('กรุณากรอกจังหวัด'));
      assert.equal(f.studentWrites().length,0);
      await assertAddress(form,{...address,addressProvince:''});
      await form.locator('[name=addressProvince]').fill('เชียงใหม่');
      await page.locator('#addStudentSave').click();
      await page.waitForFunction(()=>document.getElementById('addStudentModal').classList.contains('hidden')).catch(async error=>{
        error.message+=`\nFixture validation: ${await page.locator('#addStudentMessage').textContent()}\n${JSON.stringify(f.errors)}`;
        throw error;
      });
      assert.equal(f.studentWrites().length,1);assert.equal(f.created.length,1);
      for(const [name,value] of Object.entries(address))assert.equal(f.created[0][name],value);
      assert.deepEqual(f.errors,[]);
    } finally {await f.close();}
  });
  test(`Historical postcode suggestions still work and never replace a manually entered province (${platform})`,ui,async()=>{
    const f=await fixture(embedded);
    try {
      const {form,page}=f;
      await form.locator('[name=addressZipcode]').fill('53000');
      await assertAddress(form,{addressProvince:'อุตรดิตถ์'});
      assert.deepEqual(await page.locator('#districtHints option').evaluateAll(options=>options.map(option=>option.value)),['เมืองอุตรดิตถ์']);
      await form.locator('[name=addressDistrict]').fill('เมืองอุตรดิตถ์');
      assert.equal(await page.locator('#subdistrictHints option').count(),2);
      await form.locator('[name=addressZipcode]').fill('54000');
      await assertAddress(form,{addressProvince:'แพร่',addressDistrict:'เมืองอุตรดิตถ์'});
      await form.locator('[name=addressProvince]').fill('จังหวัดที่กรอกเอง');
      await form.locator('[name=addressZipcode]').fill('53000');
      await assertAddress(form,{addressProvince:'จังหวัดที่กรอกเอง'});
      assert.equal(f.studentWrites().length,0);assert.deepEqual(f.errors,[]);
    } finally {await f.close();}
  });
  test(`An empty center address history accepts new addresses without fetching an outside service (${platform})`,ui,async()=>{
    const f=await fixture(embedded,{emptyHints:true});
    try {
      const values={addressZipcode:'50000',addressProvince:'จังหวัดใหม่',addressDistrict:'อำเภอใหม่',addressSubdistrict:'ตำบลใหม่'};
      for(const [name,value] of Object.entries(values))await f.form.locator(`[name=${name}]`).fill(value);
      await assertAddress(f.form,values);
      assert.equal(f.studentWrites().length,0);assert.deepEqual(f.errors,[]);
    } finally {await f.close();}
  });
  test(`Copying an address absent from history preserves all fields, and reopening the form starts empty (${platform})`,ui,async()=>{
    const f=await fixture(embedded);
    try {
      const {page,form}=f;
      await page.locator('#copyAddressSearch').fill('copy-fixture');await page.locator('#copyAddressSearchButton').click();
      await page.locator('#copyAddressStudentSelect').selectOption('99');await page.locator('#copyAddressApplyButton').click();
      await page.waitForFunction(()=>document.querySelector('#addStudentForm [name=addressNumber]').value==='9/1');
      const address=Object.fromEntries(Object.entries(copied).filter(([key])=>key.startsWith('address')||key==='remark'));
      await assertAddress(form,address);assert.equal(f.studentWrites().length,0);
      await form.locator('[name=addressNumber]').fill('10/1');await assertAddress(form,{...address,addressNumber:'10/1'});
      await form.locator('[name=addressZipcode]').fill('53000');
      await assertAddress(form,{...address,addressNumber:'10/1',addressZipcode:'53000'});
      await page.locator('#addStudentCancel').click();await page.locator('#newStudentButton').click();
      await assertAddress(form,Object.fromEntries(Object.keys(address).map(key=>[key,''])));
      assert.equal(f.studentWrites().length,0);assert.deepEqual(f.errors,[]);
    } finally {await f.close();}
  });
  for(const partial of [false,true])test(`KSIS ${partial?'selected':'complete'} address import accepts values absent from history without saving a student (${platform})`,ui,async()=>{
    const f=await fixture(embedded);
    try {
      const {page,form}=f;
      const local={addressZipcode:'50000',addressProvince:'เชียงใหม่',addressDistrict:'เมืองเชียงใหม่',addressSubdistrict:'สุเทพ'};
      if(partial)for(const [name,value]of Object.entries(local))await form.locator(`[name=${name}]`).fill(value);
      await preview(f);
      assert.equal(f.studentWrites().length,0);
      if(partial)await page.locator('#ksisPreview input:checked').evaluateAll(inputs=>{for(const input of inputs)input.checked=false;});
      if(partial)for(const label of ['จังหวัด','อำเภอ'])await page.getByRole('checkbox',{name:label,exact:true}).check();
      await page.locator('#ksisApplyButton').click();if(partial)await f.choose(true);
      await page.waitForFunction(()=>document.querySelector('#addStudentForm [name=addressProvince]').value==='ภูเก็ต');
      await assertAddress(form,partial?{...local,addressProvince:'ภูเก็ต',addressDistrict:'เมืองภูเก็ต'}:
        {addressZipcode:'83000',addressProvince:'ภูเก็ต',addressDistrict:'เมืองภูเก็ต',addressSubdistrict:'ตลาดใหญ่'});
      await form.locator('[name=addressZipcode]').fill('53000');
      await assertAddress(form,{addressZipcode:'53000',addressProvince:'ภูเก็ต',addressDistrict:'เมืองภูเก็ต',
        addressSubdistrict:partial?'สุเทพ':'ตลาดใหญ่'});
      assert.equal(f.studentWrites().length,0);assert.deepEqual(f.errors,[]);
    } finally {await f.close();}
  });
  test(`Importing only a KSIS postcode does not fill unchecked address fields (${platform})`,ui,async()=>{
    const f=await fixture(embedded,{ksisZipcode:'53000'});
    try {
      const {page,form}=f;
      await preview(f);
      await page.locator('#ksisPreview input:checked').evaluateAll(inputs=>{for(const input of inputs)input.checked=false;});
      await page.getByRole('checkbox',{name:'รหัสไปรษณีย์',exact:true}).check();
      await page.locator('#ksisApplyButton').click();
      await page.waitForFunction(()=>document.querySelector('#addStudentForm [name=addressZipcode]').value==='53000');
      await assertAddress(form,{addressZipcode:'53000',addressProvince:'',addressDistrict:'',addressSubdistrict:''});
      assert.equal(f.studentWrites().length,0);assert.deepEqual(f.errors,[]);
    } finally {await f.close();}
  });
}
