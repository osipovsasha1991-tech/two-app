"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import type { Vehicle, VehicleFile } from "@/lib/vehicle-core.mjs";
import styles from "./vehicles.module.css";

const endpoint = "/api/vehicles/files";
const source = (id: string) => endpoint + "?id=" + id;
const titles = { photo:"Фото", osago:"ОСАГО", kasko:"КАСКО", document:"Документ" };

function Preview({ url, alt }: { url:string; alt:string }) {
  const [image,setImage] = useState<{src:string;credit:string|null} | null>(null);
  const [missing,setMissing] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let local = "";
    fetch(url,{signal:controller.signal}).then(async response => {
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) throw Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      local = URL.createObjectURL(blob);
      setImage({src:local,credit:response.headers.get("X-Photo-Source")});
    }).catch(()=>{ if (!controller.signal.aborted) setMissing(true); });
    return () => { controller.abort(); if (local) URL.revokeObjectURL(local); };
  },[url]);
  if (!image) return <p className={styles.note}>{missing ? "Фото недоступно. Можно выбрать своё." : "Загружаем фото…"}</p>;
  return <figure>
    <Image unoptimized src={image.src} alt={alt} width={600} height={340} className={styles.cover}/>
    {image.credit && <figcaption className={styles.note}>Пример модели · <a target="_blank" rel="noreferrer" href={image.credit}>Автор и лицензия на Wikimedia Commons</a></figcaption>}
  </figure>;
}

export function CarImage({make, model, photo}: {make:string;model:string;photo?:VehicleFile}) {
  if (!photo && (!make || !model)) return null;
  const url = photo ? source(photo.id) : "/api/vehicles/catalog-photo?" + new URLSearchParams({make,model});
  return <Preview key={url} url={url} alt={make+" "+model}/>;
}

export function CarFields({vehicle, removed}: {vehicle?:Vehicle;removed:string[]}) {
  const [catalog,setCatalog] = useState<Record<string,string[]>>({});
  const [invalidMake, setInvalidMake] = useState(false);
  const [invalidModel, setInvalidModel] = useState(false);
  const [make,setMake] = useState(vehicle?.make ?? "");
  const [model,setModel] = useState(vehicle?.model ?? "");
  const [preview,setPreview] = useState("");
  useEffect(()=>{
    import("@/lib/car-catalog.json").then(data=>setCatalog(data.default)).catch(()=>setCatalog({}));
  },[]);
  useEffect(()=>()=>{if(preview) URL.revokeObjectURL(preview);},[preview]);
  const makes = Object.keys(catalog);
  const matching = (list:string[],value:string) => list.find(item=>item.toLowerCase()===value.trim().toLowerCase());
  const brand = matching(makes,make);
  const models = brand ? catalog[brand] : [];
  const selected = matching(models,model);
  const photo = vehicle?.files?.find(f=>f.kind==="photo" && !removed.includes(f.id));
  return <>
    <div className={styles.pair}>
      <label>Марка<input required name="make" list="car-makes" autoComplete="off" maxLength={60}
        pattern=".*\S.*" aria-describedby={invalidMake ? "make-error" : undefined} aria-invalid={invalidMake} onInvalid={() => setInvalidMake(true)} aria-label="Марка"
        value={make} onChange={e=>{setInvalidMake(false);setInvalidModel(false);setMake(e.target.value);setModel("");}} onBlur={()=>{if(brand)setMake(brand);}} placeholder="Toyota"/>
        {invalidMake && <span id="make-error" role="alert" className={styles.error}>Укажите марку автомобиля.</span>}</label>
      <datalist id="car-makes">{makes.map(item=><option key={item} value={item}/>)}</datalist>
      <label>Модель<input required name="model" list="car-models" autoComplete="off" maxLength={60} disabled={!make.trim()}
        pattern=".*\S.*" aria-describedby={invalidModel ? "model-error" : undefined} aria-invalid={invalidModel} onInvalid={() => setInvalidModel(true)} aria-label="Модель"
        value={model} onChange={e=>{setInvalidModel(false);setModel(e.target.value);}} onBlur={()=>{if(selected)setModel(selected);}} placeholder="Camry"/>
        {invalidModel && <span id="model-error" role="alert" className={styles.error}>Укажите модель автомобиля.</span>}</label>
      <datalist id="car-models">{models.map(item=><option key={item} value={item}/>)}</datalist>
    </div>
    <p className={styles.note}>Выберите из списка или введите свою марку и модель.</p>
    <label>Название автомобиля · необязательно<input name="nickname" defaultValue={vehicle?.nickname ?? ""} placeholder="Бусинка" maxLength={60}/></label>
    {preview ? <Image unoptimized width={600} height={340} className={styles.cover} src={preview} alt="Ваше фото" />
      : <CarImage make={brand ?? ""} model={selected ?? ""} photo={photo}/>}
    <label className={styles.pick}>{preview || photo || selected ? "Изменить фото" : "Добавить фото"}
      <input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        onChange={e=>{const file=e.target.files?.[0]; setPreview(file ? URL.createObjectURL(file) : "");}}/>
    </label>
  </>;
}

export function Documents({files,removed,onRemove}:{
  files?:VehicleFile[];removed?:string[];onRemove?:(id:string)=>void;
}) {
  return files?.map(file=>{
    if (file.kind==="photo" && !onRemove) return null;
    const pending = removed?.includes(file.id);
    return <div key={file.id} className={styles.file}>
      <a href={source(file.id)} download={file.name} className={pending ? "line-through" : ""}>
        {titles[file.kind]} · {file.name}
      </a>
      {onRemove && <button type="button" onClick={()=>onRemove(file.id)}>{pending ? "Вернуть" : "Убрать"}</button>}
    </div>;
  });
}

export function fileChanges(form: FormData, files:VehicleFile[] = [], removed:string[]) {
  let total = files.filter(f=>f.kind!=="photo" && !removed.includes(f.id)).length;
  const actions: Array<(vehicle:Vehicle)=>Promise<void>> = [];
  for (const kind of ["photo","osago","kasko","document"]) {
    for (const file of form.getAll(kind==="photo"?kind:kind+"Files")) {
      if (!(file instanceof File) || !file.name) continue;
      if (!file.size || file.size>20*1024*1024) throw new RangeError("Каждый файл должен быть непустым и не больше 20 МБ.");
      if (kind!=="photo" && ++total>30) throw new RangeError("Можно сохранить до 30 документов на автомобиль.");
      const requestId = crypto.randomUUID();
      actions.push(async car=>{
        const result = await fetch(source(car.id)+"&kind="+kind+"&revision="+car.revision,{
          method:"POST",headers:{"X-Upload-Id":requestId,"X-File-Name":encodeURIComponent(file.name)},body:file,
        });
        if (!result.ok) throw new Error((await result.json()).error);
      });
    }
  }
  return actions;
}
