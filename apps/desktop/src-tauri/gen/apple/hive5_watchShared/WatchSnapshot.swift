import Foundation
import SwiftUI

struct WatchSnapshot: Codable, Equatable {
    struct Waiting: Codable, Hashable, Identifiable {
        let key: String
        let kind: String
        let title: String
        let path: String
        let since: String
        var id: String { key }
    }

    struct Agent: Codable, Equatable, Identifiable {
        enum Status: String, Codable { case working, blocked }
        let id: String
        let name: String
        let status: Status
        let path: String
    }

    struct Notification: Codable, Equatable, Identifiable {
        let id: String
        let title: String
        let from: String?
        let unread: Bool
        let at: String
        let path: String
    }

    let version: Int
    let generatedAt: String
    let waiting: [Waiting]
    let agents: [Agent]
    let notifications: [Notification]
    let unread: Int

    static let empty = WatchSnapshot(version: 1, generatedAt: "", waiting: [], agents: [], notifications: [], unread: 0)

    static func decode(_ json: String) -> WatchSnapshot? {
        guard let data = json.data(using: .utf8), let snapshot = try? JSONDecoder().decode(Self.self, from: data), snapshot.version == 1 else { return nil }
        return snapshot
    }
}

enum SharedSnapshotStore {
    static let appGroup = "group.app.hive5.ios"
    private static let key = "watch.snapshot"

    static func save(_ json: String) {
        UserDefaults(suiteName: appGroup)?.set(json, forKey: key)
    }

    static func load() -> WatchSnapshot {
        guard let json = UserDefaults(suiteName: appGroup)?.string(forKey: key) else { return .empty }
        return WatchSnapshot.decode(json) ?? .empty
    }
}

enum HiveColor {
    static let honey = Color(red: 245 / 255, green: 165 / 255, blue: 36 / 255)
}

enum WatchDates {
    private static let parser: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private static let plainParser = ISO8601DateFormatter()

    static func date(_ value: String) -> Date? {
        parser.date(from: value) ?? plainParser.date(from: value)
    }
}
