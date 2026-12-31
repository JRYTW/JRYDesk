import JRYDeskCore
import SwiftUI
import UIKit

/// The landscape of a computer as a still picture, in the proportions that Windows uses for it.
@MainActor
enum PaperPicture {
    static let size = CGSize(width: 240, height: 150)
    private static let cache = NSCache<NSString, UIImage>()

    static func of(hostId: String) -> UIImage {
        if let known = cache.object(forKey: hostId as NSString) { return known }
        let image = draw(PaperScene.of(hostId: hostId, width: Double(size.width), height: Double(size.height)))
        cache.setObject(image, forKey: hostId as NSString)
        return image
    }

    /// What the computer sent, or its landscape.
    static func cover(hostId: String, data: Data?) -> UIImage {
        guard let data else { return of(hostId: hostId) }
        let key = "\(hostId) \(data.count) \(data.hashValue)" as NSString
        if let known = cache.object(forKey: key) { return known }
        guard let image = UIImage(data: data) else { return of(hostId: hostId) }
        cache.setObject(image, forKey: key)
        return image
    }

    static func draw(_ scene: PaperScene) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = true
        let size = CGSize(width: scene.width, height: scene.height)
        return UIGraphicsImageRenderer(size: size, format: format).image { image in
            let context = image.cgContext
            for part in scene.sheets {
                context.saveGState()
                if part.depth > 0 {
                    // Half the size of the light box, so half the shadow too.
                    let offset = CGSize(width: 0, height: 0.5 + part.depth * 3.4)
                    context.setShadow(offset: offset, blur: CGFloat(1 + part.depth * 5), color: Palette.shade.withAlphaComponent(0.42).cgColor)
                }
                context.setFillColor(Palette.rgb(scene.palette[part.ink]).cgColor)
                context.addPath(part.cgPath)
                context.fillPath()
                context.restoreGState()
            }
        }
    }
}
