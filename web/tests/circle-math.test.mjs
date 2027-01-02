import {test} from "node:test";
import assert from "node:assert/strict";
import {meetingTimes,settlements} from "../src/lib/circle-math.mjs";
test("Dates identify one real UTC minute and do not permit duplicates",()=>{
  const day="2028-02-29T19:00:00.000Z";
  assert.deepEqual(meetingTimes([day]),[day]);
  for(const dates of [[day,day],[day.replace("2028","2027")],["bad"],[42],null])assert.equal(meetingTimes(dates),null);
});
test("Debts net across payers, pairs and rounding never lose a kopeck",()=>{
  const units=["ab","c","d"];
  assert.deepEqual(settlements([{amount:100,payer:"ab",units},{amount:60,payer:"c",units}]),
    [{from:"d",to:"ab",amount:46},{from:"d",to:"c",amount:7}]);
});
