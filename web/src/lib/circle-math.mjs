export function meetingTimes(values) {
  if (!Array.isArray(values)||values.length>12) return null;
  const result=[];
  for(const value of values) {
    if(typeof value!=="string"||!/^20\d\d-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(value)||
       !Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value||result.includes(value))return null;
    result.push(value);
  }
  return result;
}

// Units are explicit shares (one person, or a pair). Work entirely in kopecks.
// Allocate leftover kopecks in stable order, then cancel opposing balances.
export function settlements(expenses) {
  const balances=new Map();
  const add=(id,n)=>balances.set(id,(balances.get(id)??0)+n);
  for(const {payer,amount,units} of expenses){
    if(!Number.isSafeInteger(amount)||amount<1||!Array.isArray(units)||!units.length)continue;
    add(payer,amount);
    units.forEach((unit,i)=>add(unit,-Math.floor(amount/units.length)-(i<amount%units.length?1:0)));
  }
  const debt=[],credit=[],result=[];
  for(const [id,sum] of balances)if(sum)(sum<0?debt:credit).push({id,value:Math.abs(sum)});
  for(const from of debt)for(const to of credit){
    const amount=Math.min(from.value,to.value);
    if(amount){result.push({from:from.id,to:to.id,amount});from.value-=amount;to.value-=amount;}
  }
  return result;
}
