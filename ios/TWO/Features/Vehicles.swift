import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

#if TWO_LIVE_BETA || TWO_PRODUCTION
private struct VehicleRecord: Decodable, Identifiable {
    struct Plan: Decodable {
        let startDate, endDate, date: String?
        let cost: Decimal?
    }
    let id, make, model, scope: String
    let nickname: String?
    let osagoDays,kaskoDays,serviceDays:Int?
    struct Attachment: Decodable, Identifiable {
        let id,name,kind:String
    }
    let files:[Attachment]?
    let revision: Int
    let isOwner: Bool
    let osago, kasko, service: Plan?
    var title: String { nickname ?? (make + " " + model) }
    var expenses: [Decimal] { [osago?.cost, kasko?.cost, service?.cost].compactMap { $0 } }
}

struct VehicleEntry: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var count: VehicleCount?

    private var addLabel: some View {
        Label("Добавить", systemImage: "plus")
            .font(.subheadline.bold()).padding(.horizontal, 15).frame(minHeight: 44)
            .foregroundStyle(Ink.surface).background(Ink.leaf, in: Capsule())
    }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            NavigationLink { VehicleList() } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Автомобили").editorial()
                        Text(count?.caption ?? "Открыть список")
                            .font(.subheadline).foregroundStyle(Ink.detail)
                        // Reserve the actual button height, including at larger text sizes.
                        addLabel.hidden().accessibilityHidden(true).padding(.top, 8)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.headline)
                        .frame(width: 36, height: 36)
                        .background(Ink.surface.opacity(0.94), in: Circle())
                        .accessibilityHidden(true)
                }
                .padding(16).frame(maxWidth: .infinity, minHeight: 136)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Автомобили")
            .accessibilityValue(Text(count?.caption ?? ""))
            .accessibilityIdentifier("tasks.vehicles")
            NavigationLink { VehicleList(startAdding: true) } label: {
                addLabel
            }
            .accessibilityLabel("Добавить автомобиль").accessibilityIdentifier("tasks.vehicles.add")
            .padding([.leading, .bottom], 16)
        }
        .buttonStyle(.plain)
        .foregroundStyle(Ink.text)
        .background {
            GeometryReader { proxy in
                EveningImage("road").frame(width: proxy.size.width * 0.76)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            LinearGradient(stops: [.init(color: Ink.surface, location: 0.25),
                                   .init(color: Ink.surface.opacity(0), location: 0.8)],
                           startPoint: .leading, endPoint: .trailing)
        }
        .clipShape(RoundedRectangle(cornerRadius: Ink.radius, style: .continuous))
        .task(id: "\(store.sessionID)|\(store.revision)|\(store.offline)|\(phase == .active)") {
            guard !store.offline, phase == .active else { return }
            let session = store.sessionID
            do {
                let result = try await store.client.raw("/api/vehicles", query: ["count": "1"])
                let value = try JSONDecoder().decode(VehicleCount.self, from: result.data)
                guard !Task.isCancelled, store.sessionID == session else { return }
                count = value
            } catch {
                guard !Task.isCancelled, store.sessionID == session else { return }
                count = nil
                await store.handle(error)
            }
        }
    }
}

struct VehicleList: View {
    var selectedID: String? = nil
    var startAdding = false
    @State private var opened = false
    private struct Result: Decodable { let vehicles: [VehicleRecord] }
    @Environment(Store.self) private var store
    @State private var records: [VehicleRecord]?
    @State private var problem: String?
    @State private var editing: VehicleRecord?
    @State private var adding = false
    @State private var loadID = UUID()

    var body: some View {
        List {
            if let problem {
                Section {
                    Text(problem)
                    Button("Повторить") { Task { await load() } }
                }
            } else if records == nil { ProgressView() }
            if let records {
                ForEach(records) { car in
                    Section {
                        if let photo=car.files?.first(where: { $0.kind=="photo" }) {
                            Picture(path:"/api/vehicles/files?id="+photo.id,resolution:1100)
                                .frame(height:180).clipShape(RoundedRectangle(cornerRadius:16))
                        }
                        Label(car.title, systemImage: "car.fill").font(.headline)
                        if car.nickname != nil { Text(car.make+" "+car.model).foregroundStyle(Ink.detail) }
                        Text(car.scope == "couple" ? "Видно партнёру" : "Только мне").font(.footnote)
                        plan("ОСАГО", car.osago,car.osagoDays)
                        plan("КАСКО", car.kasko,car.kaskoDays)
                        plan("ТО", car.service,car.serviceDays)
                        ForEach((car.files ?? []).filter { $0.kind != "photo" }) { file in
                            VehicleDocumentButton(file:file)
                        }
                        if !car.expenses.isEmpty {
                            LabeledContent("План расходов", value: car.expenses.reduce(Decimal.zero,+).formatted(.currency(code:"RUB")))
                                .font(.headline)
                        }
                        Button("Изменить") { editing = car }
                    }
                }
                Section {
                    Button { adding = true } label: { Label("Добавить автомобиль",systemImage:"plus.circle") }
                        .disabled(store.offline)
                } footer: {
                    Text("Окончание полисов и ТО появятся в календаре. Срок напоминания можно выбрать для каждой даты. План расходов не создаёт платежей.")
                }
            }
        }
        .navigationTitle("Автомобили")
        .task(id:store.revision) { await load() }
        .refreshable { await load() }
        .sheet(isPresented:$adding) { VehicleEditor(car:nil) }
        .sheet(item:$editing) { car in VehicleEditor(car:car) }
    }

