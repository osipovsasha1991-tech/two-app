import SwiftUI

enum Ink {
    static let paper = Color("Paper")
    static let forest = Color(red: 37/255, green: 70/255, blue: 56/255)
    static let champagne = Color(red: 224/255, green: 204/255, blue: 158/255)
    static let leaf = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.62, green: 0.85, blue: 0.72, alpha: 1)
        : UIColor(red: 0.145, green: 0.275, blue: 0.22, alpha: 1) })
    static let gold = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.87, green: 0.78, blue: 0.62, alpha: 1)
        : UIColor(red: 0.50, green: 0.39, blue: 0.21, alpha: 1) })
    static let surface = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.105, green: 0.16, blue: 0.135, alpha: 1)
        : UIColor(red: 1, green: 0.996, blue: 0.98, alpha: 1) })
    static let detail = Color(UIColor { $0.userInterfaceStyle == .dark
        ? UIColor(red: 0.75, green: 0.80, blue: 0.77, alpha: 1)
        : UIColor(red: 0.34, green: 0.37, blue: 0.35, alpha: 1) })
    static let gutter: CGFloat = 18
    static let radius: CGFloat = 22
    static let gap: CGFloat = 16
}

extension View {
    func card() -> some View {
        padding(Ink.gutter).frame(maxWidth: .infinity, alignment: .leading)
            .background(Ink.surface, in: RoundedRectangle(cornerRadius: Ink.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Ink.radius).strokeBorder(.primary.opacity(0.06)))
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
        Text(title.uppercased()).font(.caption2.weight(.semibold)).tracking(1.7)
            .foregroundStyle(Ink.gold).accessibilityAddTraits(.isHeader)
    }
}

struct Page<Content: View>: View {
    var spacing = Ink.gap
    @ViewBuilder var content: () -> Content
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: spacing) { content() }
                .padding(.horizontal, Ink.gutter).padding(.vertical, 12)
                .frame(maxWidth: 720).frame(maxWidth: .infinity)
        }.scrollDismissesKeyboard(.interactively).paper()
    }
}

struct Skeleton: View {
    @Environment(\.accessibilityReduceMotion) var reduced
    @State private var pulse = false
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach([34, 210, 80, 84], id: \.self) { height in
                RoundedRectangle(cornerRadius: 20).fill(Ink.leaf.opacity(pulse ? 0.07 : 0.14))
                    .frame(height: CGFloat(height))
            }
        }
        .padding(Ink.gutter).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Ink.paper.ignoresSafeArea())
        .accessibilityElement(children: .ignore).accessibilityLabel("Загрузка").accessibilityIdentifier("loading")
        .onAppear {
            if !reduced { withAnimation(.easeInOut(duration: 0.85).repeatForever()) { pulse = true } }
        }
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
            Image(systemName: icon).foregroundStyle(Ink.leaf).frame(width: 26).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.body.weight(.medium)).foregroundStyle(.primary)
                if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(Ink.detail) }
            }
            Spacer(minLength: 0)
        }.frame(minHeight: 44).contentShape(Rectangle()).accessibilityElement(children: .combine)
    }
}

struct Editor<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var problem: String?
    let title: String
    var action = "Сохранить"
    var valid = true
    let save: () async throws -> Void
    @ViewBuilder var content: () -> Content

    var body: some View {
        NavigationStack {
            Form {
                content()
                if let problem { Text(problem).foregroundStyle(.red).accessibilityLabel("Ошибка. \(problem)") }
                Button(action: submit) {
                    if saving { ProgressView().tint(.white) } else { Text(action) }
                }
                .buttonStyle(ForestButton()).disabled(!valid || saving).accessibilityIdentifier("editor.save")
                .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            }
            .disabled(saving).paper().navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена") { dismiss() }.disabled(saving).accessibilityIdentifier("editor.cancel")
                }
                if action == "Сохранить" {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(action, systemImage: "checkmark", action: submit)
                            .disabled(!valid || saving).accessibilityIdentifier("editor.done")
                    }
                }
            }
        }.interactiveDismissDisabled(saving)
    }

    private func submit() {
        guard valid, !saving else { return }
        saving = true
        problem = nil
        Task {
            defer { saving = false }
            do { try await save(); dismiss() }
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
        Button(title, systemImage: "trash", role: .destructive) { confirming = true }
            .confirmationDialog(title + "?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Удалить", role: .destructive) { Task { await store.perform(remove) } }
                Button("Отмена", role: .cancel) {}
            }
    }
}
