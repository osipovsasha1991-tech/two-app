// Standalone operator executable. Not included in SwiftPM tests or an iOS target.
import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

@main
struct Acceptance {
    // Requires an interactive terminal. Never echo secrets or read them from
    // arguments, environment variables, files or redirected input.
    static func hidden(_ label:String) throws -> String {
        guard isatty(STDIN_FILENO) == 1, let memory = getpass(label) else { throw AcceptanceStop.interrupted }
        let length = strlen(memory)
        defer { memset(memory,0,length) }
        guard length < 120, let value = String(validatingUTF8:memory) else { throw AcceptanceStop.interrupted }
        return value
    }

    static func confirm(_ action:String) throws {
        print(action + " [CONFIRM]")
        guard readLine() == "CONFIRM" else { throw AcceptanceStop.interrupted }
    }

    struct Participant {
        let gateway: StageTransport
        let vault = MemoryVault()
        let repo: Repository

        init(_ permit:StagePermit) {
            gateway = StageTransport(permit:permit,transport:HTTPS())
            let client = Client(environment:.staging,transport:gateway,vault:vault)
            repo = Repository(client:client,cache:OfflineCache())
        }

        func signIn(_ role:String) async throws {
            let address = try hidden("Synthetic mailbox \(role): ").lowercased()
            let password = try hidden("Temporary password \(role): ")
            guard address.contains("@"), !password.isEmpty else { throw AcceptanceStop.interrupted }
            let reply = try await repo.client.write(.login,body:Login(email:address,password:password),as:Acknowledged.self)
            guard reply.success == true else { throw AcceptanceStop.identity }
            let session:SessionReply = try await repo.get(.me)
            guard session.user.email.lowercased() == address else { throw AcceptanceStop.identity }
        }

        func revoke() async throws {
            guard await vault.read() != nil else { throw AcceptanceStop.cleanup }
            _ = try await repo.client.raw(Resource.logout.path,method:.post)
            do {
                _ = try await repo.client.raw(Resource.me.path)
                throw AcceptanceStop.cleanup
            } catch Failure.unauthorized {}
            guard await vault.read() == nil else { throw AcceptanceStop.cleanup }
        }

        func erase() async {
            await repo.clear()
            await vault.clear()
        }
    }

    static func run(_ permit:StagePermit, marker:String, exchange:Bool) async throws {
        let left = Participant(permit)
        let right = Participant(permit)
        let checks = StageChecks(a:left.repo,b:right.repo,marker:marker,record:{ print("OBSERVED " + $0) })
        print("stage.only-two.ru · credentials and run details omitted")
        try confirm("Owner approved isolated test accounts, GET, login and logout for this run")
        if exchange { try confirm("Owner also approved the S01 task exchange") }
        do {
            let proxy = try hidden("Temporary Basic name: ")
            let pass = proxy.isEmpty ? "" : try hidden("Temporary Basic password: ")
            try await left.gateway.checkBasic(name:proxy,password:pass)
            try await right.gateway.checkBasic(name:proxy,password:pass)
            print("OBSERVED separate health, Basic and anonymous session gates for both clients")
            try await left.signIn("A")
            try await right.signIn("B")
            try await checks.inspect()
            if exchange { try await checks.exchange(confirm:confirm) }
            try await left.revoke()
            _ = try await right.repo.get(.me,as:SessionReply.self)
            try await right.revoke()
            print("OBSERVED A02 R04 revoked sessions rejected independently")
        } catch {
            // No further remote request on a critical failure. Operator must
            // independently reconcile sessions and the one possible S01 object.
            await left.erase()
            await right.erase()
            print("STOP review test sessions and run-scoped data with the owner")
            throw error
        }
        await left.erase()
        await right.erase()
        print("SUBSET COMPLETE — manual verification still required")
    }

    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        if args == ["--plan"] {
            print("NOT RUN · no network")
            return
        }
        let env = ProcessInfo.processInfo.environment
        guard args == ["--approved-reads"] || args == ["--approved-task"],
              env["CI"] == nil, env["GITHUB_ACTIONS"] == nil,
              isatty(STDIN_FILENO) == 1, isatty(STDOUT_FILENO) == 1, isatty(STDERR_FILENO) == 1,
              let marker = env["TWO_STAGE_TAG"], marker.utf8.count == 12,
              marker.range(of:"^T53-[a-f0-9]{8}$",options:.regularExpression) != nil,
              let permit = try? StagePermit.local(env) else {
            print("BLOCKED · operator terminal, approval or environment missing")
            exit(2)
        }
        do {
            try await run(permit,marker:marker,exchange:args == ["--approved-task"])
        } catch let failure as AcceptanceStop {
            print("STOP " + failure.rawValue)
            exit(1)
        } catch {
            print("STOP transport, authorization or response mismatch")
            exit(1)
        }
    }
}