    @ViewBuilder private func plan(_ label:String, _ plan:VehicleRecord.Plan?,_ lead:Int?) -> some View {
        if let plan {
            VStack(alignment:.leading,spacing:4) {
                HStack {
                    Text(label)
                    Spacer()
                    if let price = plan.cost { Text(price.formatted(.currency(code:"RUB"))) }
                }
                let dates = [plan.startDate,plan.endDate,plan.date].compactMap { $0 }.map { Dates.label($0) }
                Text(dates.joined(separator:" — ")).font(.footnote).foregroundStyle(Ink.detail)
                if let due=Dates.parse(plan.date ?? plan.endDate) {
                    let c=Dates.calendar()
                    let days=c.dateComponents([.day],from:c.startOfDay(for:Date()),to:due).day ?? 0
                    Text(days<0 ? "Срок прошёл" : days==0 ? "Сегодня" : "Осталось \(days) дн.")
                        .font(.subheadline).foregroundStyle(days<0 ? Ink.danger : Ink.leaf)
                }
                if let lead { Text(lead==0 ? "Напомнить в этот день" : "Напомнить за \(lead) дн.").font(.caption) }
            }
        }
    }

    private func load() async {
        let id = UUID()
        loadID = id
        problem = nil
        do {
            let response = try await store.client.raw("/api/vehicles")
            let list = try JSONDecoder().decode(Result.self,from:response.data)
            guard !Task.isCancelled, loadID == id else { return }
            records = list.vehicles
            if !opened, startAdding {
                opened = true
                adding = true
            }
            if !opened, let selectedID {
                opened = true
                editing = list.vehicles.first { $0.id == selectedID }
                if editing == nil { problem = "Этот автомобиль больше недоступен." }
            }
        } catch {
            guard !Task.isCancelled, loadID == id else { return }
            records = nil
            problem = Failure.message(error)
            await store.handle(error)
        }
    }
}

private struct SavedVehicle: Decodable { let vehicle:VehicleRecord }

private struct VehicleUpload: Identifiable {
    let id=UUID()
    let kind,name:String
    let data:Data
}

private struct VehicleDocument: FileDocument {
    static var readableContentTypes:[UTType] { [.data] }
    let bytes:Data
    init(_ bytes:Data) { self.bytes=bytes }
    init(configuration:ReadConfiguration) throws {
        guard let data=configuration.file.regularFileContents else { throw Failure.invalid }
        bytes=data
    }
    func fileWrapper(configuration:WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents:bytes)
    }
}

private struct VehicleDocumentButton: View {
    let file:VehicleRecord.Attachment
    @Environment(Store.self) private var store
    @State private var preview:MediaFile?
    @State private var document:VehicleDocument?
    @State private var exporting=false
    @State private var loading=false
    @State private var errorText:String?

    var body:some View {
        Button {
            loading=true
            Task {
                defer { loading=false }
                do {
                    errorText=nil
                    let reply=try await store.client.raw("/api/vehicles/files",query:["id":file.id])
                    guard reply.status==200, !reply.data.isEmpty else { throw Failure.invalid }
                    if reply.data.starts(with:Data("%PDF-".utf8)) {
                        preview=MediaFile(bytes:reply.data,type:"application/pdf")
                    } else if let photo=try? MediaFile.photo(reply.data) {
                        preview=photo
                    } else {
                        document=VehicleDocument(reply.data)
                        exporting=true
                    }
                } catch { errorText=Failure.message(error); await store.handle(error) }
            }
        } label: {
            HStack {
                Label(file.name,systemImage:"doc")
                if loading { ProgressView() }
            }
        }.disabled(loading).buttonStyle(.borderless)
        .sheet(item:$preview) { item in FilePreview(file:item) }
        .fileExporter(isPresented:$exporting,document:document,contentType:.data,defaultFilename:file.name) { result in
            document=nil
            if case .failure = result { errorText="Не удалось сохранить файл." }
        }
        if let errorText { Text(errorText).font(.footnote).foregroundStyle(Ink.danger) }
    }
}

private struct VehicleFiles: View {
    let files:[VehicleRecord.Attachment]
    let osago,kasko:Bool
    @Binding var uploads:[VehicleUpload]
    @Binding var removed:Set<String>
    @Binding var preparing:Bool
    @Binding var problem:String?
    var only: String? = nil
    @State private var selection:PhotosPickerItem?
    @State private var choosing=false
    @State private var kind="document"
    private let names=["osago":"ОСАГО","kasko":"КАСКО","document":"Документ","photo":"Фото"]

