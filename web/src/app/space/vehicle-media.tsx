"use client";

import carCatalog from "@/lib/car-catalog.json";
import Image from "next/image";
import { catalogValue, modelName, searchMakes } from "@/lib/car-selection.mjs";
import { useEffect, useState } from "react";
import type { Vehicle, VehicleFile } from "@/lib/vehicle-core.mjs";
import styles from "./vehicles.module.css";

const catalog: Record<string, string[]> = carCatalog;
const makes = Object.keys(catalog);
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

function CatalogField({name, label, options, value, match, disabled, onChange}: {
  name: "make" | "model";
  label: string;
  options: string[];
  value: string;
  match?: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [manual, setManual] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const custom = manual || (!!value && !match);
  const errorId = name + "-error";
  const validation = {
    required: true, name, disabled,
    "aria-invalid": invalid,
    "aria-describedby": invalid ? errorId : undefined,
    onInvalid: () => setInvalid(true),
  };
  return <div className={styles.catalog}>
    <label>{label}
      <select {...(!custom ? validation : {})} disabled={disabled} aria-label={label}
        value={custom ? "__other" : match ?? ""}
        onChange={event => {
          const next = event.target.value;
          setInvalid(false);
          setManual(next === "__other");
          onChange(next === "__other" ? "" : next);
        }}>
        <option value="" disabled>{disabled ? "Сначала марка" : name === "make" ? "Выберите марку" : "Выберите модель"}</option>
        <option value="__other">Ввести вручную</option>
        {options.map(item => <option key={item} value={item}>{item}</option>)}
      </select>
    </label>
    {custom && <label>Введите {name === "make" ? "марку" : "модель"}
      <input {...validation} autoComplete="off" maxLength={60} pattern=".*\S.*"
        value={value} onChange={event => {
          setManual(true);
          setInvalid(false);
          onChange(event.target.value);
        }}/>
    </label>}
    {invalid && <span id={errorId} role="alert" className={styles.error}>
      {name === "make" ? "Укажите марку автомобиля." : "Укажите модель автомобиля."}
    </span>}
  </div>;
}

export function CarFields({vehicle, removed}: {vehicle?:Vehicle;removed:string[]}) {
  const [make,setMake] = useState(vehicle?.make ?? "");
  const [query,setQuery] = useState("");
  const matches = searchMakes(makes,query);
  const [model,setModel] = useState(vehicle?.model ?? "");
  const [preview,setPreview] = useState("");
  useEffect(()=>()=>{if(preview) URL.revokeObjectURL(preview);},[preview]);
  const brand = catalogValue(makes,make,true);
  const models = brand ? catalog[brand] : [];
  const selected = catalogValue(models,brand ? modelName(brand,model) : model);
  function chooseMake(next:string) {
    setQuery("");
    setMake(next);
    if (!brand || catalogValue(makes,next,true) !== brand) setModel("");
  }
  const photo = vehicle?.files?.find(f=>f.kind==="photo" && !removed.includes(f.id));
  return <>
    <div className={styles.catalog}>
      <label>Поиск по названию
        <input type="search" autoComplete="off" maxLength={60} placeholder="Например, Тойота или BMW"
          value={query} onChange={event=>setQuery(event.target.value)}
          onKeyDown={event=>{
            if(event.key==="Enter" && query.trim()){
              event.preventDefault();
              if(matches[0]) chooseMake(matches[0]);
            }
          }}/>
      </label>
      {query.trim() && <div className={styles.results}>
        {matches.map(item=><button type="button" key={item} onClick={()=>chooseMake(item)}>{item}</button>)}
        {!matches.length && <p role="status">Такой марки нет. Выберите «Ввести вручную» в списке ниже.</p>}
      </div>}
    </div>
    <div className={styles.pair}>
      <CatalogField key={"make-"+(brand ?? "")} name="make" label="Марка" options={makes} value={make} match={brand}
        disabled={false} onChange={chooseMake}/>
      <CatalogField key={brand ?? "unknown"} name="model" label="Модель" options={models}
        value={model} match={selected} disabled={!make.trim()} onChange={setModel}/>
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
