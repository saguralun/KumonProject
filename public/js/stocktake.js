(() => {
  const el = id => document.getElementById(id);
  const today = new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Bangkok"});
  el("year").value = today.slice(0,4);
  el("period").value = today.slice(5,7) <= "06" ? "06" : "12";
  let payload, items;
  const dialog = el("stockConfirm");
  function reset() {
    if (dialog.open) dialog.close();
    payload = null;
    el("preview").hidden = true;
    el("message").textContent = "";
  }
  el("controls").onchange = reset;
  el("year").oninput = reset;
  function render() {
    const body = el("rows");
    body.replaceChildren();
    for (const item of items) {
      if (el("subject").value && item.code !== el("subject").value) continue;
      const delta = item.delta;
      if (!delta && el("diff").checked) continue;
      const row = body.insertRow();
      for (const value of [item.code+" / "+item.subject,item.level,item.packet,item.prior ?? "-",item.qty,item.deducted || "-",item.before,item.after])
        row.insertCell().textContent = value;
      const cell = row.insertCell();
      cell.textContent = delta > 0 ? "+" + delta : delta;
      cell.style.color = delta < 0 ? "#b93827" : "#087655";
    }
    if (!body.rows.length) body.insertRow().insertCell().textContent = "ไม่มีรายการตามตัวกรอง";
  }
  el("diff").onchange = el("subject").onchange = render;
  async function submit(save) {
    const controls = [...el("controls").elements,el("save")];
    controls.forEach(c=>c.disabled=true);
    el("message").scrollIntoView({block:"nearest"});
    el("save").textContent = save ? "กำลังบันทึก…" : "กำลังตรวจสอบ…";
    el("message").textContent = save ? "กำลังบันทึก" : "กำลังตรวจสอบ";
    let blocked = false;
    try {
      if (!save) {
        el("preview").hidden = true;
        const selected = [...el("files").files];
        if (selected.length > 4 || selected.some(f=>f.size>800000))
          throw Error("เลือกได้สูงสุด 4 ไฟล์ ไฟล์ละไม่เกิน 800 KB");
        const files = await Promise.all(selected.map(async file=>{
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = "";
          for (const byte of bytes) binary += String.fromCharCode(byte);
          return {name:file.name,data:btoa(binary)};
        }));
        payload = {files,date:el("year").value+"-"+el("period").value+"-21"};
      }
      const data = await requestJson("/api/stocktake",{method:"POST",body:JSON.stringify(payload)});
      if (save) {
        reset();
        el("files").value = "";
        el("message").textContent = "บันทึกสำเร็จ " + data.saved + " รายการ • " + el("summary").textContent;
        return;
      }
      items = data.items;
      el("save").textContent = items.some(i=>i.prior !== null) ? "แก้ไขยอดตรวจนับ" : "ยืนยันปรับยอด";
      payload.token = data.token;
      blocked = !!data.blocked;
      el("message").textContent = data.blocked;
      const codes = [...new Set(items.map(i=>i.code))];
      el("subject").replaceChildren(new Option("ทุกวิชา",""),...codes.map(c=>new Option(c,c)));
      el("summary").textContent = codes.join(", ") + " รวม " + items.length +
        " รายการ • เปลี่ยน " + items.filter(i=>i.delta).length +
        " รายการ • เว้นช่องว่าง " + data.blanks + " ช่อง • ยอดนับรวม " +
        items.reduce((sum,i)=>sum+i.qty,0).toLocaleString() + " ชุด" +
        " • หักที่ตัดล่วงหน้า " + items.reduce((n,i)=>n+i.deducted,0).toLocaleString() + " ชุด" +
        " • หลังปรับเฉพาะรายการในไฟล์ " + items.reduce((n,i)=>n+i.after,0).toLocaleString() + " ชุด" +
        (data.outside ? " • ตัดล่วงหน้านอกยอดนับ " + data.outside + " ชุด คงเดิม" : "");
      render();
      el("preview").hidden = false;
    } catch (error) {
      reset();
      el("message").textContent = error.message;
    } finally {
      controls.forEach(c=>c.disabled=false);
      el("save").disabled = blocked;
    }
  }
  el("controls").onsubmit = event => {
    event.preventDefault();
    submit(false);
  };
  el("save").onclick = () => {
    if (!payload?.token || el("save").disabled || dialog.open) return;
    el("confirmPeriod").textContent = "รอบ " + payload.date + " • บันทึกทุกไฟล์ รวมรายการที่ซ่อนด้วยตัวกรอง";
    el("confirmSummary").textContent = el("summary").textContent;
    dialog.showModal();
  };
  el("cancelSave").onclick = () => dialog.close();
  el("acceptSave").onclick = () => {
    if (!dialog.open || !payload?.token || el("save").disabled) return;
    dialog.close();
    submit(true);
  };
})();