    var body:some View {
        Section {
            ForEach(files) { file in
                if file.kind=="photo" && !removed.contains(file.id) && !uploads.contains(where:{ $0.kind=="photo" }) {
                    Picture(path:"/api/vehicles/files?id="+file.id).frame(height:150).clipShape(RoundedRectangle(cornerRadius:14))
                }
                HStack {
                    Text((names[file.kind] ?? "Файл")+" · "+file.name).strikethrough(removed.contains(file.id))
                    Spacer()
                    Button(removed.contains(file.id) ? "Вернуть" : "Убрать") {
                        if !removed.insert(file.id).inserted { removed.remove(file.id) }
                    }.buttonStyle(.borderless)
                }
            }
            ForEach(uploads.filter { only == nil || $0.kind == only }) { item in
                if item.kind == "photo", let image = UIImage(data: item.data) {
                    Image(uiImage: image).resizable().scaledToFit()
                        .frame(maxHeight: 180).clipShape(RoundedRectangle(cornerRadius: 14))
                }
                HStack {
                    Label((names[item.kind] ?? "Файл")+" · "+item.name,systemImage:"paperclip")
                    Spacer()
                    Button("Убрать") { uploads.removeAll { $0.id==item.id } }.buttonStyle(.borderless)
                }
            }
            if preparing { ProgressView("Получаем файл") }
            if only == nil || only == "photo" {
                PhotosPicker(selection:$selection,matching:.images,preferredItemEncoding:.current) {
                    Label(uploads.contains { $0.kind == "photo" } ? "Заменить фото" : "Выбрать фото автомобиля",systemImage:"photo")
                }.disabled(preparing)
            }
            if let only {
                if only != "photo" {
                    Button { kind = only; choosing = true } label: {
                        Label(only == "document" ? "Другие документы" : "Прикрепить полис", systemImage: "paperclip")
                    }.disabled(preparing)
                }
            } else {
                Menu {
                    Button("Документ") { kind="document"; choosing=true }
                    if osago { Button("Полис ОСАГО") { kind="osago"; choosing=true } }
                    if kasko { Button("Полис КАСКО") { kind="kasko"; choosing=true } }
                } label: { Label("Прикрепить файл",systemImage:"paperclip") }.disabled(preparing)
            }
        } header: { if only == nil { Text("Фото и документы") } } footer: {
            if only == "photo" {
                Text("Фото до 20 МБ. Можно добавить позже.")
            } else {
                Text("До 30 документов, по 20 МБ каждый. Файлы будут доступны всем, кто видит автомобиль. Изменения применятся при сохранении.")
            }
        }
        .fileImporter(isPresented:$choosing,allowedContentTypes:[.data],allowsMultipleSelection:true) { result in
            guard case .success(let urls)=result else { return }
            preparing=true
            Task {
                defer { preparing=false }
                do {
                    for url in urls {
                        let count=files.filter { $0.kind != "photo" && !removed.contains($0.id) }.count
                        guard count+uploads.filter({ $0.kind != "photo" }).count<30 else {
                            throw Failure.input("Можно сохранить до 30 документов на автомобиль.")
                        }
                        let data=try await Task.detached {
                            let access=url.startAccessingSecurityScopedResource()
                            defer { if access { url.stopAccessingSecurityScopedResource() } }
                            guard let size=try url.resourceValues(forKeys:[.fileSizeKey]).fileSize,
                                  (1...20*1024*1024).contains(size) else { throw Failure.http(413) }
                            return try Data(contentsOf:url,options:.mappedIfSafe)
                        }.value
                        uploads.append(VehicleUpload(kind:kind,name:url.lastPathComponent,data:data))
                    }
                } catch { problem=Failure.message(error) }
            }
        }
        .onChange(of:selection) { _,picked in
            guard let picked else { return }
            preparing=true
            Task {
                defer { selection=nil; preparing=false }
                do {
                    guard let data=try await picked.loadTransferable(type:Data.self), data.count<=20*1024*1024 else { throw Failure.http(413) }
                    let img=try MediaFile.photo(data)
                    uploads.removeAll { $0.kind=="photo" }
                    uploads.append(VehicleUpload(kind:"photo",name:"Автомобиль."+img.suffix,data:data))
                } catch { problem=Failure.message(error) }
            }
        }
    }
}

private struct VehiclePlanDraft {
    var manualEnd = false
    var lead:Int
    var enabled: Bool
    var start, end: Date
    var price: String

    init(_ plan:VehicleRecord.Plan?,lead:Int?) {
        self.lead=lead ?? (plan == nil ? 7 : -1)
        enabled = plan != nil
        start = Dates.parse(plan?.startDate) ?? Date()
        end = Dates.parse(plan?.date ?? plan?.endDate) ?? Date()
        price = plan?.cost.map { NSDecimalNumber(decimal:$0).stringValue.replacingOccurrences(of:".",with:",") } ?? ""
    }

    func value(policy:Bool) throws -> Value {
        guard enabled else { return .null }
        var result: Fields = ["cost":.null]
        if policy {
            guard Dates.day(start) <= Dates.day(end) else { throw Failure.input("Проверьте даты начала и окончания полиса.") }
            result["startDate"] = .s(Dates.day(start))
        }
        result[policy ? "endDate" : "date"] = .s(Dates.day(end))
        if !price.allSatisfy(\.isWhitespace) {
            guard let amount = VehicleSetup.price(price) else { throw Failure.input("Введите сумму в рублях с точностью до копейки.") }
            result["cost"] = .number(NSDecimalNumber(decimal: amount).doubleValue)
        }
        return .object(result)
    }
}

