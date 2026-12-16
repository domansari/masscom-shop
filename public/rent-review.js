const get=id=>document.getElementById(id);
const form=get('quote');
const money=n=>'₹'+n.toLocaleString('en-IN');
function view(id){
  for(const name of ['choose','confirm','receipt'])get(name).hidden=name!==id;
  window.scrollTo(0,0);
}
function calculate(){
  const device=form.querySelector('input:checked');
  const units=get('units').valueAsNumber, months=get('months').valueAsNumber;
  if(!form.matches(':valid')){
    get('math').textContent='Enter 1–99 units and 1–36 months for this demo.';
    get('total').textContent='';
    return;
  }
  const rate=Number(device.dataset.rate);
  const detail=device.value+' rental · '+money(rate)+' × '+units+' unit'+(units===1?'':'s')+' × '+months+' month'+(months===1?'':'s');
  const total=money(rate*units*months);
  get('math').textContent=detail;
  get('total').textContent=total;
  for(const box of document.querySelectorAll('.summary')){
    const line=document.createElement('p'),value=document.createElement('strong');
    line.textContent=detail;
    value.textContent=total;
    box.replaceChildren(line,value);
  }
  return true;
}
form.oninput=calculate;
form.onsubmit=e=>{e.preventDefault();if(calculate())view('confirm')};
get('simulate').onclick=()=>view('receipt');
get('print').onclick=()=>window.print();
get('back').onclick=e=>{e.preventDefault();view('choose')};
get('reset').onclick=e=>{e.preventDefault();form.reset();calculate();view('choose')};
window.addEventListener('pageshow',e=>{if(e.persisted)location.replace('/cashfree-review');else calculate()});
calculate();
