import SwiftUI

enum Ink {
    static let paper = Color("Paper")
    static let forest = Color(red: 37/255, green: 68/255, blue: 56/255)
    static let leaf = forest
    static let text = Color(red: 32/255, green: 37/255, blue: 31/255)
    static let accent = Color(red: 183/255, green: 161/255, blue: 131/255)
    static let champagne = Color(red: 1, green: 0.94, blue: 0.81)
    static let gold = Color(red: 0.43, green: 0.32, blue: 0.18)
    static let surface = Color.white
    static let detail = Color(red: 0.32, green: 0.36, blue: 0.33)
    static let danger = Color(red: 0.60, green: 0.15, blue: 0.11)
    static let wash = Color(red: 0.89, green: 0.92, blue: 0.88)
    static let gutter: CGFloat = 20
    static let radius: CGFloat = 20
    static let gap: CGFloat = 16
}

extension View {
    // Apply inside a Button label. A frame on the outside only allocates layout space.
    func minimumTapTarget() -> some View {
        frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
    }

    // Use only for inline titles over photos. A forced backdrop can cover large titles on iOS 26.
    func photoNavigationBar() -> some View {
        toolbarBackground(Ink.paper, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.light, for: .navigationBar)
    }

    func card() -> some View {
        padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(Ink.surface, in: RoundedRectangle(cornerRadius: Ink.radius, style: .continuous))
            .tint(Ink.leaf)
    }

    func editorial(_ size: Font.TextStyle = .title2) -> some View {
        font(.system(size, design: .serif, weight: .medium)).accessibilityAddTraits(.isHeader)
    }

    func paper() -> some View { scrollContentBackground(.hidden).background(Ink.paper.ignoresSafeArea()) }
}

struct ForestButton: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) var reduced
    @Environment(\.isEnabled) var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).multilineTextAlignment(.center)
            .padding(.horizontal, 12).padding(.vertical, 13).frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(.white).background(Ink.forest, in: RoundedRectangle(cornerRadius: 16))
            .opacity(enabled ? (configuration.isPressed ? 0.78 : 1) : 0.54)
            .scaleEffect(configuration.isPressed && !reduced ? 0.985 : 1)
            .animation(reduced ? nil : .easeOut(duration: 0.16), value: configuration.isPressed)
    }
}

struct Kicker: View {
    let title: String
    init(_ title: String) { self.title = title }
    var body: some View {
        Text(title.uppercased()).font(.caption.weight(.semibold)).tracking(1.3).fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(Ink.gold).accessibilityAddTraits(.isHeader)
    }
}

struct Page<Content: View>: View {
    var spacing = Ink.gap
    @ViewBuilder var content: () -> Content
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: spacing) { content() }
                .padding(.horizontal, Ink.gutter).padding(.top, 12).padding(.bottom, 40)
                .frame(maxWidth: 720).frame(maxWidth: .infinity)
        }.scrollDismissesKeyboard(.interactively).paper()
    }
}

struct Skeleton: View {
    @Environment(\.accessibilityReduceMotion) var reduced
    @State private var pulse = false
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            RoundedRectangle(cornerRadius: 6).frame(width: 124, height: 12)
            RoundedRectangle(cornerRadius: 8).frame(width: 230, height: 32)
            RoundedRectangle(cornerRadius: 28).frame(height: 252)
            HStack(spacing: 12) {
                ForEach(0..<3, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 16).frame(height: 84)
                }
            }
            RoundedRectangle(cornerRadius: 6).frame(width: 96, height: 14)
            RoundedRectangle(cornerRadius: 20).frame(height: 104)
        }
        .foregroundStyle(Ink.leaf.opacity(pulse ? 0.06 : 0.12))
        .padding(Ink.gutter).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Ink.paper.ignoresSafeArea())
        .accessibilityElement(children: .ignore).accessibilityLabel("Загрузка").accessibilityIdentifier("loading")
        .onAppear {
            if !reduced { withAnimation(.easeInOut(duration: 0.85).repeatCount(2, autoreverses: true)) { pulse = true } }
        }
    }
}

struct PairMark: View {
    var size: CGFloat = 48
    var body: some View {
        HStack(spacing: -size * 0.33) {
            Circle().strokeBorder(Ink.forest, lineWidth: size * 0.065)
            Circle().strokeBorder(Ink.accent, lineWidth: size * 0.065)
        }.frame(width: size * 1.67, height: size).accessibilityHidden(true)
    }
}

struct BrandHeader: View {
    let title: String
    let subtitle: String
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                PairMark(size: 24)
                Text("TWO").font(.system(.title2, design: .serif).weight(.semibold)).tracking(3)
            }.foregroundStyle(Ink.leaf).padding(.bottom, 12)
            Text(title).editorial(.largeTitle).foregroundStyle(Ink.text)
            Text(subtitle).font(.body).foregroundStyle(Ink.detail).fixedSize(horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct SoftButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline.weight(.semibold)).foregroundStyle(Ink.forest)
            .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 48)
            .background(Ink.wash, in: RoundedRectangle(cornerRadius: 16))
            .opacity(enabled ? (configuration.isPressed ? 0.65 : 1) : 0.5)
    }
}

