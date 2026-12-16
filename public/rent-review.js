const el=id=>document.getElementById(id);
const amount=()=>el('tenant').selectedIndex===0?'₹2,500':'₹3,000';
function view(id){
  for(const name of ['dues','confirm','receipt'])el(name).hidden=name!==id;
  el('due').textContent=amount();
  window.scrollTo(0,0);
}
el('tenant').onchange=()=>view('dues');
el('review').onclick=()=>{
  for(const box of document.querySelectorAll('.summary')){
    const tenant=document.createElement('p'),value=document.createElement('strong');
    tenant.textContent=el('tenant').value+' · Sample Market · December 2026';
    value.textContent=amount();
    box.replaceChildren(tenant,value);
  }
  view('confirm');
};
el('simulate').onclick=()=>view('receipt');
el('print').onclick=()=>window.print();
el('back').onclick=el('reset').onclick=()=>view('dues');
window.addEventListener('pageshow',e=>{if(e.persisted)location.replace('/cashfree-review')});
view('dues');