private struct VehicleEditor: View {
    @State private var flow = VehicleSetup()
    @State private var choice = ""
    @State private var pendingMake = ""
    @State private var showAll = false
    @State private var accessChosen = false
    @State private var editingPlan = false
    @State private var working = VehiclePlanDraft(nil, lead: 7)
    @State private var planFiles = [VehicleUpload]()
    @State private var discard = false
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let car: VehicleRecord?
    @State private var make: String
    @State private var model: String
    @State private var nickname: String
    @State private var removed=Set<String>()
    @State private var uploads=[VehicleUpload]()
    @State private var saved:VehicleRecord?
    @State private var preparing=false
    @FocusState private var choosingModel:Bool
    private static let catalog:[String:[String]] = {
        guard let url=Bundle.main.url(forResource:"car-catalog",withExtension:"json"),
              let data=try? Data(contentsOf:url) else { return [:] }
        return (try? JSONDecoder().decode([String:[String]].self,from:data)) ?? [:]
    }()
    private var models:[String] {
        let options=Self.catalog[make] ?? []
        return Array(options.filter { model.isEmpty || $0.localizedCaseInsensitiveContains(model) }.prefix(8))
    }
    @State private var shared: Bool
    @State private var osago: VehiclePlanDraft
    @State private var kasko: VehiclePlanDraft
    @State private var service: VehiclePlanDraft
    @State private var requestID = UUID().uuidString.lowercased()
    @State private var confirm = false
    @State private var problem: String?
    @State private var saving = false
    @FocusState private var choosingMake:Bool
    // Canonical makes and Russian aliases from the web car catalogue.
    private static let makes = """
212
Автокам
Амберавто
Атом
ГАЗ|gaz
Ё-мобиль
ЗАЗ
ЗИЛ
ЗиС
Иж
Канонир
Комбат
ЛуАЗ
Москвич
Руссо-Балт
СМЗ
Спортивные авто и реплики
Старт
ТагАЗ
УАЗ|uaz
Яндекс Ровер
Abarth
AC
Acura
Adam
Adler
Aeolus
Aero
Aion
Aistaland
Aito
Aiways
Aixam
Alfa Romeo
Allard
Alpina
Alpine
Alvis
AM General
Ambertruck
AMC
Amilcar
Apal
Arcfox
Ariel
Aro
Ascari
Asia
Aston Martin
Auburn
Audi|ауди
Aurus
Austin
Austin Healey
Austro-Daimler
Auto Union
Autobianchi
Autozam
Avatr
Avia
BAIC
Bajaj
Baltijas Dzips
Bandini
Baojun
Batmobile
BAW
Bedford
Beijing
Belgee
Bentley
Benz
Bertone
Bestune
Bilenkin
Bio Auto
Bitter
Bizzarrini
Blaval
BMW|бмв
Bond
Borgward
Brabus
Brilliance
Bristol
Bufori
Bugatti
Buick
BYD
Byvin
Cadillac
Callaway
Carbodies
Casalini
Caterham
Cevo
Chana
Changan
Changfeng
Changhe
Chery|чери
Chevrolet
Chrysler
Ciimo (Dongfeng-Honda)
Citroen
Cizeta
Coda
Coggiola
Cord
Cowin
Cupra
Czinger
Dacia
Dadi
Daewoo
DAF
Daihatsu
Daimler
Dallara
Datsun
Dayun
De Tomaso
Deco Rides
Deepal
Delage
Delahaye
DeLorean
Denza
Derways
DeSoto
DKW
Dodge
Dongfeng
Doninvest
Donkervoort
DR
DS
DW Hower
E-Car
Eagle
Eagle Cars
Edsel
Elfin
Enovate (Enoreve)
Eonyx
Epicland
Esteo
Everus
Evolute
Excalibur
Exeed
Facel Vega
FAW
Fengon
Ferrari
Fiat
Fisker
Flanker
Ford|форд
Forthing
Foton
Franklin
Freelander
FSO
FSR
Fuldamobil
Fuqi
GAC
GAC Trumpchi
Geely|джили
Genesis
Geo
Ginetta
Glas
GMA
GMC
Goggomobil
Goliath
Gonow
Gordon
GP
Great Wall
Gumpert
Hafei
Haima
Hanomag
Hanteng
Haval|хавал|хавейл
Hawtai
Hedmos
Heinkel
Hengtian
Hennessey
Hillman
Hindustan
Hino
HiPhi
Hispano-Suiza
Holden
Honda|хонда
Hongqi
Horch
Hozon
HSV
Huaihai (Hoann)
HuangHai
Huansu
Huazi
Hudson
Humber
Hummer
Hycan
Hyperion
Hyundai|хендай|хёндай|хендэ|хенде|хундай
iCar
iCaur
IKCO
IM Motors (Zhiji)
Ineos
Infiniti
Innocenti
International Harvester
Invicta
Iran Khodro
Isdera
Iso
Isotta Fraschini
Isuzu
Iveco
JAC
Jaecoo
Jaguar
Jeep
Jeland
Jensen
JETOUR|джетур
Jetta
Jiangnan
Jidu
Jinbei
JMC
JMEV
Jonway
Kaiser
Kaiyi
Karma
Kawei
KGM
Kia|киа
Knewstar
Koenigsegg
KTM AG
KYC
Lada (ВАЗ)|лада|ваз|lada|ваз (лада)
Lagonda
Lamborghini
Lanchester
Lancia
Land Rover
Landwind
Laurin & Klement
Leapmotor
Letin
LEVC
Lexus|лексус
Li Auto (Lixiang)|лисян|li auto|lixiang
Liebao Motor
Lifan
Ligier
Lincoln
Lingxi
Livan
Lloyd
Logem
Lorraine-Dietrich
Lotus
LTI
Lucid
Luxeed
Luxgen
Lynk & Co
M-Hero
Maextro
Mahindra
Maple
Marcos
Marlin
Marussia
Maruti
Maserati
Matra
Maxus
Maybach
Mazda|мазда
McLaren
Mega
Mercedes-Benz|мерседес|mercedes|мерседес-бенц
Mercury
Merkur
Messerschmitt
Metrocab
MG
Mia
Micro
Microcar
Minelli
Mini
Mitsubishi|мицубиси
Mitsuoka
Mobilize
Monteverdi
Morgan
Morris
Nash
Neta
Nevo
Nio
Nissan|ниссан
Noble
Nordcross
NSU
Oldsmobile
Oltcit
Omoda|омода
Opel
Ora
Orange
Osca
Oshan
Oting
Overland
Packard
Pagani
Panhard
Panoz
Panther
Perodua
Peterbilt
Peugeot
PGO
Piaggio
Pierce-Arrow
Plymouth
Polar Stone (Jishi)
Polestar
Pontiac
Porsche
Praga
Premier
Proton
Puch
Puma
Punk
Qiantu
Qingling
Qoros
Qvale
Radar
Radford
Radical
Ram
Rambler
Ravon
Rayton Fissore
Refine
Reliant
Renaissance
Renault|рено
Renault Samsung
Rezvani
Riley
Rimac
Rinspeed
Rising Auto
Rivian
Roewe
Rolls-Royce
Ronart
Rossa
Rover
Rox
Ruf
Saab
SAIC
Saipa
Saleen
Samsung
Sandstorm
Santana
Saturn
Sbarro
Scion
Scout
Sears
SEAT
Senat
Senova
Seres
Shanghai Maple
Shay Motors
Shelby
ShuangHuan
Simca
Singer
SKM
Skoda|шкода
Skywell
Skyworth
Smart
Solaris
Sollers
Songsan
Soueast
Spectre
Sportequipe
Spyker
SsangYong
Standard
Stelato
Steyr
Stoewer
Studebaker
Stutz
Subaru
Sunbeam
Sunbeam-Talbot
Suzuki
SWM
Talbot
Talbot-Lago
Tank
Tata
Tatra
Tazzari
Tenet
Tenet Plus
Tesla
Thairung
Think
Tianma
Tianye
Tofas
Toyota|тойота
Trabant
Tramontana
Triumph
Trumpchi
TVR
Ultima
UMO
Vauxhall
Vector
Venturi
Venucia
VGV
VinFast
Voisin
Volga
Volkswagen|фольксваген|vw
Volvo
Vortex
Votour
Voyah
VUHL
W Motors
Walter
Wanderer
Wartburg
Weiwang
Weltmeister
Westfield
Wey
Wiesmann
Willys
Wolseley
Wuling
Xcite
XEV
Xiaomi
Xin Kai
Xpeng
Yema
Yipai
Yudo
Yugo
Yulon
Zastava
Zbrojovka
Zeekr|зикр
Zenos
Zenvo
Zhido
Zibar
Zotye
Zubr
ZX
""".split(separator:"\n").map { $0.split(separator:"|").map(String.init) }
    private var suggestions:[String] {
        let query = make.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !query.isEmpty else { return [] }
        let matches = Self.makes.filter { row in row.contains { $0.localizedCaseInsensitiveContains(query) } }
        return matches.sorted { lhs,rhs in
            let a = lhs.contains { $0.lowercased().hasPrefix(query.lowercased()) }
            let b = rhs.contains { $0.lowercased().hasPrefix(query.lowercased()) }
            return a && !b
        }.prefix(8).compactMap { $0.first }
    }

