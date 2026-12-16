// Isolated sample only. No access to admin sessions, D1 or payment services.
const page="<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Rent review · Masscom Rent</title><link rel=\"icon\" href=\"/rent.png\"><link rel=\"stylesheet\" href=\"/rent-pages.css\"></head>\n<body><header><img src=\"/rent.png\" width=\"36\" height=\"36\" alt=\"\"><div>Masscom Rent<small lang=\"hi\">दुकान किराया प्रबंधन</small></div></header>\n<main>CONTENT</main><footer>M/S MASSCOM INFOTECH SOLUTIONS<br><a href=\"/contact-us\">Contact Us</a></footer></body></html>";
const login="<h1>Rent app test login<span>Cashfree merchant review</span></h1><p>Review sample rent dues and simulate a payment to preview the receipt.</p><form method=\"post\" action=\"/cashfree-review\"><label>Username<input name=\"username\" autocomplete=\"username\" maxlength=\"40\" required></label><label>Password<input type=\"password\" name=\"password\" autocomplete=\"current-password\" maxlength=\"80\" required></label><button>Sign in</button></form>";
const demo="<nav><small>TEST ACCOUNT</small><a href=\"/cashfree-review\">Sign out</a></nav>\n<aside>Sample data only. This simulation does not charge money or contact a payment gateway.</aside>\n<section id=\"dues\"><h1>Rent dashboard<span>मासिक किराया</span></h1>\n<label>Tenant · किरायेदार<select id=\"tenant\"><option>Demo Tenant A · Shop 01</option><option>Demo Tenant B · Shop 02</option></select></label>\n<dl><dt>Market</dt><dd>Sample Market</dd><dt>Rent month</dt><dd>December 2026</dd><dt>Outstanding rent</dt><dd><strong id=\"due\">₹2,500</strong></dd></dl>\n<button id=\"review\">Review payment</button></section>\n<section id=\"confirm\" hidden><h1>Review rent payment</h1><div class=\"summary\"></div><button id=\"simulate\">Simulate successful payment</button><a href=\"#dues\" id=\"back\">Back to dashboard</a></section>\n<section id=\"receipt\" hidden><h1>Test receipt<span>Simulated payment · No money collected</span></h1><div class=\"summary\"></div><p>Sample receipt · DEMO-001<br>Balance after simulation · ₹0</p><button id=\"print\">Print test receipt</button><a href=\"#dues\" id=\"reset\">Reset demo</a></section>\n<noscript>Enable JavaScript to try the payment simulation.</noscript><script src=\"/rent-review.js\"></script>";
const digest="b11aae85c129eea250c5efbc639425c37daa5866c8ab5ecebf1162dabd611feb";
function render(body,status=200){
  return new Response(page.replace("CONTENT",body),{status,headers:{
    "Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store",
    "X-Robots-Tag":"noindex, nofollow","Referrer-Policy":"same-origin",
    "Content-Security-Policy":"default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  }});
}
export async function onRequest({request}){
  if(Date.now()>=Date.parse("2027-01-16T00:00:00+05:30"))return render("<h1>Review access expired</h1>",410);
  if(request.method==="GET"||request.method==="HEAD")return render(login);
  if(request.method!=="POST")return render(login,405);
  if(request.headers.get("Origin")!==new URL(request.url).origin)return render('<p role="alert">Please open the test link directly and sign in again.</p>'+login,403);
  if(!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")||Number(request.headers.get("Content-Length"))>1024)return render(login,400);
  const data=new URLSearchParams(await request.text());
  const bytes=new TextEncoder().encode(data.get("password")||"");
  const result=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  const mismatch=result.reduce((v,b,i)=>v|(b^parseInt(digest.slice(2*i,2*i+2),16)),0);
  if(mismatch||data.get("username")!=="cashfree.review")return render('<p role="alert">Incorrect username or password.</p>'+login,401);
  return render(demo);
}