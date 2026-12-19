"use client";

import Image from "next/image";
import { catalogValue, modelName } from "@/lib/car-selection.mjs";
import { useEffect, useState } from "react";
import type { Vehicle, VehicleFile } from "@/lib/vehicle-core.mjs";
import styles from "./vehicles.module.css";

const endpoint = "/api/vehicles/files";
const source = (id: string) => endpoint + "?id=" + id;
const titles = { photo:"Фото", osago:"ОСАГО", kasko:"КАСКО", document:"Документ" };

function SavedPhoto({ photo, alt }: {photo:VehicleFile; alt:string}) {
  const [missing,setMissing] = useState(false);
  if (missing) return <p className={styles.note}>Не удалось загрузить фото автомобиля.</p>;
  return <Image unoptimized src={source(photo.id)} alt={alt} onError={()=>setMissing(true)}
    width={600} height={340} className={styles.cover}/>;
}

export function CarImage({make, model, photo}: {make:string;model:string;photo?:VehicleFile}) {
  return photo ? <SavedPhoto key={photo.id} photo={photo} alt={make+" "+model}/> : null;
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
  const brand = catalogValue(makes,make,true);
  const models = brand ? catalog[brand] : [];
  const selected = catalogValue(models,brand ? modelName(brand,model) : model);
  const photo = vehicle?.files?.find(f=>f.kind==="photo" && !removed.includes(f.id));
  return <>
    <div className={styles.pair}>
      <label>Марка<input required name="make" list="car-makes" autoComplete="off" maxLength={60}
        pattern=".*\S.*" aria-describedby={invalidMake ? "make-error" : undefined} aria-invalid={invalidMake} onInvalid={() => setInvalidMake(true)} aria-label="Марка"
        value={make} onChange={e=>{
          setInvalidMake(false);
          setInvalidModel(false);
          setMake(e.target.value);
          if (!brand || catalogValue(makes,e.target.value,true)!==brand) setModel("");
        }} onBlur={()=>{if(brand)setMake(brand);}} placeholder="Toyota"/>
        {invalidMake && <span id="make-error" role="alert" className={styles.error}>Укажите марку автомобиля.</span>}</label>
      <datalist id="car-makes">{makes.map(item=><option key={item} value={item}/>)}</datalist>
      <label>Модель<input required name="model" list="car-models" autoComplete="off" maxLength={60} disabled={!make.trim()}
        pattern=".*\S.*" aria-describedby={invalidModel ? "model-error" : undefined} aria-invalid={invalidModel} onInvalid={() => setInvalidModel(true)} aria-label="Модель"
        value={model} onChange={e=>{setInvalidModel(false);setModel(e.target.value);}} onBlur={()=>{if(selected)setModel(selected);}} placeholder="Camry"/>
        {invalidModel && <span id="model-error" role="alert" className={styles.error}>Укажите модель автомобиля.</span>}</label>
      <datalist id="car-models">{models.map(item=><option key={item} value={item}/>)}</datalist>
    </div>
    <input type="hidden" name="catalogMake" value={brand ?? ""}/>
    <input type="hidden" name="catalogModel" value={selected ?? ""}/>
    <p className={styles.note}>Выберите из списка или введите свою марку и модель.</p>
    <label>Название автомобиля · необязательно<input name="nickname" defaultValue={vehicle?.nickname ?? ""} placeholder="Бусинка" maxLength={60}/></label>
    {preview ? <Image unoptimized width={600} height={340} className={styles.cover} src={preview} alt="Ваше фото" />
      : <CarImage make={make} model={model} photo={photo}/>}
    <label className={styles.pick}>{preview || photo ? "Изменить фото" : "Добавить фото"}
      <input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        onChange={e=>{const file=e.target.files?.[0]; setPreview(file ? URL.createObjectURL(file) : "");}}/>
    </label>
    {preview && <button type="button" onClick={e=>{
      const field=e.currentTarget.form?.elements.namedItem("photo");
      if (field instanceof HTMLInputElement) field.value="";
      setPreview("");
    }}>Отменить выбор фото</button>}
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
