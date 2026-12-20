import Foundation
import WatchConnectivity
import WidgetKit

@MainActor
final class WatchStore: NSObject, ObservableObject {
    @Published private(set) var snapshot: WatchSnapshot = SharedSnapshotStore.load()
    @Published private(set) var phoneReachable = false
    @Published var openFailed = false

    override init() {
        super.init()
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func openOnPhone(_ path: String) {
        let session = WCSession.default
        guard session.activationState == .activated, session.isReachable else {
            openFailed = true
            return
        }
        session.sendMessage(["open": path], replyHandler: nil) { [weak self] _ in
            Task { @MainActor in self?.openFailed = true }
        }
    }

    fileprivate func apply(_ json: String) {
        guard let next = WatchSnapshot.decode(json) else { return }
        SharedSnapshotStore.save(json)
        if next != snapshot {
            snapshot = next
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    fileprivate func setReachable(_ reachable: Bool) {
        phoneReachable = reachable
    }
}

extension WatchStore: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        let json = session.receivedApplicationContext["snapshot"] as? String
        let reachable = session.isReachable
        Task { @MainActor in
            if let json { self.apply(json) }
            self.setReachable(reachable)
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        guard let json = applicationContext["snapshot"] as? String else { return }
        Task { @MainActor in self.apply(json) }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        let reachable = session.isReachable
        Task { @MainActor in self.setReachable(reachable) }
    }
}
