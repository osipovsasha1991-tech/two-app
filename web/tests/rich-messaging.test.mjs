import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {codec,describe,inspect,cap,segment} from "../src/lib/messaging/media.mjs";
import sharp from "sharp";

test("attachment segments authenticate boundaries, object, client message and metadata",()=>{
  const dek=randomBytes(32),f={id:randomUUID(),client_id:randomUUID(),sender_id:randomUUID(),conversation_id:randomUUID()};
  const c=codec(dek,f),bytes=randomBytes(segment*2+37),sealed=c.pack(bytes);
  assert.deepEqual(c.unpack(sealed,bytes.length,segment-4,segment+11),bytes.subarray(segment-4,segment+12));
  assert.deepEqual(c.unpack(sealed,bytes.length),bytes);
  for(const key of Object.keys(f))assert.throws(()=>codec(dek,{...f,[key]:randomUUID()}).unpack(sealed,bytes.length));
  for(const pos of [0,20,segment+30,sealed.length-1]){
    const copy=Buffer.from(sealed);copy[pos]^=1;
    assert.throws(()=>c.unpack(copy,bytes.length));
  }
  const swapped=Buffer.from(sealed);sealed.copy(swapped,0,segment+28,2*(segment+28));
  assert.throws(()=>c.unpack(swapped,bytes.length));
  assert.throws(()=>c.unpack(sealed.subarray(0,-1),bytes.length));
  const meta=c.seal(Buffer.from("private.txt"),"metadata");
  assert.ok(!meta.includes("private.txt"));
  assert.throws(()=>c.open(meta,"thumbnail"));
});
test("rich media rejects mismatched declarations, active files and forged containers",async()=>{
  for(const name of ["a.html","bad.exe","a.docm","x.js","../a.txt","f\r.txt"])assert.throws(()=>describe(name,"",1));
  assert.throws(()=>describe("a.pdf","text/plain",1));
  assert.throws(()=>describe("a.txt","",cap+1));
  for(const name of ["x.txt","x.pdf","x.docx","x.mp4","x.png"])await assert.rejects(inspect(Buffer.from("<script>alert(1)</script>"),describe(name,"",25)));
  const text=Buffer.from("Привет");
  assert.deepEqual((await inspect(text,describe("a.txt","",text.length))).body,text);
  for(const ext of ["png","jpeg","webp"]){
    const data=await sharp({create:{width:80,height:70,channels:3,background:"green"}}).toFormat(ext).toBuffer();
    const out=await inspect(data,describe("a."+ext,"",data.length));
    assert.equal((await sharp(out.thumb).metadata()).format,"webp");
    await assert.rejects(inspect(data,describe("fake.pdf","",data.length)));
  }
});
