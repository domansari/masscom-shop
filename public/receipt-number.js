// A long receipt identifier is displayed in two balanced lines inside the
// fixed artwork box. The underlying identifier is never shortened or changed.
export function receiptNumberLayout(value) {
  const text=String(value??'');
  const symbols=typeof Intl.Segmenter==='function'
    ? [...new Intl.Segmenter('hi',{granularity:'grapheme'}).segment(text)].map(part=>part.segment)
    : Array.from(text);
  if(symbols.length<=14)return {fitClass:'',lines:[text]};
  const midpoint=Math.ceil(symbols.length/2);
  const fitClass=' receipt-number-fitted'+(symbols.length>44?' receipt-number-extra-compact':symbols.length>34?' receipt-number-compact':'');
  return {fitClass,lines:[symbols.slice(0,midpoint).join(''),symbols.slice(midpoint).join('')]};
}
