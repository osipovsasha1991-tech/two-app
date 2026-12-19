import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { catalogValue, modelName } from "../src/lib/car-selection.mjs";
import { fullBirthdayYear } from "../src/lib/close-birthdays.mjs";

const catalog = JSON.parse(await readFile(new URL("../src/lib/car-catalog.json",import.meta.url)));

test("catalog keeps make and model pairs unique and supports legacy names",()=>{
  const keys=new Set();
  for (const [make,models] of Object.entries(catalog)) {
    assert.ok(models.length);
    for (const model of models) {
      const key=make+" "+model;
      assert.ok(!keys.has(key),key);
      keys.add(key);
    }
  }
  assert.ok(keys.size>=8157);
  assert.ok(catalog.Deepal.includes(modelName("Deepal","Deepal S07")));
  assert.equal(modelName("Deepal","S07"),"S07");
});

test("Russian aliases resolve within the brand list, preserving manual entries",()=>{
  const makes=Object.keys(catalog);
  for (const [value,want] of [[" ВАЗ ","Lada (ВАЗ)"],["Лада","Lada (ВАЗ)"],["Škoda","Skoda"],["ТОЙОТА","Toyota"],["лисян","Li Auto (Lixiang)"]])
    assert.equal(catalogValue(makes,value,true),want);
  assert.equal(catalogValue(catalog.Toyota," camry "),"Camry");
  assert.equal(catalogValue(catalog.Kia,"Camry"),undefined);
  assert.equal(catalogValue(makes,"Моя машина",true),undefined);
});

test("short year picks the latest non-future birthday, explicit years and omission remain intact",()=>{
  const expand=(year,day="17")=>fullBirthdayYear(year,"05",day,"2026-05-17");
  assert.equal(expand("26"),"2026");
  assert.equal(expand("26","18"),"1926");
  assert.equal(expand("91"),"1991");
  assert.equal(expand("00"),"2000");
  assert.equal(expand("1905"),"1905");
  assert.equal(expand(""),"");
});