    init(car:VehicleRecord?) {
        self.car = car
        _make = State(initialValue:car?.make ?? "")
        _model = State(initialValue:car?.model ?? "")
        _shared = State(initialValue:car?.scope == "couple")
        _nickname = State(initialValue:car?.nickname ?? "")
        _osago = State(initialValue:VehiclePlanDraft(car?.osago,lead:car?.osagoDays))
        _kasko = State(initialValue:VehiclePlanDraft(car?.kasko,lead:car?.kaskoDays))
        _service = State(initialValue:VehiclePlanDraft(car?.service,lead:car?.serviceDays))
    }

    var body: some View {
        NavigationStack {
            if car == nil {
                wizard
            } else {
                existing
            }
        }
        .alert("Не удалось сохранить",isPresented:Binding(get:{problem != nil},set:{if !$0 { problem = nil }})) {
            Button("Понятно") { problem = nil }
        } message: { Text(problem ?? "") }
    }

    private var existing: some View {
            Form {
                Section {
                    TextField("Марка",text:$make).focused($choosingMake).autocorrectionDisabled()
                    if choosingMake {
                        ForEach(suggestions,id:\.self) { brand in
                            Button(brand) { make = brand; choosingMake = false }
                        }
                    }
                    TextField("Модель",text:$model).focused($choosingModel)
                    if choosingModel {
                        ForEach(models,id:\.self) { name in Button(name) { model=name; choosingModel=false } }
                    }
                    TextField("Название автомобиля (необязательно)",text:$nickname)
                    Toggle("Показывать партнёру",isOn:$shared).disabled(car?.isOwner == false)
                } footer: {
                    Text(shared ? "Оба участника могут менять и удалять запись. Ограничить доступ может только автор." : "Данные и расходы доступны только вам.")
                }
                fields("ОСАГО",$osago,true)
                fields("КАСКО",$kasko,true)
                fields("Техобслуживание",$service,false)
                VehicleFiles(files:car?.files ?? [],osago:osago.enabled,kasko:kasko.enabled,
                             uploads:$uploads,removed:$removed,preparing:$preparing,problem:$problem)
                if car != nil {
                    Button("Удалить автомобиль",role:.destructive) { confirm = true }
                }
            }
            .navigationTitle(car?.title ?? "Новый автомобиль")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Отмена") { dismiss() } }
                ToolbarItem(placement:.confirmationAction) {
                    Button("Сохранить") { Task { await save(false) } }.disabled(preparing)
                }
            }
            .disabled(saving).interactiveDismissDisabled(saving)
            .confirmationDialog("Удалить автомобиль и его напоминания?",isPresented:$confirm,titleVisibility:.visible) {
                Button("Удалить",role:.destructive) { Task { await save(true) } }
            } message: { Text(car?.scope == "couple" ? "Запись исчезнет у обоих участников." : "Даты исчезнут из календаря.") }
    }

    private func fields(_ title:String,_ draft:Binding<VehiclePlanDraft>,_ policy:Bool) -> some View {
        Section {
            Toggle(title,isOn:draft.enabled)
            if draft.wrappedValue.enabled {
                if policy { DatePicker("Начало",selection:draft.start,displayedComponents:.date) }
                DatePicker(policy ? "Окончание" : "Дата ТО",selection:draft.end,displayedComponents:.date)
                TextField("Стоимость, ₽ (необязательно)",text:draft.price).keyboardType(.decimalPad)
                Picker("Напомнить",selection:draft.lead) {
                    Text("По умолчанию").tag(-1)
                    Text("В день события").tag(0)
                    ForEach(1...30,id:\.self) { days in Text("За \(days) дн.").tag(days) }
                }
            }
        }
    }

    private func save(_ deleting:Bool) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            var fields:Fields = [:]
            let car = saved ?? self.car
            if let car {
                fields["id"] = .s(car.id)
                fields["revision"] = .number(Double(car.revision))
            } else { fields["requestId"] = .s(requestID) }
            if !deleting {
                let names = [make,model].map { $0.trimmingCharacters(in:.whitespacesAndNewlines) }
                guard names.allSatisfy({ !$0.isEmpty && $0.utf16.count <= 60 }) else { throw Failure.input("Укажите марку и модель, до 60 символов.") }
                fields["make"] = .s(names[0])
                fields["model"] = .s(names[1])
                let alias=nickname.trimmingCharacters(in:.whitespacesAndNewlines)
                guard alias.utf16.count<=60 else { throw Failure.input("Название автомобиля должно быть не длиннее 60 символов.") }
                fields["nickname"] = .optional(alias)
                fields["removeFiles"] = .list(removed.map { Value.s($0) })
                for (key,plan) in [("osago",osago),("kasko",kasko),("service",service)] {
                    fields[key+"Days"] = plan.enabled && plan.lead>=0 ? .number(Double(plan.lead)) : .null
                    if !plan.enabled && uploads.contains(where:{ $0.kind==key }) {
                        throw Failure.input("Включите полис или уберите его файл из списка.")
                    }
                }
                fields["scope"] = .s(shared ? "couple" : "personal")
                fields["osago"] = try osago.value(policy:true)
                fields["kasko"] = try kasko.value(policy:true)
                fields["service"] = try service.value(policy:false)
            }
            let body = try JSONEncoder().encode(fields)
            let method:Method = deleting ? .delete : (car == nil ? .post : .patch)
            let sessionID=store.sessionID
            try await store.mutation {
                let result: VehicleRecord
                if let saved, self.car == nil {
                    result = saved
                } else {
                    let reply = try await store.client.raw("/api/vehicles",method:method,body:body)
                    guard !deleting else { return }
                    result = try JSONDecoder().decode(SavedVehicle.self,from:reply.data).vehicle
                    saved=result
                }
                while let file=uploads.first {
                    guard store.sessionID==sessionID else { throw CancellationError() }
                    do {
                        _ = try await store.client.raw("/api/vehicles/files",method:.post,
                            query:["id":result.id,"revision":String(result.revision),"kind":file.kind],
                            body:file.data,type:"application/octet-stream",vehicleFile:(file.id,file.name))
                        uploads.removeFirst()
                    } catch {
                        problem="Автомобиль сохранён. Не удалось прикрепить «\(file.name)». "+Failure.message(error)
                        break
                    }
                }
            }
            if !deleting && !uploads.isEmpty { return }
            dismiss()
        } catch { problem = Failure.message(error) }
    }
}

