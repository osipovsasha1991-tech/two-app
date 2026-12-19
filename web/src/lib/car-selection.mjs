// Resolve only known values. Unmatched text remains local to the vehicle form.
const brandAliases = new Map(Object.entries({
  "лада":"Lada (ВАЗ)", "ваз":"Lada (ВАЗ)", "lada":"Lada (ВАЗ)", "ваз (лада)":"Lada (ВАЗ)",
  "бмв":"BMW", "мерседес":"Mercedes-Benz", "mercedes":"Mercedes-Benz", "мерседес-бенц":"Mercedes-Benz",
  "лисян":"Li Auto (Lixiang)", "li auto":"Li Auto (Lixiang)", "lixiang":"Li Auto (Lixiang)",
  "киа":"Kia", "тойота":"Toyota", "хонда":"Honda", "хендай":"Hyundai",
  "хёндай":"Hyundai", "хендэ":"Hyundai", "хенде":"Hyundai", "хундай":"Hyundai", "ауди":"Audi", "форд":"Ford",
  "мазда":"Mazda", "фольксваген":"Volkswagen", "vw":"Volkswagen", "лексус":"Lexus",
  "шкода":"Skoda", "рено":"Renault", "ниссан":"Nissan", "мицубиси":"Mitsubishi",
  "джили":"Geely", "чери":"Chery", "хавал":"Haval", "хавейл":"Haval", "омода":"Omoda",
  "джетур":"JETOUR", "зикр":"Zeekr", "uaz":"УАЗ", "gaz":"ГАЗ",
}));
const key = s => s.trim().toLowerCase().normalize("NFD").replace(/[\u0301\u0308\u030c\u0327]/gu,"");
export function catalogValue(options, value, isBrand=false) {
  const lower=value.trim().toLowerCase();
  if (!lower) return undefined;
  const exact=options.find(option=>option.toLowerCase()===lower);
  if (exact) return exact;
  const alias=isBrand && brandAliases.get(lower);
  if (alias && options.includes(alias)) return alias;
  const normalized=key(value);
  return options.find(option=>key(option)===normalized);
}

// Older catalog rows sometimes repeated the make, e.g. "Deepal Deepal S07".
export function modelName(make, value) {
  const prefix=make+" ";
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}
