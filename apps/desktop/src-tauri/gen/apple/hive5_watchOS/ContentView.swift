import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var store: WatchStore

    var body: some View {
        NavigationStack {
            TabView {
                WaitingPage(items: store.snapshot.waiting)
                AgentsPage(agents: store.snapshot.agents)
                NotificationsPage(items: store.snapshot.notifications, unread: store.snapshot.unread)
            }
            .tabViewStyle(.verticalPage)
        }
        .tint(HiveColor.honey)
        .alert("open.failed", isPresented: $store.openFailed) {
            Button("ok", role: .cancel) {}
        }
    }
}

struct WaitingPage: View {
    let items: [WatchSnapshot.Waiting]

    var body: some View {
        List {
            if items.isEmpty {
                EmptyRow(text: "waiting.empty")
            }
            ForEach(items) { item in
                NavigationLink(value: item) {
                    VStack(alignment: .leading, spacing: 2) {
                        StateChip(text: KindLabel.text(item.kind), color: HiveColor.honey)
                        Text(item.title).font(.body).lineLimit(2)
                        RelativeTime(iso: item.since)
                    }
                }
            }
        }
        .navigationTitle(Text("waiting.title \(items.count)"))
        .navigationDestination(for: WatchSnapshot.Waiting.self) { WaitingDetail(item: $0) }
    }
}

struct WaitingDetail: View {
    @EnvironmentObject private var store: WatchStore
    let item: WatchSnapshot.Waiting

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                StateChip(text: KindLabel.text(item.kind), color: HiveColor.honey)
                Text(item.title).font(.headline)
                RelativeTime(iso: item.since)
                Text("waiting.decide.hint").font(.footnote).foregroundStyle(.secondary)
                Button {
                    store.openOnPhone(item.path)
                } label: {
                    Label("open.phone", systemImage: "iphone")
                }
                .buttonStyle(.borderedProminent)
            }
        }
    }
}

struct AgentsPage: View {
    @EnvironmentObject private var store: WatchStore
    let agents: [WatchSnapshot.Agent]

    var body: some View {
        List {
            if agents.isEmpty {
                EmptyRow(text: "agents.empty")
            }
            ForEach(agents) { agent in
                Button {
                    store.openOnPhone(agent.path)
                } label: {
                    HStack {
                        Image("AgentBee").resizable().scaledToFit().frame(width: 24, height: 24).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(agent.name).lineLimit(1)
                            agent.status == .blocked
                                ? StateChip(text: String(localized: "agent.blocked"), color: HiveColor.honey)
                                : StateChip(text: String(localized: "agent.working"), color: .green)
                        }
                    }
                }
            }
        }
        .navigationTitle(Text("agents.title"))
    }
}

struct NotificationsPage: View {
    @EnvironmentObject private var store: WatchStore
    let items: [WatchSnapshot.Notification]
    let unread: Int

    var body: some View {
        List {
            if items.isEmpty {
                EmptyRow(text: "notifications.empty")
            }
            ForEach(items) { item in
                Button {
                    store.openOnPhone(item.path)
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 4) {
                            if item.unread {
                                Circle().fill(HiveColor.honey).frame(width: 6, height: 6).accessibilityLabel(Text("notification.unread"))
                            }
                            Text(item.title).lineLimit(2)
                        }
                        if let from = item.from {
                            Text(from).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                        }
                        RelativeTime(iso: item.at)
                    }
                }
            }
        }
        .navigationTitle(Text("notifications.title \(unread)"))
    }
}

struct StateChip: View {
    let text: String
    let color: Color

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(text).font(.caption2).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

struct EmptyRow: View {
    let text: LocalizedStringKey

    var body: some View {
        Text(text).font(.footnote).foregroundStyle(.secondary)
    }
}

struct RelativeTime: View {
    let iso: String

    var body: some View {
        if let date = WatchDates.date(iso) {
            Text(date, style: .relative).font(.caption2).foregroundStyle(.secondary)
        }
    }
}

enum KindLabel {
    static func text(_ kind: String) -> String {
        switch kind {
        case "workflow_gate": return String(localized: "kind.workflow_gate")
        case "workflow_review": return String(localized: "kind.workflow_review")
        case "human_task": return String(localized: "kind.human_task")
        case "tool_approval": return String(localized: "kind.tool_approval")
        case "handoff": return String(localized: "kind.handoff")
        case "instructions_proposal": return String(localized: "kind.instructions_proposal")
        case "limit_pause": return String(localized: "kind.limit_pause")
        case "chain_brake": return String(localized: "kind.chain_brake")
        case "choice": return String(localized: "kind.choice")
        case "plan": return String(localized: "kind.plan")
        case "flow_budget": return String(localized: "kind.flow_budget")
        default: return String(localized: "kind.other")
        }
    }
}
