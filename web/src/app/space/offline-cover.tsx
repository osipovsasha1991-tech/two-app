"use client";

import Image, {type ImageProps} from "next/image";
import {useOfflineAsset} from "./offline-asset";

export default function OfflineCover({src,alt,...props}:ImageProps & {src:string}) {
  const {url}=useOfflineAsset(src+"?variant=thumbnail");
  return url?<Image {...props} alt={alt} src={url}/>:null;
}
