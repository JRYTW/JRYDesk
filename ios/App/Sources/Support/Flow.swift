import SwiftUI

/// Side by side, and on the next line what does not fit.
struct Flow: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 6
    var alignment: HorizontalAlignment = .leading

    private struct Line {
        var items: [(index: Int, size: CGSize)] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func lines(_ views: Subviews, width: CGFloat) -> [Line] {
        var lines = [Line()]
        for index in views.indices {
            let wanted = views[index].sizeThatFits(.unspecified)
            let size = wanted.width <= width ? wanted : views[index].sizeThatFits(ProposedViewSize(width: width, height: nil))
            var line = lines[lines.count - 1]
            if !line.items.isEmpty, line.width + spacing + size.width > width {
                line = Line()
                lines.append(line)
            }
            line.width += (line.items.isEmpty ? 0 : spacing) + size.width
            line.height = max(line.height, size.height)
            line.items.append((index, size))
            lines[lines.count - 1] = line
        }
        return lines
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = self.lines(subviews, width: proposal.width ?? .infinity)
        let height = lines.map(\.height).reduce(0, +) + lineSpacing * CGFloat(max(0, lines.count - 1))
        return CGSize(width: lines.map(\.width).max() ?? 0, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for line in lines(subviews, width: bounds.width) {
            var x = alignment == .center ? bounds.midX - line.width / 2 : bounds.minX
            for (index, size) in line.items {
                let at = CGPoint(x: x, y: y + (line.height - size.height) / 2)
                subviews[index].place(at: at, proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += line.height + lineSpacing
        }
    }
}