struct TextAction: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline.weight(.medium)).frame(minWidth: 44, minHeight: 44)
            .foregroundStyle(Ink.forest).contentShape(Rectangle()).opacity(configuration.isPressed ? 0.6 : 1)
    }
}

struct FieldLabel<Content: View>: View {
    let title: String
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Ink.text)
            content().font(.body).padding(.horizontal, 14).frame(minHeight: 48)
                .background(Ink.paper, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityLabel(title)
        }
    }
}

struct EmptyPanel: View {
    let icon: String
    let title: String
    let message: String
    var button: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Image(systemName: icon).font(.title2).foregroundStyle(Ink.leaf)
                .frame(width: 52, height: 52).background(Ink.wash, in: Circle()).accessibilityHidden(true)
            Text(title).editorial(.title2)
            Text(message).font(.body).foregroundStyle(Ink.detail).fixedSize(horizontal: false, vertical: true)
            if let button, let action {
                Button(button, action: action).buttonStyle(SoftButton()).accessibilityIdentifier("empty.action")
            }
        }.card()
    }
}

struct PrivacyBadge: View {
    let personal: Bool
    var body: some View {
        Label(personal ? "Только мне" : "Для двоих", systemImage: personal ? "lock.fill" : "person.2.fill")
            .font(.caption.weight(.medium)).foregroundStyle(Ink.forest)
            .padding(.horizontal, 10).padding(.vertical, 6).background(Ink.wash, in: Capsule())
    }
}

struct Issue: View {
    let message: String
    var body: some View {
        Label(message, systemImage: "exclamationmark.circle").font(.callout)
            .foregroundStyle(Color(red: 0.60, green: 0.15, blue: 0.11))
            .accessibilityLabel("Ошибка. \(message)")
    }
}

struct RetryView: View {
    let message: String
    let retry: () async -> Void
    var body: some View {
        ContentUnavailableView {
            Label("Не удалось обновить", systemImage: "wifi.exclamationmark")
        } description: {
            Text(message)
        } actions: {
            Button("Повторить") { Task { await retry() } }.buttonStyle(ForestButton()).frame(maxWidth: 310)
        }
    }
}

struct Row: View {
    let icon: String
    let title: String
    var detail = ""
    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: icon).foregroundStyle(Ink.leaf).frame(width: 36, height: 36).background(Ink.wash, in: Circle()).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.body.weight(.medium)).foregroundStyle(.primary)
                if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(Ink.detail) }
            }
            Spacer(minLength: 0)
        }.frame(minHeight: 44).contentShape(Rectangle()).accessibilityElement(children: .combine)
    }
}

struct Editor<Content: View>: View {
    @Environment(Store.self) private var store
    @State private var editorID = UUID()
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var problem: String?
    let title: String
    var action = "Сохранить"
    var valid = true
    var cancellable = false
    var traceProfile = false
    @State private var pending: Task<Void, Never>?
    let save: () async throws -> Void
    @ViewBuilder var content: () -> Content

    var body: some View {
        NavigationStack {
            Form {
                content()
                if let problem { Issue(message: problem) }
                if action != "Сохранить" {
                    Button(action: submit) {
                        if saving { ProgressView().tint(.white) } else { Text(action) }
                    }
                    .buttonStyle(ForestButton()).disabled(!valid || saving).accessibilityIdentifier("editor.save")
                    .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                }
            }
            .disabled(saving).paper().navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(saving && cancellable ? "Остановить" : "Отмена") {
                        if saving { pending?.cancel() } else {
                            if traceProfile { NativeTrace.record(.cancelEdit) }
                            close()
                        }
                    }.disabled(saving && !cancellable).accessibilityIdentifier("editor.cancel")
                }
                if action == "Сохранить" {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(action: submit) {
                            Image(systemName: "checkmark")
                                .opacity(saving ? 0 : 1)
                                .overlay { if saving { ProgressView() } }
                        }
                        .accessibilityLabel(saving ? "Сохранение" : action)
                        .disabled(!valid || saving).accessibilityIdentifier("editor.done")
                    }
                }
            }
        }.interactiveDismissDisabled(saving).preferredColorScheme(.light)
            .onAppear { store.editors.insert(editorID) }
            .onDisappear { store.editors.remove(editorID) }
    }

    private func close() {
        if traceProfile { NativeTrace.record(.requestDismiss) }
        dismiss()
    }

    private func submit() {
        guard valid, !saving else { return }
        saving = true
        problem = nil
        pending = Task {
            defer { saving = false; pending = nil }
            do { try await save(); close() }
            catch is CancellationError { problem = cancellable ? "Отправка остановлена. Проверьте уже загруженные снимки перед повтором." : "Действие прервано. Проверьте изменения перед повтором." }
            catch { problem = Failure.message(error) }
        }
    }
}

struct DeleteButton: View {
    let title: String
    let remove: () async throws -> Void
    @Environment(Store.self) private var store
    @State private var confirming = false
    var body: some View {
        Button(role: .destructive) { confirming = true } label: {
            Label(title, systemImage: "trash").foregroundStyle(Ink.danger).minimumTapTarget()
        }.disabled(store.offline || store.busy)
            .confirmationDialog(title + "?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Удалить", role: .destructive) { Task { await store.perform(remove) } }
                Button("Отмена", role: .cancel) {}
            }
    }
}
