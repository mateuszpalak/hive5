import Foundation
import Tauri
import WatchConnectivity
import WebKit

struct PublishArgs: Decodable {
    let snapshot: String
}

final class WatchBridgePlugin: Plugin, WCSessionDelegate {
    private var pending: String?

    override init() {
        super.init()
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    @objc public func publish(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(PublishArgs.self)
        pending = args.snapshot
        flush()
        invoke.resolve()
    }

    private func flush() {
        guard WCSession.isSupported(), let snapshot = pending else { return }
        let session = WCSession.default
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        do {
            try session.updateApplicationContext(["snapshot": snapshot])
            pending = nil
        } catch {
            Logger.error("watch snapshot not sent: \(error.localizedDescription)")
        }
    }

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        DispatchQueue.main.async { self.flush() }
    }

    func sessionWatchStateDidChange(_ session: WCSession) {
        DispatchQueue.main.async { self.flush() }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard let path = message["open"] as? String, path.hasPrefix("/"), !path.hasPrefix("//") else { return }
        DispatchQueue.main.async { self.trigger("open", data: ["path": path]) }
    }
}

@_cdecl("init_plugin_watch_bridge")
func initPlugin() -> Plugin {
    return WatchBridgePlugin()
}