private extension VehicleSetup.Step {
    var label: String {
        switch self {
        case .make: "Марка"
        case .model: "Модель"
        case .photo: "Фото"
        case .access: "Доступ"
        case .osago: "ОСАГО"
        case .kasko: "КАСКО"
        case .service: "Техобслуживание"
        case .review: "Проверка"
        }
    }
}

private extension VehicleEditor {
    var hasPartner: Bool { store.membership.couple != nil }
    var hasPhoto: Bool { uploads.contains { $0.kind == "photo" } }
    var entry: String { choice.trimmingCharacters(in: .whitespacesAndNewlines) }
    var step: VehicleSetup.Step { flow.step }

    var question: String {
        switch step {
        case .make: "Какая марка?"
        case .model: "Какая модель?"
        case .photo: "Добавим фото?"
        case .access: "Показывать партнёру?"
        case .osago, .kasko: editingPlan ? "Полис " + step.label : "Добавить \(step.label)?"
        case .service: editingPlan ? "Следующее ТО" : "Запланировать ТО?"
        case .review: saved == nil ? "Проверьте данные" : "Автомобиль сохранён"
        }
    }

    var actionTitle: String {
        if saving { return "Сохраняем…" }
        if step == .review { return saved == nil ? "Сохранить автомобиль" : "Повторить загрузку" }
        if step == .photo && !hasPhoto { return "Пропустить" }
        if step.planKey != nil && !editingPlan {
            return step == .service ? "Указать дату ТО" : "Добавить полис"
        }
        if flow.fromReview && step != .make { return "К проверке" }
        return step == .service ? "Проверить данные" : "Далее"
    }

    var canContinue: Bool {
        switch step {
        case .make, .model: return !entry.isEmpty && entry.utf16.count <= 60
        case .photo: return nickname.trimmingCharacters(in:.whitespacesAndNewlines).utf16.count <= 60
        case .access: return accessChosen || !hasPartner
        default: return true
        }
    }

