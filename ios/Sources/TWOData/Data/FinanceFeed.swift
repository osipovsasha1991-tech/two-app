import Foundation
import Observation

// Shared by Today and Finance for this session only. No financial plan or ledger on disk.
@MainActor @Observable
final class FinanceFeed {
    nonisolated static let path = "/api/finance/schedule"
    private(set) var plans: BudgetReply?
    private(set) var ledger: Ledger?
    private(set) var planError: String?
    private(set) var ledgerError: String?
    var hidden = false
    var personal = false
    @ObservationIgnored private var current: String?
    @ObservationIgnored private var loadedAt: Date?
    @ObservationIgnored private var pending: Task<Void, Never>?

    var recorded: Set<String> { ledger?.planReferences ?? [] }

    func clear() {
        pending?.cancel()
        pending = nil
        current = nil
        loadedAt = nil
        plans = nil
        ledger = nil
        planError = nil
        ledgerError = nil
    }

    func saved(_ result: BudgetReply, shared: Bool, removed: Bool, in store: Store) {
        guard store.finance === self, result.viewer == store.userID, store.access == .ready, !store.offline else {
            return
        }
        pending?.cancel()
        pending = nil
        current = nil
        plans = result
        planError = nil
        personal = removed ? shared : !shared
    }

    func refresh(_ store: Store, day: String, force: Bool = false) async {
        guard store.finance === self, store.access == .ready, !store.offline else {
            clear()
            return
        }
        let viewer = store.userID
        let revision = store.revision
        let key = "\(revision):\(day)"
        if current == key && !force {
            if let pending {
                await pending.value
                return
            }
            if let loadedAt, Date().timeIntervalSince(loadedAt) < 20 { return }
        }
        pending?.cancel()
        current = key
        planError = nil
        ledgerError = nil
        loadedAt = nil
        let task = Task {
            async let plan: Void = loadPlans(store, viewer: viewer, revision: revision)
            if store.membership.couple != nil { await loadLedger(store, revision: revision) } else { ledger = nil }
            await plan
            guard !Task.isCancelled else { return }
            pending = nil
            if planError == nil && ledgerError == nil { loadedAt = Date() }
        }
        pending = task
        await task.value
    }

    private func accepts(_ store: Store, _ revision: Int) -> Bool {
        !Task.isCancelled && store.finance === self && store.access == .ready && !store.offline
            && store.revision == revision
    }

    private func loadPlans(_ store: Store, viewer: String, revision: Int) async {
        do {
            let response = try await store.client.raw(Self.path)
            let data = try JSONDecoder().decode(BudgetReply.self, from: response.data)
            guard accepts(store, revision) else { return }
            guard data.viewer == viewer, data.viewer == store.userID,
                data.couple == nil || (data.association != nil && store.membership.members.count == 2)
            else { throw Failure.invalid }
            plans = data
            if data.personal == nil { personal = false } else if data.couple == nil { personal = true }
        } catch {
            guard accepts(store, revision) else { return }
            plans = nil
            planError = Failure.message(error)
            await store.handle(error)
        }
    }

    private func loadLedger(_ store: Store, revision: Int) async {
        do {
            let book: Ledger = try await store.repository.get(.finance, query: ["period": "month"])
            guard accepts(store, revision) else { return }
            guard book.members.contains(where: { $0.id == store.userID }) else { throw Failure.invalid }
            ledger = book
        } catch {
            guard accepts(store, revision) else { return }
            ledger = nil
            ledgerError = Failure.message(error)
            await store.handle(error)
        }
    }
}
