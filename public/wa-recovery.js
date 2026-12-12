export function mountRecovery(form,hi=false){
  const panel=document.createElement('details');
  const t=(en,hindi)=>hi?hindi:en;
  panel.innerHTML=`
    <summary style="cursor:pointer;padding:12px 0">${t('Admin • WhatsApp OTP / Forgot password','प्रशासक • व्हाट्सऐप कोड / पासवर्ड भूल गए?')}</summary>
    <label>${t('Emergency access','आपातकालीन प्रवेश')}
      <select><option value="login">${t('Sign in once','कोड से लॉगिन')}</option>
      <option value="reset">${t('Reset password','पासवर्ड बदलें')}</option></select>
    </label>
    <button type="button" class="primary">${t('Send WhatsApp code','व्हाट्सऐप कोड भेजें')}</button>
    <p role="status" aria-live="polite"></p>
    <div hidden>
      <label>${t('6-digit code','6 अंकों का कोड')}<input inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
      <div hidden>
        <label>${t('New password (8–20 characters)','नया पासवर्ड (8–20 अक्षर)')}<input type="password" maxlength="20" autocomplete="new-password"></label>
        <label>${t('Repeat password','दोबारा पासवर्ड भरें')}<input type="password" maxlength="20" autocomplete="new-password"></label>
      </div>
      <button type="button" class="primary">${t('Verify and continue','सत्यापित करें')}</button>
    </div>`;
  form.append(panel);
  const [send,verify]=panel.querySelectorAll('button');
  const [otp,password,confirm]=panel.querySelectorAll('input');
  const [fields,reset]=panel.querySelectorAll('div');
  const mode=panel.querySelector('select'), status=panel.querySelector('p');
  let next=0;
  function clear(){
    fields.hidden=true;
    otp.value=password.value=confirm.value=status.textContent='';
  }
  mode.onchange=clear;
  panel.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&e.target.tagName==='INPUT'){e.preventDefault();verify.click()}
  });
  async function run(action){
    const purpose=mode.value;
    if(form.querySelector('[name=account]')?.value==='reception'||!['','admin'].includes((form.querySelector('[name=username]')?.value||'').trim().toLowerCase())){
      status.textContent='Select the administrator account first.';return;
    }
    if(action==='send'&&next>Date.now()){
      status.textContent=t('Wait 60 seconds before resending.','दोबारा भेजने से पहले 60 सेकंड रुकें।');return;
    }
    if(action==='verify'&&purpose==='reset'&&password.value!==confirm.value){
      status.textContent=t('Passwords do not match.','दोनों पासवर्ड अलग हैं।');return;
    }
    send.disabled=verify.disabled=mode.disabled=true;
    status.textContent=t('Please wait…','कृपया रुकें…');
    try{
      const body={action,purpose};
      if(action==='verify'){
        body.code=otp.value.trim();
        if(purpose==='reset')body.password=password.value;
      }
      const response=await fetch('/api/wa-recovery',{method:'POST',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(body)});
      const data=await response.json().catch(()=>null);
      if(!data || (response.ok && data.ok!==true)){
        throw Error('सर्वर से सही जवाब नहीं मिला (HTTP '+response.status+'). यदि कोड मिला है तो यहीं दर्ज करें।');
      }
      if(!response.ok)throw Error(data.error||t('Try again.','फिर प्रयास करें।'));
      if(action==='send'){
        clear();next=Date.now()+60000;fields.hidden=false;reset.hidden=purpose!=='reset';
        status.textContent=t('Check the registered WhatsApp number. Valid for 5 minutes.','पंजीकृत व्हाट्सऐप नंबर देखें। कोड 5 मिनट तक मान्य है।');
        otp.focus();
      }else if(purpose==='reset'){
        clear();form.reset();
        status.textContent=t('Password updated. Sign in with your new password.','पासवर्ड बदल गया। नए पासवर्ड से लॉगिन करें।');
      }else{
        if(data.token)sessionStorage.setItem('mv_token',data.token);
        location.reload();
      }
    }catch(e){
      if(action==='send'){
        fields.hidden=false;
        reset.hidden=purpose!=='reset';
      }
      status.textContent=e instanceof TypeError?'सर्वर से संपर्क नहीं हुआ। इंटरनेट जाँचें।':e.message;
    }
    finally{send.disabled=verify.disabled=mode.disabled=false}
  }
  send.onclick=()=>run('send');
  verify.onclick=()=>run('verify');
}