    var wizard: some View {
        Form {
            Section {
                if step != .review {
                    HStack {
                        Text(step.label)
                        Spacer()
                        Text("Шаг \(step.rawValue+1) из 7")
                    }.font(.subheadline).foregroundStyle(Ink.detail)
                    HStack(spacing: 5) {
                        ForEach(0..<7, id: \.self) { i in
                            Capsule().fill(i <= step.rawValue ? Ink.leaf : Ink.wash).frame(height: 4)
                        }
                    }.accessibilityHidden(true)
                }
                Text(question).editorial(.title)
                if step == .model {
                    Text(pendingMake).foregroundStyle(Ink.leaf)
                } else if step != .make {
                    Text(make + " " + model).foregroundStyle(Ink.leaf)
                }
            }.listRowSeparator(.hidden).listRowBackground(Color.clear)
            if saved != nil {
                Section {
                    Text("Осталось прикрепить файлов: \(uploads.count). Можно повторить загрузку или добавить их позже.")
                    ForEach(uploads) { file in Label(file.name, systemImage: "paperclip") }
                }
            } else {
                wizardContent
            }
        }
        .id(step)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 4) {
                Button(action: proceed) {
                    Text(actionTitle).font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                        .background(Ink.leaf, in: Capsule()).foregroundStyle(Ink.surface)
                }.disabled(!canContinue).opacity(canContinue ? 1 : 0.5)
                if step.planKey != nil {
                    Button(currentPlan.enabled ? "Убрать из карточки" : "Пропустить") {
                        finishPlan(skip: true)
                    }.frame(minHeight: 44)
                }
            }
            .padding(.horizontal, Ink.gutter).padding(.vertical, 8).background(Ink.paper)
        }
        .navigationTitle("Новый автомобиль")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if saved == nil && (step != .make || flow.fromReview) {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Назад", systemImage: "chevron.left") {
                        if editingPlan && !currentPlan.enabled {
                            editingPlan = false
                        } else {
                            flow.back()
                            enter()
                        }
                    }
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Закрыть", systemImage: "xmark") {
                    if saved != nil || (step == .make && make.isEmpty && entry.isEmpty && pendingMake.isEmpty) {
                        dismiss()
                    } else { discard = true }
                }
            }
        }
        .disabled(preparing || saving)
        .interactiveDismissDisabled()
        .confirmationDialog("Закрыть без сохранения?", isPresented: $discard, titleVisibility: .visible) {
            Button("Закрыть без сохранения", role: .destructive) { dismiss() }
            Button("Продолжить", role: .cancel) {}
        }
    }

    @ViewBuilder var wizardContent: some View {
        switch step {
        case .make, .model:
            catalogPicker
        case .photo:
            files("photo", $uploads)
            Section {
                TextField("Название автомобиля (необязательно)", text: $nickname)
                if !canContinue { Text("До 60 символов").foregroundStyle(Ink.danger) }
            }
        case .access:
            preview
            Section {
                visibility(false)
                if hasPartner { visibility(true) }
                else { Text("Пока у вас нет пары, автомобиль будет личным.") }
            }
        case .osago, .kasko, .service:
            if editingPlan {
                planEditor
            } else {
                Text(step == .service
                     ? "Укажите дату следующего ТО и выберите, когда напомнить о визите в сервис."
                     : "Укажите срок действия полиса. В календаре TWO появится дата его окончания.")
            }
        case .review:
            preview
            review
            files("document", $uploads)
        }
    }

    @ViewBuilder var preview: some View {
        if let file = uploads.first(where: { $0.kind == "photo" }), let image = UIImage(data: file.data) {
            Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 180)
                .clipShape(RoundedRectangle(cornerRadius: 14))
        }
    }

    func files(_ kind: String, _ items: Binding<[VehicleUpload]>) -> some View {
        VehicleFiles(files: [], osago: false, kasko: false, uploads: items, removed: $removed,
                     preparing: $preparing, problem: $problem, only: kind)
    }

    func visibility(_ forTwo: Bool) -> some View {
        let selected = (!hasPartner || accessChosen) && shared == forTwo
        return Button {
            shared = forTwo
            accessChosen = true
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 6) {
                    Text(forTwo ? "Для двоих" : "Только мне").font(.headline)
                    Text(forTwo
                         ? "Партнёр увидит фото, документы и расходы. Он сможет изменить или удалить автомобиль."
                         : "Автомобиль, файлы и расходы увидите только вы.")
                        .font(.subheadline).foregroundStyle(Ink.detail)
                }
                Spacer()
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
            }
        }.accessibilityAddTraits(selected ? .isSelected : [])
    }

    var matches: [String] {
        let options: [String]
        let top: [String]
        if step == .make {
            options = Self.makes.filter { row in
                entry.isEmpty || row.contains { $0.localizedCaseInsensitiveContains(entry) }
            }.compactMap(\.first)
            top = ["Toyota","BMW","Kia","Hyundai","Mercedes-Benz","Audi","Volkswagen","Lada (ВАЗ)"]
        } else {
            options = (Self.catalog[pendingMake] ?? []).filter { entry.isEmpty || $0.localizedCaseInsensitiveContains(entry) }
            let common = [
                "Toyota": ["Camry", "RAV4", "Corolla", "Land Cruiser", "Highlander"],
                "BMW": ["X5", "X3", "3 серии", "5 серии", "X6"],
                "Kia": ["Rio", "Sportage", "Ceed", "Sorento"],
                "Hyundai": ["Solaris", "Creta", "Tucson", "Santa Fe"],
                "Lada (ВАЗ)": ["Vesta", "Granta", "Niva", "Largus"],
                "Volvo": ["XC60", "XC90", "XC40"]
            ]
            top = common[pendingMake] ?? []
        }
        guard entry.isEmpty && !showAll else { return options }
        return top.filter(options.contains) + options.filter { !top.contains($0) }
    }

    var catalogPicker: some View {
        let cars = matches
        return Section {
            TextField(step == .make ? "Поиск по марке" : "Поиск по модели", text: $choice)
                .autocorrectionDisabled().submitLabel(.next)
                .onChange(of: choice) { _,_ in showAll = false }
                .onSubmit { if canContinue { select(entry) } }
            if entry.utf16.count > 60 {
                Text("До 60 символов").foregroundStyle(Ink.danger)
            } else if cars.isEmpty {
                Text("Введите свой вариант и нажмите «Далее».").foregroundStyle(Ink.detail)
            }
            ForEach(Array(cars.prefix(showAll ? cars.count : 8)), id: \.self) { value in
                Button { select(value) } label: {
                    HStack {
                        Text(value)
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Ink.detail)
                    }.frame(minHeight: 36)
                }
            }
            if cars.count > 8 {
                Button(showAll ? "Свернуть" : "Показать все") { showAll.toggle() }
            }
        } footer: {
            Text("Выберите из списка или введите свой вариант.")
        }
    }

    func select(_ value: String) {
        if step == .make {
            let found = Self.makes.first { row in
                row.contains { $0.localizedCaseInsensitiveCompare(value) == .orderedSame }
            }
            pendingMake = found?.first ?? value
        } else {
            make = pendingMake
            model = Self.catalog[make]?.first { $0.localizedCaseInsensitiveCompare(value) == .orderedSame } ?? value
        }
        advance()
    }

    var currentPlan: VehiclePlanDraft {
        switch step {
        case .osago: return osago
        case .kasko: return kasko
        default: return service
        }
    }

    @ViewBuilder var planEditor: some View {
        Section {
            if step != .service {
                DatePicker("Начало", selection: Binding(get: { working.start }, set: { date in
                    working.start = date
                    if !working.manualEnd { working.end = VehicleSetup.policyEnd(date) }
                }), displayedComponents: .date)
            }
            DatePicker(step == .service ? "Дата ТО" : "Окончание", selection: Binding(get: { working.end }, set: { date in
                working.end = date
                working.manualEnd = true
            }), displayedComponents: .date)
            TextField("Стоимость, ₽ (необязательно)", text: $working.price).keyboardType(.decimalPad)
            Picker("Напомнить", selection: $working.lead) {
                Text("В день события").tag(0)
                ForEach(1...30, id: \.self) { day in Text("За \(day) дн.").tag(day) }
            }
        } footer: {
            Text(shared ? "Дату в календаре увидите вы оба." : "Дату в календаре увидите только вы.")
        }
        if let key = step.planKey, step != .service {
            files(key, $planFiles)
        }
    }

    var review: some View {
        let costs = [osago,kasko,service].filter(\.enabled).compactMap { VehicleSetup.price($0.price) }
        return Section {
            summary(.make, "Марка и модель", make + " " + model)
            summary(.photo, hasPhoto ? "Заменить фото" : "Добавить фото", nickname)
            summary(.access, "Доступ", shared ? "Для двоих" : "Только мне")
            planSummary(.osago, osago)
            planSummary(.kasko, kasko)
            planSummary(.service, service)
            if !costs.isEmpty {
                LabeledContent("План расходов", value: costs.reduce(Decimal.zero,+).formatted(.currency(code:"RUB")))
                    .font(.headline)
            }
        } footer: {
            Text(shared ? "Оба участника увидят файлы и даты в календаре." : "Даты и файлы увидите только вы.")
        }
    }

    func planSummary(_ target: VehicleSetup.Step, _ plan: VehiclePlanDraft) -> some View {
        var items = [String]()
        if plan.enabled {
            let start = target == .service ? "" : plan.start.formatted(date:.numeric,time:.omitted) + " — "
            items.append(start + plan.end.formatted(date:.numeric,time:.omitted))
            items.append(plan.lead == 0 ? "в день события" : "за \(plan.lead) дн.")
            if let price = VehicleSetup.price(plan.price) { items.append(price.formatted(.currency(code:"RUB"))) }
            let count = uploads.filter { $0.kind == target.planKey }.count
            if count > 0 { items.append("файлов \(count)") }
        }
        return summary(target, target.label, plan.enabled ? items.joined(separator:" · ") : "Добавить")
    }

    func summary(_ target: VehicleSetup.Step, _ title: String, _ detail: String) -> some View {
        Button {
            flow.edit(target)
            enter()
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.headline)
                    if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(Ink.detail) }
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption)
            }.frame(minHeight: 44)
        }
    }

    func enter() {
        showAll = false
        editingPlan = false
        planFiles.removeAll()
        if step == .review {
            pendingMake = make
        } else if step == .make {
            choice = pendingMake.isEmpty ? make : pendingMake
        } else if step == .model {
            choice = make == pendingMake ? model : ""
        } else if let key = step.planKey {
            working = currentPlan
            editingPlan = working.enabled
            if !editingPlan && step != .service { working.end = VehicleSetup.policyEnd(working.start) }
            planFiles = uploads.filter { $0.kind == key }
        }
    }

    func advance() {
        flow.advance()
        enter()
    }

    func proceed() {
        guard canContinue, !saving, !preparing else { return }
        switch step {
        case .make, .model: select(entry)
        case .photo: advance()
        case .access:
            if !hasPartner { shared = false }
            advance()
        case .osago, .kasko, .service:
            if editingPlan { finishPlan(skip: false) }
            else { editingPlan = true }
        case .review:
            if saved == nil && shared && !hasPartner {
                shared = false
                flow.edit(.access)
                enter()
                return
            }
            Task { await save(false) }
        }
    }

    func finishPlan(skip: Bool) {
        guard let key = step.planKey else { return }
        var plan = skip ? VehiclePlanDraft(nil, lead: 7) : working
        plan.enabled = !skip
        do {
            _ = try plan.value(policy: step != .service)
            var retained = uploads.filter { $0.kind != key }
            if !skip { retained.append(contentsOf: planFiles) }
            guard retained.filter({ $0.kind != "photo" }).count <= 30 else {
                throw Failure.input("Можно сохранить до 30 документов на автомобиль.")
            }
            uploads = retained
            switch step {
            case .osago: osago = plan
            case .kasko: kasko = plan
            case .service: service = plan
            default: return
            }
            advance()
        } catch { problem = Failure.message(error) }
    }
}
#endif
