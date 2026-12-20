import test from "node:test";
import assert from "node:assert/strict";
import {normalizeCollectionDetails} from "../src/lib/collection-core.mjs";
import {productLink, recordPrice, rubles, restorePrices} from "../src/lib/ozon-price.mjs";
import {publicPrice} from "../src/lib/ozon-source.mjs";

const url = "https://www.ozon.ru/product/123456789/";
const watch = {ozonUrl:url,watchPrice:true,priceAlert:"both",targetPrice:90};
test("Ozon URLs are canonical, scoped to products, and stripped of attribution",()=>{
  assert.equal(productLink("https://ozon.ru/product/coffee-123456789/?x=42#x"),url);
  assert.equal(productLink("https://ozon.ru/t/abcdEf?x=3"),"https://ozon.ru/t/abcdEf");
  for(const unsafe of ["http://www.ozon.ru/product/123456789/", "https://ozon.ru.example.com/product/123456789/","https://ozon.ru@localhost/product/123456789/", "https://ozon.ru:8080/t/abcd","https://ozon.ru/cart","javascript:confirm()"]) assert.equal(productLink(unsafe),null);
});
test("shopping settings are projected without accepting client-supplied history",()=>{
  const normalize = input=>normalizeCollectionDetails("shopping",input);
  assert.equal(normalize({}).details.ozonUrl,undefined);
  assert.ok(normalize({...watch,ozonUrl:"https://example.org"}).error);
  assert.ok(normalize({...watch,priceAlert:"target",targetPrice:0}).error);
  const {details}=normalize({...watch,priceHistory:[{cents:100}],checkedAt:1});
  assert.equal(details.priceHistory,undefined);
  assert.equal(details.checkedAt,undefined);
  const saved=recordPrice(details,10000,"manual").details;
  assert.equal(restorePrices(saved,details).priceHistory.length,1);
  assert.equal(restorePrices(saved,{...watch,ozonUrl:url.replace("123","987")}).priceHistory,undefined);
});
test("price samples use exact kopecks, alert only on changes, and stop on purchase",()=>{
  assert.equal(rubles("99,99"),9999);
  for(const invalid of ["12.345","-20",0,Infinity,"1e2"])assert.equal(rubles(invalid),null);
  const first=recordPrice(watch,10000,"manual");
  assert.equal(first.alert,null);
  assert.equal(recordPrice(first.details,10000,"ozon").details.priceHistory.length,1);
  assert.equal(recordPrice(first.details,9900,"ozon").alert,"down");
  assert.equal(recordPrice(first.details,11000,"ozon").alert,"up");
  assert.equal(recordPrice(first.details,9000,"ozon").alert,"target");
  for(const patch of [{watchPrice:false},{purchased:true},{priceAlert:"down"},{priceAlert:"none"},{priceAlert:"target"}])
    assert.equal(recordPrice({...first.details,...patch},10500,"ozon").alert,null);
  let d=first.details;
  for(let i=0;i<42;i++)d=recordPrice(d,11000+i,"manual").details;
  assert.equal(d.priceHistory.length,30);
});
const page=(changes={})=>new Response('<script type="application/ld+json">'+JSON.stringify({
  "@type":"Product",sku:"123456789",offers:{"@type":"Offer",availability:"https://schema.org/InStock",price:99.95,priceCurrency:"RUB"},...changes
})+'</script>',{headers:{"Content-Type":"text/html"}});
test("only in-stock RUB offers for the matching SKU can change a price",async()=>{
  assert.equal(await publicPrice(url,async()=>page()),9995);
  for(const changes of [{sku:1},{offers:{price:1}},{offers:{"@type":"Offer",price:1,priceCurrency:"USD",availability:"InStock"}},{offers:{"@type":"Offer",price:1,priceCurrency:"RUB",availability:"OutOfStock"}}])
    assert.equal(await publicPrice(url,async()=>page(changes)),null);
  assert.equal(await publicPrice(url,async()=>new Response("",{status:403})),null);
});
test("redirects stay on Ozon, cannot switch SKU and never forward query strings",async()=>{
  for(const to of ["https://localhost/",url.replace("123","456"),url+"?challenge=1"]){
    let calls=0;
    assert.equal(await publicPrice(url,async()=>{calls++;return Response.redirect(to)}),null);
    assert.equal(calls,1);
  }
  assert.equal(await publicPrice("https://ozon.ru/t/abcd",async link=>link===url?page():Response.redirect(url+"?a=1")),9995);
});
