import {test,expect,type BrowserContext} from "@playwright/test";
import {randomUUID} from "node:crypto";
import sharp from "sharp";
import {api,registerAndVerify} from "./local-accounts";

type Data=Record<string,unknown>;
type Result={current:string;rooms:{id:string;version:number;answer:string;kind:string}[];detail:{
  guests:{id:string;answer:string}[];members:{id:string;name:string}[];notes:{id:string;text:string;marks:string[]}[];
  photos:{id:string}[];debts:{amount:number}[]}};
const base="/api/circles";

test("Встреча двух друзей, личное сообщение, покупки, расчёты, подарки и отзыв снимков",async({browser,context,page,baseURL})=>{
  test.setTimeout(240000);
  const extra=()=>browser.newContext({baseURL,ignoreHTTPSErrors:true,serviceWorkers:"block"});
  const second=await extra(),guest=await extra();
  try{
    for(const c of [context,second,guest])await registerAndVerify(c,"Закрытое имя");
    const space=await api(context,"POST","/api/couples/create",{name:"Личное"},201);
    const {link}=space.data.invite as {link:string};
    await api(second,"POST","/api/couples/join",{token:new URL(link).pathname.split("/").at(-1)});
    const account=async(c:BrowserContext,name:string)=>{
      const {account}=(await api(c,"GET","/api/contacts")).data;
      const contact=async(action:string,extra:Data={})=>(await api(c,"POST","/api/contacts",{account,action,...extra})).data;
      await contact("save",{profile:{name,avatar:"🌿",handle:"",inbox:"links"}});
      const read=async(id:string,status=200)=>(await api(c,"GET",base+"?room="+id,undefined,status)).data as Result;
      const post=async(action:string,extra:Data={},status=200)=>
        (await api(c,"POST",base,{action,request:randomUUID(),account,version:1,...extra},status)).data as Result;
      return {contact,read,post};
    };
    const a=await account(context,"Анна"),b=await account(second,"Вера"),c=await account(guest,"Лев");
    async function connect(target:typeof a){
      const input=(await target.contact("issue")).code;
      const {id}=(await c.contact("lookup",{input})).preview as {id:string};
      await c.contact("request",{input,id});
      const pending=(await api(target===a?context:second,"GET","/api/contacts")).data.contacts as {id:string;kind:string}[];
      const edge=pending.find(p=>p.kind==="incoming")!.id;
      await target.contact("accept",{id:edge});
      return edge;
    }
    const left=await connect(a),right=await connect(b);
    const guests=[left,right];
    const dates=["2028-07-17T15:00:00.000Z","2028-07-18T12:00:00.000Z"];
    const title="День рождения";
    const {current:room}=await c.post("create",{kind:"poll",guests,title,dates});
    await a.post("vote",{room,dates});
    await b.post("vote",{room,dates:[dates[1]]});
    const moved=await c.post("move",{room,dates:[dates[1]],place:"Парк"});
    expect(moved.detail.guests.map(g=>g.answer)).toEqual(["waiting","waiting"]);
    await a.post("answer",{room,answer:"yes"},409);
    await a.post("answer",{room,answer:"yes",version:2});
    await b.post("answer",{room,answer:"maybe",version:2});
    expect((await b.read(room)).detail.members).toHaveLength(0);
    await page.goto("/space?tab=profile");
    await page.getByRole("button",{name:"Друзья и контакты"}).click({timeout:45000});
    await page.getByRole("button",{name:"В кругу друзей",exact:true}).click();
    await page.getByRole("button",{name:/День рождения/}).click();
    const view=page.getByRole("dialog",{name:title});
    await expect(view.getByRole("button",{name:"Иду",exact:true})).toHaveAttribute("aria-pressed","true");
    await view.getByRole("button",{name:"Вступить в чат"}).click();
    await expect(view.getByRole("button",{name:"Выйти из чата"})).toBeVisible({timeout:15000});
    const audience=(await c.read(room)).detail.members.map(m=>m.id);
    // Real network loss, not a stubbed write. No manual refresh on reconnect.
    await context.setOffline(true);
    try{
      await view.getByRole("textbox",{name:"Сообщение",exact:true}).fill("Из офлайна");
      await view.getByRole("button",{name:"Отправить",exact:true}).click();
      await expect(view.getByText("Из офлайна",{exact:false})).toBeVisible();
      await expect(view.getByText(/Сохранено на устройстве/)).toBeVisible();
      expect((await c.read(room)).detail.notes).toHaveLength(0);
    }finally{await context.setOffline(false)}
    await expect.poll(async()=>(await c.read(room)).detail.notes.map(n=>n.text),{timeout:45000}).toEqual(["Из офлайна"]);
    const msg={room,version:2,audience,type:"message",body:"До встречи!",request:randomUUID()};
    await a.post("post",msg);
    expect((await a.post("post",msg)).detail.notes.map(n=>n.text)).toEqual(["Из офлайна","До встречи!"]);
    await b.post("post",msg,400);
    const later=await b.post("answer",{room,version:2,answer:"yes"});
    expect(later.detail.notes).toHaveLength(0);
    expect((await b.post("chat",{room,version:2,enabled:true})).detail.notes).toHaveLength(0);
    await a.post("post",{...msg,request:randomUUID()},409);

    const direct=(await a.post("create",{kind:"direct",guests:[left]})).current;
    await b.read(direct,404);
    const joined=await c.post("answer",{room:direct,answer:"yes"});
    await c.post("post",{room:direct,type:"message",body:"Лично",audience:joined.detail.members.map(m=>m.id)});
    expect((await a.read(direct)).detail.notes[0].text).toBe("Лично");
    await b.read(direct,404);

    const gifts=(await c.post("create",{kind:"gifts",title:"Что подарить",guests})).current;
    await a.post("answer",{room:gifts,answer:"yes"});
    await b.post("answer",{room:gifts,answer:"yes"});
    const note=(await c.post("post",{room:gifts,type:"gift",body:"Книга"})).detail.notes[0].id;
    const hold={room:gifts,target:note,enabled:true};
    await a.post("mark",hold);
    await b.post("mark",hold,409);
    expect((await b.post("mark",{...hold,join:true})).detail.notes[0].marks).toHaveLength(2);
    expect((await c.read(gifts)).detail.notes[0].marks).toHaveLength(0);

    const trip=(await c.post("create",{kind:"trip",guests,title:"Путешествие"})).current;
    await a.post("answer",{room:trip,answer:"yes"});
    const {detail}=await b.post("answer",{room:trip,answer:"yes"});
    for(const type of ["route","booking","item"])await c.post("post",{room:trip,type,body:"Тест"});
    const item=(await a.read(trip)).detail.notes[2].id;
    await a.post("mark",{room:trip,target:item,enabled:true});
    await b.post("mark",{room:trip,target:item,enabled:true},409);
    const {id:list}=(await api(context,"POST","/api/couples/shopping-lists",{name:"Домой"},201)).data.list as {id:string};
    await a.post("copy",{room:trip,target:item,list});
    const cost=await c.post("post",{room:trip,type:"expense",amount:10000,body:"Пикник",units:detail.members.map(m=>m.id)});
    expect(cost.detail.debts).toHaveLength(2);

    const album=(await api(context,"POST","/api/couples/albums",{title:"Личный",description:"",visibility:"private",startsOn:null,endsOn:null},201)).data.album as {id:string};
    async function upload(){
      const photo=(await api(context,"POST","/api/couples/photos",{action:"upload",visibility:"private",albumId:album.id,contentType:"image/jpeg"})).data as {id:string;url:string;fields:Record<string,string>};
      expect(new URL(photo.url).origin).toBe(process.env.TWO_E2E_APP_URL);
      const buffer=await sharp({create:{width:80,height:60,channels:3,background:"#ca4"}}).jpeg().toBuffer();
      const result=await context.request.post(photo.url,{multipart:{...photo.fields,file:{name:"sample.jpg",mimeType:"image/jpeg",buffer}}});
      expect(result.ok()).toBe(true);
      await api(context,"POST","/api/couples/photos",{action:"complete",id:photo.id,caption:"Скрытая подпись"},201);
      return photo.id;
    }
    const photo=await upload();
    const share={kind:"album",guests:[left],title:"Наша поездка",album:album.id};
    const fixed=(await a.post("create",{...share,photos:[photo]})).current;
    const future=(await a.post("create",{...share,all:true,future:true})).current;
    await upload();
    const images=await c.post("answer",{room:future,answer:"yes"});
    expect(images.detail.photos).toHaveLength(2);
    expect(JSON.stringify(images)).not.toContain("Скрытая подпись");
    const single=await c.post("answer",{room:fixed,answer:"yes"});
    expect(single.detail.photos).toHaveLength(1);
    const target=single.detail.photos[0].id;
    const file=base+"?image="+target;
    await api(second,"GET",file,undefined,404);
    const image=await api(guest,"GET",file);
    expect(image.response.headers()["cache-control"]).toContain("no-store");
    await a.post("unshare",{room:fixed,target});
    await api(guest,"GET",file,undefined,404);
    await a.contact("block",{id:left});
    await c.read(future,404);
    await api(guest,"GET",base+"?image="+images.detail.photos[0].id,undefined,404);
    await c.read(direct,404);
  }finally{await guest.close();await second.close()}
});
