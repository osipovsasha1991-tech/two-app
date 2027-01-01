import type { Metadata } from "next";
import "../space/space-themes.css";
import OfflineShell from "./offline-shell";

export const metadata: Metadata = {title:"Офлайн — TWO", robots:{index:false,follow:false}};

// Public, static app shell. No request data, cookies or authenticated HTML.
export default function OfflineShopping() {
  return <main className="app-shell" data-shopping-shell="1" data-home-design="night">
    <header className="topbar"><a className="brand" href="/space">TWO<span>.</span></a>
      <a href="/space">Открыть TWO</a>
    </header>
    <div className="content">
      <OfflineShell/>
    </div>
  </main>;
}
