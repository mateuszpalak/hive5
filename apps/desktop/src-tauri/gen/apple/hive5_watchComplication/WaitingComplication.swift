import SwiftUI
import WidgetKit

struct WaitingEntry: TimelineEntry {
    let date: Date
    let waiting: Int
    let firstTitle: String?
}

struct WaitingProvider: TimelineProvider {
    func placeholder(in context: Context) -> WaitingEntry {
        WaitingEntry(date: .now, waiting: 2, firstTitle: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (WaitingEntry) -> Void) {
        completion(entry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<WaitingEntry>) -> Void) {
        completion(Timeline(entries: [entry()], policy: .never))
    }

    private func entry() -> WaitingEntry {
        let snapshot = SharedSnapshotStore.load()
        return WaitingEntry(date: .now, waiting: snapshot.waiting.count, firstTitle: snapshot.waiting.first?.title)
    }
}

struct WaitingComplicationView: View {
    @Environment(\.widgetFamily) private var family
    let entry: WaitingEntry

    var body: some View {
        switch family {
        case .accessoryRectangular:
            VStack(alignment: .leading) {
                Text("complication.title").font(.headline).widgetAccentable()
                Text("complication.count \(entry.waiting)")
                if let title = entry.firstTitle {
                    Text(title).font(.caption).lineLimit(1).foregroundStyle(.secondary)
                }
            }
        case .accessoryInline:
            Text("complication.count \(entry.waiting)")
        case .accessoryCorner:
            Text("\(entry.waiting)").font(.title3).widgetLabel { Text("complication.title") }
        default:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Text("\(entry.waiting)").font(.title3.bold()).widgetAccentable()
                    Text("complication.short").font(.caption2)
                }
            }
        }
    }
}

@main
struct WaitingComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "app.hive5.waiting", provider: WaitingProvider()) { entry in
            WaitingComplicationView(entry: entry).containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName(Text("complication.name"))
        .description(Text("complication.description"))
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline, .accessoryCorner])
    }
}
