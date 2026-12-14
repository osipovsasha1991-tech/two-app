import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {codec,describe,inspect,cap,segment} from "../src/lib/messaging/media.mjs";
import sharp from "sharp";
import {crc32,deflateRawSync} from "node:zlib";
import {readFile} from "node:fs/promises";

// Build small in-memory ZIP fixtures, including an oversized deflated member.
function archive(parts){
  const entries=[],directory=[];
  let offset=0;
  for(const [path,value] of Object.entries(parts)){
    const name=Buffer.from(path),raw=Buffer.from(value),data=deflateRawSync(raw);
    const local=Buffer.alloc(30),central=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);
    local.writeUInt32LE(crc32(raw),14);local.writeUInt32LE(data.length,18);
    local.writeUInt32LE(raw.length,22);local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50);local.copy(central,6,4,30);
    central.writeUInt32LE(offset,42);
    entries.push(local,name,data);directory.push(central,name);
    offset+=local.length+name.length+data.length;
  }
  const end=Buffer.alloc(22),index=Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(directory.length/2,8);end.writeUInt16LE(directory.length/2,10);
  end.writeUInt32LE(index.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...entries,index,end]);
}
test("OOXML attachments enforce type-specific roots, macros, links and expansion limits",async()=>{
  for(const [ext,folder,root,type] of [
    ["docx","word","document","wordprocessingml.document"],
    ["xlsx","xl","workbook","spreadsheetml.sheet"],
    ["pptx","ppt","presentation","presentationml.presentation"]
  ]){
    const path=folder+"/"+root+".xml";
    const parts={"[Content_Types].xml":'<Types><Override ContentType="application/vnd.openxmlformats-officedocument.'+type+'.main+xml"/></Types>',[path]:"<"+root+"/>"};
    const check=async extra=>{
      const bytes=archive({...parts,...extra});
      return inspect(bytes,describe("sample."+ext,"",bytes.length));
    };
    assert.equal((await check({})).details.kind,"document");
    await assert.rejects(check({[path]:"<wrong/>"}));
    await assert.rejects(check({"vbaProject.bin":"macro"}));
    await assert.rejects(check({"_rels/.rels":'<Relationship TargetMode="External"/>'}));
    await assert.rejects(check({"large.xml":Buffer.alloc(cap+1,32)}));
  }
});
test("chat decodes HEIC/HEIF and rejects active PDF and damaged raster",async()=>{
  for(const name of ["basic-8bit-srgb.heic","generic-mif1-brand.heif"]){
    const data=await readFile(new URL("fixtures/heic/"+name,import.meta.url));
    const out=await inspect(data,describe(name,"",data.length));
    assert.equal(out.details.mime,"image/jpeg");
    assert.equal((await sharp(out.thumb).metadata()).format,"webp");
  }
  const pdf=Buffer.from("%PDF-1.4\n/Type /Catalog /OpenAction 1 0 R\n%%EOF");
  await assert.rejects(inspect(pdf,describe("file.pdf","",pdf.length)));
  await assert.rejects(inspect(Buffer.from("89504e470d0a1a0a","hex"),describe("a.png","",8)));
});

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
